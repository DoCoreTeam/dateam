import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseReceiptJson, fromCachedJson, toCacheJson, RECEIPT_PARSE_ERROR, isEmptyReceipt, ocrFailureMessage } from './ocr-parse.ts'
import {
  callGeminiJson, GeminiCallError, PER_MINUTE_WAIT_CALL_RESERVE_MS, THINKING_RETRY_EXTRA_TOKENS, type GeminiPart,
} from '../ai/gemini-call.ts'
import { EXPENSE_OCR_MSG } from '../terms/expense.ts'

test('부가세가 null 이면 합계/11 로 추산하고 추산 표시를 켠다', () => {
  const r = parseReceiptJson({ use_date: '2026.01.14.10:30:42', total_amount: 11000, vat: null })
  assert.equal(r.vat, 1000)
  assert.equal(r.vatCalculated, true)
})

test('부가세가 적혀 있으면 그대로 쓰고 추산 표시를 끈다, 0 도 적힌 값이다', () => {
  const r = parseReceiptJson({ total_amount: 11000, vat: 0 })
  assert.equal(r.vat, 0)
  assert.equal(r.vatCalculated, false)
})

test('쉼표 붙은 문자열 금액을 숫자로 읽는다', () => {
  const r = parseReceiptJson({ total_amount: '12,345원', vat: '1,122', service_charge: '1,000' })
  assert.equal(r.totalAmount, 12345)
  assert.equal(r.vat, 1122)
  assert.equal(r.serviceCharge, 1000)
})

test('카드 종류가 법인카드 개인카드가 아니면 개인카드', () => {
  assert.equal(parseReceiptJson({ card_type: '법인' }).cardType, '개인카드')
  assert.equal(parseReceiptJson({ card_type: 'CORPORATE' }).cardType, '개인카드')
  assert.equal(parseReceiptJson({}).cardType, '개인카드')
  assert.equal(parseReceiptJson({ card_type: '법인카드' }).cardType, '법인카드')
})

test('날짜의 두 자리 연도와 빠진 초를 바로잡는다', () => {
  assert.equal(parseReceiptJson({ use_date: '26.02.13.10:30' }).useDate, '2026.02.13.10:30:00')
  assert.equal(parseReceiptJson({ use_date: '2026-2-9 7:05' }).useDate, '2026.02.09.07:05:00')
  assert.equal(parseReceiptJson({ use_date: '2026.02.09' }).useDate, '2026.02.09.00:00:00')
  assert.equal(parseReceiptJson({ use_date: null }).useDate, '')
})

test('null 은 빈 문자열, 교통 칸은 비면 null', () => {
  const r = parseReceiptJson({ business_number: null, card_number: null, transport_from: '', transport_to: 'null', vendor_name: '카페' })
  assert.equal(r.businessNumber, '')
  assert.equal(r.cardNumber, '')
  assert.equal(r.transportFrom, null)
  assert.equal(r.transportTo, null)
  assert.equal(r.vendorName, '카페')
  assert.equal(r.totalAmount, 0)
  assert.equal(r.serviceCharge, 0)
})

test('배열로 감싼 응답은 첫 객체를 읽고, 객체가 아니면 읽기 실패를 말한다', () => {
  assert.equal(parseReceiptJson([{ total_amount: 5000 }]).totalAmount, 5000)
  assert.throws(() => parseReceiptJson('nope'), { message: RECEIPT_PARSE_ERROR })
  assert.throws(() => parseReceiptJson(null), { message: RECEIPT_PARSE_ERROR })
})

test('캐시 적중은 저장된 추산 표시를 지키고 카드 종류를 카드번호로 다시 판정한다', () => {
  const cached = toCacheJson(parseReceiptJson({ use_date: '26.01.02.09:00:00', total_amount: 22000, vat: null, card_type: '개인카드', card_number: '9461-****-****-1234' }))
  const r = fromCachedJson(cached)
  assert.equal(r.vat, 2000)
  assert.equal(r.vatCalculated, true)
  assert.equal(r.cardType, '법인카드')
  assert.equal(r.useDate, '2026.01.02.09:00:00')
  // 옛 DARA 캐시: vat_calculated 가 0/1 정수, 카드번호가 비었는데 법인카드면 개인카드
  const legacy = fromCachedJson({ use_date: '2025.12.01.12:00:00', total_amount: 3300, vat: 300, vat_calculated: 0, card_type: '법인카드', card_number: '' })
  assert.equal(legacy.vatCalculated, false)
  assert.equal(legacy.cardType, '개인카드')
})

// ── AI 판독 경로 (P0191 I04d) ─────────────────────────────
// 공통 호출기(gemini-call)는 회의노트 등도 쓴다. 영수증이 기대는 동작만 여기서 잠근다

type Reply = { status: number; body?: unknown }
const calls: { url: string; body: Record<string, unknown> }[] = []

/** 순서대로 소비되는 응답, 마르면 마지막 응답을 되풀이. 시험이 끝나면 되돌린다 */
async function withFetch<T>(replies: Reply[], run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch
  calls.length = 0
  let i = 0
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) })
    const r = replies[Math.min(i++, replies.length - 1)]
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body ?? {} }
  }) as unknown as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = real
  }
}

const IMAGE_PARTS: GeminiPart[] = [{ text: 'p' }, { inlineData: { mimeType: 'image/png', data: 'AAAA' } }]
const ok = (parts: { text: string; thought?: boolean }[], finishReason = 'STOP'): unknown => ({
  candidates: [{ content: { parts }, finishReason }],
  usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
})
// 영수증 판독과 같게 분당 한도 대기를 켠다 (lib/expense/ocr.ts)
const scan = (model = 'gemini-3.7-flash') =>
  callGeminiJson({ prompt: 'p', parts: IMAGE_PARTS, apiKey: 'k', model, waitOnMinuteQuota: true })
const modelOf = (url: string): string => url.split('/models/')[1]?.split(':')[0] ?? ''

async function rejectsWith(run: () => Promise<unknown>, check: (e: GeminiCallError) => void): Promise<void> {
  await assert.rejects(run, (e: unknown) => {
    assert.ok(e instanceof GeminiCallError)
    check(e)
    return true
  })
}

test('이미지 자체 오류(400 입력 문구)는 다른 모델로 넘기지 않고 「파일을 읽을 수 없습니다」로 끝난다', async () => {
  const bad = { status: 400, body: { error: { message: 'Unable to process input image. Please retry or report.' } } }
  await withFetch([bad], () => rejectsWith(scan, (e) => {
    assert.equal(e.reason, 'bad_input')
    assert.equal(calls.length, 1, '모델을 돌렸으면 호출이 둘 이상이다')
    assert.ok(ocrFailureMessage(e.reason, e.blockReason).startsWith('파일을 읽을 수 없습니다'))
  }))
  // 이미지가 없는 호출의 400 은 예전처럼 그 모델만 버리고 다음 모델로 간다 (회의노트 등)
  await withFetch([bad, { status: 200, body: ok([{ text: '{"a":1}' }]) }], async () => {
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-3.7-flash' })
    assert.deepEqual(r.value, { a: 1 })
    assert.equal(calls.length, 2)
  })
})

test('지원 안 하는 형식(unsupported mime type) 400 은 그 모델만 버리고 다음 모델로 간다', async () => {
  const mime = { status: 400, body: { error: { message: 'Unsupported MIME type: image/heic' } } }
  await withFetch([mime, { status: 200, body: ok([{ text: '{"a":1}' }]) }], async () => {
    const r = await scan()
    assert.deepEqual(r.value, { a: 1 })
    assert.equal(calls.length, 2)
    assert.notEqual(modelOf(calls[1].url), modelOf(calls[0].url))
  })
})

test('입력 차단과 금지 내용(PROHIBITED_CONTENT SPII BLOCKLIST)만 재시도 없이 끝난다', async () => {
  await withFetch([{ status: 200, body: { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } } }], () =>
    rejectsWith(scan, (e) => {
      assert.equal(e.reason, 'blocked')
      assert.equal(e.blockReason, 'PROHIBITED_CONTENT')
      assert.equal(calls.length, 1)
      assert.equal(ocrFailureMessage(e.reason, e.blockReason), EXPENSE_OCR_MSG.blocked('금지된 내용으로 판단함'))
    }))
  for (const code of ['SPII', 'BLOCKLIST']) {
    await withFetch([{ status: 200, body: ok([], code) }], () =>
      rejectsWith(scan, (e) => {
        assert.equal(e.reason, 'blocked')
        assert.equal(e.blockReason, code)
        assert.equal(calls.length, 1)
      }))
  }
})

test('SAFETY RECITATION IMAGE_SAFETY 는 다음 모델로 넘기고 사슬 끝까지 막혀야 blocked 로 끝난다', async () => {
  await withFetch([{ status: 200, body: ok([], 'SAFETY') }, { status: 200, body: ok([{ text: '{"a":1}' }]) }], async () => {
    const r = await scan()
    assert.deepEqual(r.value, { a: 1 })
    assert.equal(calls.length, 2)
    assert.notEqual(modelOf(calls[1].url), modelOf(calls[0].url), '차단된 모델에 또 묻지 않는다')
  })
  await withFetch([{ status: 200, body: ok([], 'RECITATION') }], () =>
    rejectsWith(scan, (e) => {
      assert.equal(e.reason, 'blocked')
      assert.equal(e.blockReason, 'RECITATION')
      assert.ok(calls.length > 1, '다음 모델로 가지 않았다')
      assert.equal(new Set(calls.map((c) => modelOf(c.url))).size, calls.length, '모델마다 한 번씩')
    }))
  // 글이 있으면 끝맺음보다 글을 먼저 본다 (예전 동작)
  await withFetch([{ status: 200, body: ok([{ text: '{"a":2}' }], 'SAFETY') }], async () => {
    const r = await scan()
    assert.deepEqual(r.value, { a: 2 })
    assert.equal(calls.length, 1)
  })
})

test('응답 조각을 전부 잇고 생각 조각은 뺀다', async () => {
  const reply = ok([{ text: '생각 중', thought: true }, { text: '{"vendor_name":"카' }, { text: '페","total_amount":5000}' }])
  await withFetch([{ status: 200, body: reply }], async () => {
    const r = await scan()
    assert.deepEqual(r.value, { vendor_name: '카페', total_amount: 5000 })
  })
})

test('분당 한도 429 는 한 번 기다렸다 같은 모델로 다시 부른다, 일일 한도는 기다리지 않는다', async () => {
  const perMinute = {
    status: 429,
    body: { error: { details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel' }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0s' },
    ] } },
  }
  await withFetch([perMinute, { status: 200, body: ok([{ text: '{"a":1}' }]) }], async () => {
    const r = await scan()
    assert.deepEqual(r.value, { a: 1 })
    assert.equal(calls.length, 2)
    assert.equal(modelOf(calls[1].url), modelOf(calls[0].url), '기다린 뒤에는 같은 모델을 다시 부른다')
  })
  // 두 번째 분당 429 는 더 기다리지 않고 다음 모델로 (한 판에 한 번)
  await withFetch([perMinute, perMinute, { status: 200, body: ok([{ text: '{"a":2}' }]) }], async () => {
    const r = await scan()
    assert.deepEqual(r.value, { a: 2 })
    assert.equal(modelOf(calls[1].url), modelOf(calls[0].url))
    assert.notEqual(modelOf(calls[2].url), modelOf(calls[0].url))
  })
  const perDay = {
    status: 429,
    body: { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }, { retryDelay: '0s' }] } },
  }
  await withFetch([perDay, { status: 200, body: ok([{ text: '{"a":3}' }]) }], async () => {
    await scan()
    assert.notEqual(modelOf(calls[1].url), modelOf(calls[0].url), '일일 한도는 기다리지 않고 다음 모델로')
  })
})

test('대기 옵션이 없는 호출자(회의노트, 관리자 처방 등)는 분당 429 에도 기다리지 않고 다음 모델로 간다', async () => {
  const perMinute = {
    status: 429,
    body: { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel' }] }, { retryDelay: '0s' }] } },
  }
  await withFetch([perMinute, { status: 200, body: ok([{ text: '{"a":1}' }]) }], async () => {
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-3.7-flash' })
    assert.equal(calls.length, 2)
    assert.notEqual(modelOf(calls[1].url), modelOf(calls[0].url))
  })
  // 켜도 기다린 뒤 한 번 부를 시간이 안 남으면 기다리지 않는다
  await withFetch([perMinute, { status: 200, body: ok([{ text: '{"a":1}' }]) }], async () => {
    await callGeminiJson({
      prompt: 'p', parts: IMAGE_PARTS, apiKey: 'k', model: 'gemini-3.7-flash',
      waitOnMinuteQuota: true, overallTimeoutMs: PER_MINUTE_WAIT_CALL_RESERVE_MS - 1_000,
    })
    assert.notEqual(modelOf(calls[1].url), modelOf(calls[0].url))
  })
})

test('생각 전용 모델은 생각을 켜고 같은 모델로 다시 부른다', async () => {
  const needsThinking = { status: 400, body: { error: { message: 'Budget 0 is invalid. This model only works in thinking mode.' } } }
  await withFetch([needsThinking, { status: 200, body: ok([{ text: '{"a":1}' }]) }], async () => {
    const r = await scan()
    assert.deepEqual(r.value, { a: 1 })
    assert.equal(calls.length, 2)
    assert.equal(modelOf(calls[1].url), modelOf(calls[0].url))
    const first = calls[0].body.generationConfig as Record<string, unknown>
    const second = calls[1].body.generationConfig as Record<string, unknown>
    assert.deepEqual(first.thinkingConfig, { thinkingBudget: 0 })
    assert.equal(second.thinkingConfig, undefined, '생각을 켜면 예산 0 을 싣지 않는다')
    assert.equal(second.maxOutputTokens, (first.maxOutputTokens as number) + THINKING_RETRY_EXTRA_TOKENS)
  })
})

test('빈 판독은 실패로 본다, 한 칸이라도 읽었으면 판독이다', () => {
  assert.equal(isEmptyReceipt(parseReceiptJson({})), true)
  assert.equal(isEmptyReceipt(parseReceiptJson({ vendor_name: null, total_amount: 0, use_date: '', business_number: '' })), true)
  assert.equal(isEmptyReceipt(parseReceiptJson({ vendor_name: '카페' })), false)
  assert.equal(isEmptyReceipt(parseReceiptJson({ total_amount: 1000 })), false)
})

test('실패 사유마다 사람이 읽을 말이 있고 HTTP 번호나 영문 코드를 싣지 않는다', () => {
  for (const reason of ['bad_input', 'blocked', 'auth', 'quota', 'no_model', 'timeout', 'bad_json', 'truncated', 'server', 'network']) {
    const msg = ocrFailureMessage(reason, 'SAFETY')
    assert.ok(msg.length > 0)
    assert.ok(!/\d{3}|SAFETY|HTTP/.test(msg), msg)
    assert.ok(!msg.includes('!'), msg)
  }
  assert.equal(ocrFailureMessage('blocked', 'NEW_CODE'), EXPENSE_OCR_MSG.blocked('공급자 기준에 걸림'))
})

// 캐시 쓰기는 server-only 모듈 안이라 시험이 못 연다, 코드의 약속을 읽어 잠근다
test('보안: 다시 읽기도 canWrite 뒤에서만, 캐시는 확인된 본인 user_id 로만 덮는다, 빈 판독은 캐시에 안 넣는다', () => {
  const route = readFileSync(new URL('../../app/api/expense/scan/route.ts', import.meta.url), 'utf8')
  const ocr = readFileSync(new URL('./ocr.ts', import.meta.url), 'utf8')
  const writeAt = route.indexOf('canWrite(EXPENSE_HREF)')
  const freshAt = route.indexOf("searchParams.get('fresh')")
  assert.ok(writeAt > 0 && freshAt > writeAt, '다시 읽기는 쓰기 권한 확인 뒤에 읽는다')
  assert.match(route, /scanForUser\(db, user\.id, upload, \{ fresh \}\)/)
  // 캐시를 쓰는 upsert 는 한 곳, user_id 는 input.userId 하나
  assert.equal(ocr.split('.upsert(').length - 1, 1)
  assert.match(ocr, /user_id: input\.userId,\s*image_hash: imageHash/)
  // 빈 판독은 runOcr 가 던져 writeCache 에 닿지 않는다
  const run = ocr.slice(ocr.indexOf('async function runOcr'), ocr.indexOf('function cacheWriter'))
  assert.match(run, /if \(isEmptyReceipt\(parsed\)\) throw new ExpenseUserError\(EXPENSE_OCR_MSG\.empty\)/)
})
