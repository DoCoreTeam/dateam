// lib/ai/gemini-call.ts — 공통 호출기 가드
//
// 왜(v0.7.571): 27개 파일이 각자 fetch를 조립하면서 **타임아웃이 0곳**이었다. 모델이 매달리면
// 화면은 "분석 중…"에 고정되고(실측 33초/84초), 429·503 한 번이면 그대로 실패했다.
// 여기서 잠그는 계약: ① 모든 호출에 타임아웃이 붙는다 ② 재시도로 안 풀리는 실패는 재시도하지 않는다
// ③ 모든 실패가 사용자가 읽을 수 있는 말을 갖는다(조용히 삼키지 않는다).

import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  GEMINI_MAX_OUTPUT_TOKENS,
  GeminiCallError,
  callGeminiJson,
  isQuotaCooling, resetQuotaCooling, QUOTA_COOLDOWN_MS,
  MODEL_DEAD_COOLDOWN_MS, markModelDead, liveModelChain, resetModelDeath, setChainLedgerForTest,
  MODEL_SERVER_FAIL_PER_PRINCIPAL, MODEL_SERVER_FAIL_MIN_PRINCIPALS, noteModelServerFailure, modelRestReason,
  isModelGoneMessage, isModelDeadForKey, markModelDeadForKey, shouldRotateOnGone, isInvalidModelNameMessage, modelRestSizes, MODEL_REST_MAX,
  type GeminiKeyPool,
} from './gemini-call.ts'
import type { AiLedger, CallLogRow } from './guarded-call.ts'
import type { KeyPoolEntry, KeyOutcome } from './key-pool.ts'
import { DEFAULT_GEMINI_MODEL, resolveGeminiModelChain } from './gemini-model.ts'
import { FALLBACK_MODELS } from './fallback-text.ts'

type Reply = { status: number; body?: unknown }

const realFetch = globalThis.fetch
const calls: { url: string; init: RequestInit }[] = []

/** 순서대로 소비되는 응답 큐. 큐가 마르면 마지막 응답을 계속 돌려준다. */
function stubFetch(replies: Reply[]): void {
  let i = 0
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init })
    const r = replies[Math.min(i++, replies.length - 1)]
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => r.body ?? {},
    }
  }) as unknown as typeof fetch
}

/** 정상 JSON 응답 한 건. */
function okBody(text: string, finishReason = 'STOP'): unknown {
  return {
    candidates: [{ content: { parts: [{ text }] }, finishReason }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30 },
  }
}

afterEach(() => {
  globalThis.fetch = realFetch
  calls.length = 0
  // 죽음 기억은 모듈 상태라 시험 사이에 샌다. 앞 시험의 404 가 뒤 시험의 사슬을 바꾸면 안 된다
  resetModelDeath()
  setChainLedgerForTest(null)
})

describe('요청 조립', () => {
  it('★ 모든 호출에 타임아웃 신호가 붙는다 — 없으면 화면이 영원히 "분석 중…"에 멈춘다', async () => {
    stubFetch([{ status: 200, body: okBody('{"a":1}') }])
    await callGeminiJson({ prompt: 'p', apiKey: 'k' })
    assert.equal(calls.length, 1)
    assert.ok(calls[0].init.signal, 'signal 이 없으면 요청이 안 끝나도 아무도 못 끊는다')
  })

  it('JSON 모드와 출력 상한을 실어 보낸다 — 상한이 곧 무손실의 전제다', async () => {
    stubFetch([{ status: 200, body: okBody('{"a":1}') }])
    await callGeminiJson({ prompt: '회의 본문', apiKey: 'k' })
    const body = JSON.parse(String(calls[0].init.body))
    assert.equal(body.generationConfig.responseMimeType, 'application/json')
    assert.equal(body.generationConfig.maxOutputTokens, GEMINI_MAX_OUTPUT_TOKENS)
    assert.equal(body.contents[0].parts[0].text, '회의 본문')
  })

  it('설정 모델이 쓸 수 있으면 그 모델부터 부른다 — 어드민 선택을 존중한다', async () => {
    stubFetch([{ status: 200, body: okBody('{"a":1}') }])
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-3.7-flash' })
    assert.ok(calls[0].url.includes('gemini-3.7-flash'))
    assert.equal(r.model, 'gemini-3.7-flash')
    assert.equal(r.fallbackNotice, null)
  })
})

describe('성공 경로', () => {
  it('파싱 결과와 토큰 사용량을 함께 돌려준다', async () => {
    stubFetch([{ status: 200, body: okBody('{"summary":"요약"}') }])
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k' })
    assert.deepEqual(r.value, { summary: '요약' })
    assert.deepEqual(r.usage, { prompt: 10, output: 20, total: 30 })
  })

  it('★ 산문에 섞여 와도 건져낸다 — 여기서 죽으면 사용자는 이유를 모른 채 실패만 본다', async () => {
    stubFetch([{ status: 200, body: okBody('알겠습니다.\n{"summary":"요약"}\n감사합니다.') }])
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k' })
    assert.deepEqual(r.value, { summary: '요약' })
  })
})

describe('모델 폴백', () => {
  it('★ 404 모델은 버리고 다음 모델로 간다 — 죽은 모델 하나가 기능 전체를 죽이지 않는다', async () => {
    stubFetch([{ status: 404 }, { status: 200, body: okBody('{"a":1}') }])
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' })
    assert.deepEqual(r.value, { a: 1 })
    assert.equal(r.model, DEFAULT_GEMINI_MODEL)
  })

  it('★ 대체했으면 그 사실을 알린다 — 조용히 바꾸면 왜 결과가 다른지 아무도 모른다', async () => {
    stubFetch([{ status: 404 }, { status: 200, body: okBody('{"a":1}') }])
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' })
    assert.ok(r.fallbackNotice)
    assert.ok(r.fallbackNotice.includes(DEFAULT_GEMINI_MODEL))
  })

  it('★ JSON 대신 산문만 내는 모델은 재시도하지 않고 다음 모델로 — 같은 모델에 또 물어야 답이 같다', async () => {
    stubFetch([
      { status: 200, body: okBody('*   Input text: ... 사고과정만 있고 JSON이 없음') },
      { status: 200, body: okBody('{"a":1}') },
    ])
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k' })
    assert.deepEqual(r.value, { a: 1 })
    assert.equal(calls.length, 2, '같은 모델로 재시도했으면 호출이 3번 이상이다')
  })

  it('JSON을 못 내는 설정 모델(Gemma)은 아예 부르지 않는다', async () => {
    stubFetch([{ status: 200, body: okBody('{"a":1}') }])
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemma-4-26b-a4b-it' })
    assert.ok(!calls.some((c) => c.url.includes('gemma')))
  })
})

describe('재시도로 안 풀리는 실패는 즉시 말한다', () => {
  it('★ 401은 재시도하지 않는다 — "다시 시도해 주세요"라고 해놓고 100% 또 실패하면 안 된다', async () => {
    stubFetch([{ status: 401 }])
    await assert.rejects(
      () => callGeminiJson({ prompt: 'p', apiKey: 'bad' }),
      (e: unknown) => {
        assert.ok(e instanceof GeminiCallError)
        assert.equal(e.reason, 'auth')
        assert.ok(e.userMessage.includes('관리자 설정'))
        return true
      }
    )
    assert.equal(calls.length, 1)
  })

  it('★ 출력 상한에서 잘리면 "파싱 실패"로 뭉뚱그리지 않고 잘렸다고 말한다', async () => {
    stubFetch([{ status: 200, body: okBody('{"a":1', 'MAX_TOKENS') }])
    await assert.rejects(
      () => callGeminiJson({ prompt: 'p', apiKey: 'k' }),
      (e: unknown) => {
        assert.ok(e instanceof GeminiCallError)
        assert.equal(e.reason, 'truncated')
        assert.ok(e.userMessage.includes('나눠서'), '무엇을 하면 되는지 말해야 한다')
        return true
      }
    )
  })

  it('API 키가 없으면 부르기 전에 막는다 — 헛된 왕복을 만들지 않는다', async () => {
    stubFetch([{ status: 200, body: okBody('{"a":1}') }])
    await assert.rejects(
      () => callGeminiJson({ prompt: 'p', apiKey: '' }),
      (e: unknown) => {
        assert.ok(e instanceof GeminiCallError)
        assert.equal(e.reason, 'auth')
        return true
      }
    )
    assert.equal(calls.length, 0)
  })
})

describe('전부 실패했을 때', () => {
  it('★ 모든 모델이 죽으면 사용자가 읽을 수 있는 말과 시도 경로를 함께 준다', async () => {
    stubFetch([{ status: 404 }])
    await assert.rejects(
      () => callGeminiJson({ prompt: 'p', apiKey: 'k' }),
      (e: unknown) => {
        assert.ok(e instanceof GeminiCallError)
        assert.ok(e.userMessage.length > 0)
        assert.ok(e.attempts.length >= 2, '어떤 모델을 시도했는지 남아야 원인을 찾는다')
        return true
      }
    )
  })

  it('★ 전부 산문만 내면 모델을 바꾸라고 구체적으로 안내한다', async () => {
    stubFetch([{ status: 200, body: okBody('JSON이 아닌 설명') }])
    await assert.rejects(
      () => callGeminiJson({ prompt: 'p', apiKey: 'k' }),
      (e: unknown) => {
        assert.ok(e instanceof GeminiCallError)
        assert.equal(e.reason, 'bad_json')
        assert.ok(e.userMessage.includes(DEFAULT_GEMINI_MODEL))
        assert.ok(e.userMessage.includes('Gemma'))
        return true
      }
    )
  })

  it('전체 데드라인을 넘기면 더 시도하지 않는다 — 몇 분씩 매달리지 않는다', async () => {
    stubFetch([{ status: 500 }])
    await assert.rejects(
      () => callGeminiJson({ prompt: 'p', apiKey: 'k', overallTimeoutMs: 0 }),
      (e: unknown) => {
        assert.ok(e instanceof GeminiCallError)
        assert.equal(e.reason, 'timeout')
        return true
      }
    )
    assert.equal(calls.length, 0, '데드라인이 지났으면 한 번도 부르지 않는다')
  })
})

/* ── 두 번째 공급자 폴백 + 한도 회로 차단기 ─────────────────────────
 * 왜(실측 2026-08-27): 조직 키가 무료 티어였다 — quotaId …PerProjectPerModel-FreeTier, 값 20.
 * 한도가 **프로젝트 단위**라 모델을 바꿔도 같이 막힌다. 모델 폴백만으로는 못 푼다.
 * 여기서 잠그는 계약:
 *   ① 폴백 키를 준 호출만 다른 공급자로 나간다(주지 않은 기능이 몰래 새면 안 된다)
 *   ② 사슬 전체가 한도로 막힌 직후에는 두드리지 않고 건너뛴다(헛호출 270회를 막는다)
 *   ③ Gemini 가 다시 답하면 냉각은 즉시 풀린다
 */
describe('두 번째 공급자 폴백', () => {
  afterEach(() => { resetQuotaCooling() })

  it('★ 폴백 키를 주지 않으면 다른 공급자로 나가지 않는다 — 데이터가 몰래 새면 안 된다', async () => {
    resetQuotaCooling()
    stubFetch([{ status: 429 }])
    await assert.rejects(() => callGeminiJson({ prompt: 'p', apiKey: 'k' }))
    assert.ok(
      calls.every((c) => c.url.includes('generativelanguage')),
      'Gemini 외의 호스트로 나간 요청이 있으면 안 된다',
    )
  })

  it('★ 사슬이 전부 한도로 막히면 폴백 공급자로 넘어가 결과를 낸다', async () => {
    resetQuotaCooling()
    let i = 0
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      i += 1
      if (String(url).includes('generativelanguage')) {
        return { ok: false, status: 429, json: async () => ({}) }
      }
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: '{"found":true}' } }] }),
      }
    }) as unknown as typeof fetch

    const res = await callGeminiJson({ prompt: 'p', apiKey: 'k', fallbackApiKey: 'fb' })
    assert.deepEqual(res.value, { found: true })
    assert.ok(res.fallbackNotice, '다른 공급자로 처리했으면 화면에 그 사실이 전달돼야 한다')
    assert.ok(i > 1)
  })

  it('★ 한도로 막힌 직후의 호출은 Gemini 를 두드리지 않는다', async () => {
    resetQuotaCooling()
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).includes('generativelanguage')) {
        return { ok: false, status: 429, json: async () => ({}) }
      }
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: '{"ok":1}' } }] }),
      }
    }) as unknown as typeof fetch

    await callGeminiJson({ prompt: 'p', apiKey: 'k', fallbackApiKey: 'fb' })
    assert.ok(isQuotaCooling(), '한도를 확인했으면 기억한다')

    calls.length = 0
    await callGeminiJson({ prompt: 'p2', apiKey: 'k', fallbackApiKey: 'fb' })
    assert.equal(
      calls.filter((c) => c.url.includes('generativelanguage')).length, 0,
      '두 번째 호출은 Gemini 를 한 번도 부르지 않는다',
    )
  })

  it('냉각 창은 분 단위다 — 너무 짧으면 무의미하고 너무 길면 안 돌아온다', () => {
    assert.ok(QUOTA_COOLDOWN_MS >= 60_000)
    assert.ok(QUOTA_COOLDOWN_MS <= 60 * 60_000)
  })
})

describe('한도를 한도라고 부른다 (P0030 I02)', () => {
  // 실측 2026-09-20: 한도로 막힌 호출 23,096건이 「AI 연결 실패 · 서버 응답 없음 —
  // 잠시 후 다시 시도해 주세요」로 올라갔다. 사용자는 본문을 줄이거나 새로고침을 했고,
  // 부르는 쪽(발견 루프)은 한도가 아니라고 읽어 남은 대조쌍을 끝까지 두드렸다.
  afterEach(() => { resetQuotaCooling() })

  /** 1회차로 냉각을 켠다 — 사슬 전부 429, 폴백은 성공 */
  async function warmCooling(): Promise<void> {
    globalThis.fetch = (async (url: string) => {
      const u = String(url)
      if (u.includes('generativelanguage')) return { ok: false, status: 429, json: async () => ({}) }
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: '{"ok":1}' } }] }),
      }
    }) as unknown as typeof fetch
    await callGeminiJson({ prompt: 'warm', apiKey: 'k', fallbackApiKey: 'fb' })
    assert.ok(isQuotaCooling(), '냉각이 켜져야 다음 회차가 Gemini 를 건너뛴다')
  }

  it('★ Gemini 를 건너뛴 뒤 폴백이 한도와 무관하게 실패해도 이유는 quota 다', async () => {
    // 이 경우가 핵심이다. 폴백이 429 로 죽으면 폴백 쪽 이유가 quota 라 어차피 맞는다.
    // 폴백이 **다른 이유로** 죽을 때, 사슬이 한 바퀴도 안 돌아 lastReason 이 초기값
    // 'server' 로 남던 자리가 드러난다. Gemini 를 건너뛴 이유는 여전히 한도다.
    await warmCooling()

    // 폴백은 200 이지만 본문이 비어 있다 → HTTP 상태가 없는 실패
    globalThis.fetch = (async () => ({
      ok: true, status: 200, json: async () => ({ choices: [] }),
    })) as unknown as typeof fetch

    const err = await callGeminiJson({ prompt: 'p2', apiKey: 'k', fallbackApiKey: 'fb' })
      .then(() => null, (e: unknown) => e)

    assert.ok(err instanceof GeminiCallError, '실패는 GeminiCallError 로 올라온다')
    assert.equal(
      err.reason, 'quota',
      'Gemini 를 건너뛴 이유가 한도인데 server 로 올라오면 '
      + '부르는 쪽의 멈춤 장치가 안 걸린다 (실측 23,096건이 그 자리였다)',
    )
  })

  it('폴백이 429 면 그것도 quota 다', async () => {
    await warmCooling()
    globalThis.fetch = (async () => ({ ok: false, status: 429, json: async () => ({}) })) as unknown as typeof fetch
    const err = await callGeminiJson({ prompt: 'p3', apiKey: 'k', fallbackApiKey: 'fb' })
      .then(() => null, (e: unknown) => e as GeminiCallError)
    assert.equal(err!.reason, 'quota')
  })

  it('★ 그때 사용자 문구가 「잠시 후 다시」가 아니라 한도 안내다', async () => {
    globalThis.fetch = (async (url: string) => {
      const u = String(url)
      if (u.includes('generativelanguage')) return { ok: false, status: 429, json: async () => ({}) }
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: '{"ok":1}' } }] }),
      }
    }) as unknown as typeof fetch
    await callGeminiJson({ prompt: 'p', apiKey: 'k', fallbackApiKey: 'fb' })

    globalThis.fetch = (async () => ({ ok: false, status: 429, json: async () => ({}) })) as unknown as typeof fetch
    const err = await callGeminiJson({ prompt: 'p2', apiKey: 'k', fallbackApiKey: 'fb' })
      .then(() => null, (e: unknown) => e as GeminiCallError)

    assert.match(err!.userMessage, /한도/, '한도라고 말해야 사용자가 내일 다시 온다')
    assert.doesNotMatch(
      err!.userMessage, /서버 응답 없음/,
      '서버 문제로 말하면 사용자는 새로고침을 반복한다',
    )
  })

  it('폴백 키가 거부되면 기다리라고 하지 않는다', async () => {
    stubFetch([{ status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }, { status: 401 }])
    const err = await callGeminiJson({ prompt: 'p', apiKey: 'k', fallbackApiKey: 'fb' })
      .then(() => null, (e: unknown) => e as GeminiCallError)

    assert.equal(err!.reason, 'auth')
    assert.match(err!.userMessage, /키/, '키를 다시 등록하라고 말해야 한다')
  })
})

/* ── 키 여러 개 ────────────────────────────────────────────────
   왜 세나: 키가 마르면 그 공급자를 쓰는 기능이 **그날 전부** 멈춘다. 그런데 이 실패는
   조용하다 — 화면에는 「AI 사용량 한도를 초과했습니다」만 뜨고, 남은 키가 있었는지는
   아무 데도 안 나온다. 그래서 「다음 키를 실제로 두드렸나」를 호출 수로 센다. */

function keyEntry(label: string, apiKey: string): KeyPoolEntry {
  return {
    id: label, provider: 'gemini', label, apiKey,
    priority: 0, isPaid: false, isActive: true, cooldownUntil: null,
    disabledReason: null, consecutiveFailures: 0,
  }
}

/** 이 호출이 어느 키를 썼나 — 헤더로 센다 */
const usedKeys = (): string[] =>
  calls.map((c) => String((c.init.headers as Record<string, string>)['x-goog-api-key']))

const QUOTA_429 = { status: 429, body: { error: { message: 'RESOURCE_EXHAUSTED: quota exceeded' } } }

describe('키 여러 개', () => {
  afterEach(() => { resetQuotaCooling() })

  it('★ 429 를 받으면 같은 모델을 다음 키로 한 번 더 부른다', async () => {
    stubFetch([QUOTA_429, { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('첫째', 'k1'), keyEntry('둘째', 'k2')] }

    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k1', model: 'gemini-3.7-flash', keys })

    assert.deepEqual(r.value, { a: 1 })
    assert.deepEqual(usedKeys(), ['k1', 'k2'], '두 번째 키로 이어 부르지 않았다')
    assert.ok(calls.every((c) => c.url.includes('gemini-3.7-flash')),
      '모델을 먼저 바꾸면 같은 키로 사슬을 다 태우고서야 다음 키에 닿는다')
  })

  it('★ 키가 하나면 호출 횟수가 전과 같다 — 키 교체가 헛호출을 늘리지 않는다', async () => {
    stubFetch([QUOTA_429, { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('하나', 'k1')] }

    await callGeminiJson({ prompt: 'p', apiKey: 'k1', keys }).catch(() => {})
    const withPool = calls.length

    calls.length = 0
    resetQuotaCooling()
    stubFetch([QUOTA_429, { status: 200, body: okBody('{"a":1}') }])
    await callGeminiJson({ prompt: 'p', apiKey: 'k1' }).catch(() => {})

    assert.equal(withPool, calls.length)
  })

  it('★ 키를 다 쓰기 전에는 공급자 전체를 건너뛰지 않는다 — 멀쩡한 키를 두고 10분을 버리면 안 된다', async () => {
    stubFetch([QUOTA_429, { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('첫째', 'k1'), keyEntry('둘째', 'k2')] }

    await callGeminiJson({ prompt: 'p', apiKey: 'k1', fallbackApiKey: 'fb', keys })

    assert.equal(isQuotaCooling(), false)
  })

  it('★ 키가 전부 한도면 그때 두 번째 공급자로 내려간다', async () => {
    // Gemini 는 무엇을 물어도 429, 폴백 공급자는 답한다
    let i = 0
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      i += 1
      if (String(url).includes('generativelanguage')) {
        return { ok: false, status: 429, json: async () => QUOTA_429.body }
      }
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: '{"a":1}' } }], usage: {} }),
      }
    }) as unknown as typeof fetch

    const keys: GeminiKeyPool = { entries: [keyEntry('첫째', 'k1'), keyEntry('둘째', 'k2')] }
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k1', fallbackApiKey: 'fb', keys })

    assert.deepEqual(r.value, { a: 1 })
    assert.ok(usedKeys().includes('k2'), '두 번째 키를 건너뛰고 공급자부터 바꿨다')
    assert.ok(isQuotaCooling(), '키를 다 써 본 뒤에는 기억한다')
    assert.ok(i > 0)
  })

  it('★ 인증이 깨진 키는 즉시 끝내지 않고 다음 키로 넘어간다', async () => {
    stubFetch([{ status: 401, body: { error: { message: 'API key not valid' } } },
               { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('깨진것', 'k1'), keyEntry('멀쩡한것', 'k2')] }

    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k1', keys })

    assert.deepEqual(r.value, { a: 1 })
    assert.deepEqual(usedKeys(), ['k1', 'k2'])
  })

  it('결말이 표에 적히도록 그대로 넘어간다 — 한도는 quota, 인증은 auth, 성공은 ok', async () => {
    const seen: { label: string; outcome: KeyOutcome }[] = []
    const keys: GeminiKeyPool = {
      entries: [keyEntry('첫째', 'k1'), keyEntry('둘째', 'k2')],
      record: async (entry, outcome) => { seen.push({ label: entry.label, outcome }) },
    }
    stubFetch([QUOTA_429, { status: 200, body: okBody('{"a":1}') }])

    await callGeminiJson({ prompt: 'p', apiKey: 'k1', keys })

    assert.deepEqual(seen, [{ label: '첫째', outcome: 'quota' }, { label: '둘째', outcome: 'ok' }])
  })

  it('기록이 실패해도 호출은 그대로 끝난다', async () => {
    const keys: GeminiKeyPool = {
      entries: [keyEntry('첫째', 'k1')],
      record: async () => { throw new Error('표가 없다') },
    }
    stubFetch([{ status: 200, body: okBody('{"a":1}') }])

    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k1', keys })

    assert.deepEqual(r.value, { a: 1 })
  })
})

describe('원장의 모델 칸은 실제로 답한 모델이다', () => {
  function spyCalls(): CallLogRow[] {
    const rows: CallLogRow[] = []
    const ledger: AiLedger = {
      async recordCall(r) { rows.push(r) },
      async recordTransfer() {},
    }
    setChainLedgerForTest(ledger)
    return rows
  }

  it('★ 설정 모델이 404 를 내고 예비 모델이 답하면 예비 모델을 적는다', async () => {
    const rows = spyCalls()
    stubFetch([{ status: 404 }, { status: 200, body: okBody('{"a":1}') }])
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' })
    assert.equal(r.model, DEFAULT_GEMINI_MODEL)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].model_name, DEFAULT_GEMINI_MODEL, '설정 모델 이름이 적혔다')
    assert.equal(rows[0].ok, true)
  })

  it('★ 사슬이 전부 실패하면 마지막으로 시도한 모델을 적는다', async () => {
    const rows = spyCalls()
    stubFetch([{ status: 404 }])
    await assert.rejects(callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' }), GeminiCallError)
    const chain = resolveGeminiModelChain('gemini-2.0-flash', { requireJson: true })
    assert.ok(chain.length > 1, '사슬이 하나뿐이면 이 시험이 아무것도 못 본다')
    assert.equal(rows.length, 1)
    assert.equal(rows[0].ok, false)
    assert.equal(rows[0].model_name, chain[chain.length - 1])
  })
})

describe('모델 죽음 기억', () => {
  it('★ model-dead 를 낸 모델은 다음 호출에서 두드리지 않는다 (설정 모델이어도)', async () => {
    stubFetch([{ status: 404 }, { status: 200, body: okBody('{"a":1}') }, { status: 200, body: okBody('{"a":2}') }])
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' })
    assert.equal(calls.length, 2)

    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' })
    assert.equal(calls.length, 3, '죽은 모델을 또 두드렸다')
    assert.ok(!calls[2].url.includes('gemini-2.0-flash'))
    assert.equal(r.model, DEFAULT_GEMINI_MODEL)
    assert.ok(r.fallbackNotice, '설정 모델을 건너뛰었으면 그 사실을 알린다')
  })

  it('★ 정해진 시간이 지나면 다시 사슬에 넣는다', () => {
    markModelDead('a', '시험', 1_000)
    assert.deepEqual(
      liveModelChain(['a', 'b'], 1_000 + MODEL_DEAD_COOLDOWN_MS - 1),
      { chain: ['b'], skipped: [{ model: 'a', reason: '시험' }] },
    )
    assert.deepEqual(liveModelChain(['a', 'b'], 1_000 + MODEL_DEAD_COOLDOWN_MS), { chain: ['a', 'b'], skipped: [] })
  })

  it('★ 사슬이 모두 빠지면 원래 사슬로 부른다 — 갈 곳을 없애지 않는다', () => {
    markModelDead('a', '시험', 0)
    markModelDead('b', '시험', 0)
    assert.deepEqual(liveModelChain(['a', 'b'], 1), { chain: ['a', 'b'], skipped: [] })
  })

  it('죽음 기억은 분 단위다 (이름 붙인 상수)', () => {
    assert.equal(MODEL_DEAD_COOLDOWN_MS, 10 * 60_000)
  })
})

describe('모델 죽음 기억은 모델이 없을 때만 남긴다', () => {
  const GONE_404 = 'models/gemini-2.0-flash is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.'
  const DEPRECATED_400 = 'models/gemini-2.0-flash has been deprecated. Consider switching to a different model, for example gemini-2.5-flash.'
  const FIELD_DEPRECATED_400 = 'Invalid argument: generation_config.response_schema.nullable has been deprecated, use anyOf instead.'

  it('모델 없음 문구는 실제 Gemini 응답과 맞고, 요청 쪽 400 문구와는 안 맞는다', () => {
    assert.ok(isModelGoneMessage(GONE_404, 'gemini-2.0-flash'))
    assert.ok(isModelGoneMessage(DEPRECATED_400, 'gemini-2.0-flash'))
    // 이름이 같이 있어야 한다: 필드 폐지 안내, 다른 모델의 폐지 안내, 이름이 더 긴 다른 모델은 아니다
    assert.ok(!isModelGoneMessage(FIELD_DEPRECATED_400, 'gemini-2.0-flash'))
    assert.ok(!isModelGoneMessage('models/gemini-1.5-pro has been deprecated.', 'gemini-2.0-flash'))
    assert.ok(!isModelGoneMessage('models/gemini-2.0-flash-lite has been deprecated.', 'gemini-2.0-flash'))
    for (const m of [
      'Invalid JSON payload received. Unknown name "responseSchema" at \'generation_config\': Cannot find field.',
      'JSON mode is not enabled for models/gemma-3-27b-it',
      'Request payload size exceeds the limit: 20971520 bytes.',
      'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).',
    ]) assert.ok(!isModelGoneMessage(m, 'gemini-2.0-flash'), m)
  })

  it('★ 일반 400 은 기억하지 않는다 — 판독 설정 모델이 다음 호출에서 다시 첫 번째로 불린다', async () => {
    const parts = [{ text: '영수증' }, { inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } }]
    stubFetch([
      { status: 400, body: { error: { message: 'Request payload size exceeds the limit: 20971520 bytes.' } } },
      { status: 200, body: okBody('{"a":1}') },
      { status: 200, body: okBody('{"a":2}') },
    ])
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash', parts })
    assert.ok(calls[1] && !calls[1].url.includes('gemini-2.0-flash'), '이번 호출에서는 다음 모델로 넘어간다')
    assert.equal(modelRestReason('gemini-2.0-flash'), null, '요청 쪽 400 을 모델 죽음으로 기억했다')

    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash', parts })
    assert.ok(calls[2].url.includes('gemini-2.0-flash'), '설정 모델을 건너뛰었다')
    assert.equal(r.model, 'gemini-2.0-flash')
  })

  it('★ 404 모델 없음은 기억하고 attempts 에 쉬는 사유가 보인다', async () => {
    stubFetch([
      { status: 404, body: { error: { message: GONE_404 } } },
      { status: 200, body: okBody('{"a":1}') },
    ])
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' })
    assert.match(modelRestReason('gemini-2.0-flash') ?? '', /HTTP 404/)

    // 다음 호출이 사슬을 다 못 넘으면 attempts 에 「쉬는 중(사유)」가 남는다
    stubFetch([{ status: 401 }])
    const e = await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' }).catch((x) => x)
    assert.ok(e instanceof GeminiCallError)
    assert.ok(e.attempts.some((a) => /^gemini-2\.0-flash: 쉬는 중\(.*HTTP 404.*\)$/.test(a)), e.attempts.join(' | '))
  })

  it('★ 필드 폐지 400 은 기억하지 않는다 — 모델 이름이 본문에 없다', async () => {
    stubFetch([
      { status: 400, body: { error: { message: FIELD_DEPRECATED_400 } } },
      { status: 200, body: okBody('{"a":1}') },
    ])
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' })
    assert.equal(modelRestReason('gemini-2.0-flash'), null)
  })

  it('★ 모델 이름이 든 지원 종료 400 은 기억한다', async () => {
    stubFetch([
      { status: 400, body: { error: { message: DEPRECATED_400 } } },
      { status: 200, body: okBody('{"a":1}') },
    ])
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash' })
    assert.notEqual(modelRestReason('gemini-2.0-flash'), null)
  })

  it('★ 빈 응답은 기억하지 않고 서버 오류 연속 수에도 안 든다', async () => {
    const empty = { status: 200, body: { candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] } }
    stubFetch([empty, empty, empty, { status: 200, body: okBody('{"a":1}') }])
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash', feature: 'f' })
    assert.equal(modelRestReason('gemini-2.0-flash'), null)
    // 빈 응답이 창구 f 의 한 번으로 셌다면 아래 세 번으로 두 주체가 각각 2번에 닿는다
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'feature:f'), false)
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'actor:b'), false)
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'actor:b'), false)
    assert.equal(modelRestReason('gemini-2.0-flash'), null)
  })

  it('★ 503 은 한 번으로 빼지 않는다 — 호출을 통째로 실패해도 기억이 없고, 창구 이름으로 센다', async () => {
    const r503 = [{ status: 503 }, { status: 503 }, { status: 503 }, { status: 200, body: okBody('{"a":1}') }]
    stubFetch(r503)
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash', feature: 'expense/receipt' })
    assert.equal(modelRestReason('gemini-2.0-flash'), null)
    // 그 한 번은 창구 이름으로 셌다: 같은 창구 한 번 더 + 다른 주체 두 번이면 빠진다
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'feature:expense/receipt'), false)
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'actor:b'), false)
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'actor:b'), true)
    assert.match(modelRestReason('gemini-2.0-flash') ?? '', /HTTP 503, 호출 주체 2곳이 각각 연속 2회 이상/)
  })

  it('★ A 3번 + B 1번은 안 뺀다', () => {
    for (let i = 0; i < 3; i++) assert.equal(noteModelServerFailure('m', 503, 'actor:a', 0), false)
    assert.equal(noteModelServerFailure('m', 503, 'actor:b', 0), false)
    assert.equal(modelRestReason('m', 1), null, '한 주체의 반복 실패로 조건이 채워졌다')
  })

  it('★ A 2번 + B 2번은 뺀다', () => {
    assert.equal(MODEL_SERVER_FAIL_PER_PRINCIPAL, 2)
    assert.equal(MODEL_SERVER_FAIL_MIN_PRINCIPALS, 2)
    assert.equal(noteModelServerFailure('m', 503, 'actor:a', 0), false)
    assert.equal(noteModelServerFailure('m', 503, 'actor:b', 0), false)
    assert.equal(noteModelServerFailure('m', 503, 'actor:a', 0), false)
    assert.equal(noteModelServerFailure('m', 503, 'actor:b', 0), true)
    assert.notEqual(modelRestReason('m', 1), null)
  })

  it('★ 어느 주체든 답하면 그 모델의 모든 연속 수가 0 으로 돌아간다', async () => {
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'actor:a'), false)
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'actor:a'), false)
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'actor:b'), false)
    stubFetch([{ status: 200, body: okBody('{"a":1}') }])
    await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash', actorId: 'c' })
    // 초기화가 안 됐다면 B 한 번으로 A 2 + B 2 가 된다
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'actor:b'), false)
    assert.equal(noteModelServerFailure('gemini-2.0-flash', 503, 'actor:a'), false)
    assert.equal(modelRestReason('gemini-2.0-flash'), null)
  })

  it('★ 한 주체의 입력만 계속 503 이면 몇 번이든 모델을 빼지 않는다', () => {
    for (let i = 0; i < 10; i++) assert.equal(noteModelServerFailure('m', 503, 'actor:one', 0), false)
    assert.equal(modelRestReason('m', 1), null, '한 사람의 입력이 모두의 모델을 뺐다')
  })

  it('★ 사람 id 가 없으면 창구 이름이 주체다 — 같은 창구의 실패만으로는 안 빠진다', async () => {
    const r503 = [{ status: 503 }, { status: 503 }, { status: 503 }, { status: 200, body: okBody('{"a":1}') }]
    for (let i = 0; i < 3; i++) {
      stubFetch(r503)
      await callGeminiJson({ prompt: 'p', apiKey: 'k', model: 'gemini-2.0-flash', feature: 'expense/receipt' })
    }
    assert.equal(modelRestReason('gemini-2.0-flash'), null)
  })
})

describe('폴백 공급자까지 실패하면 그 공급자와 모델을 적는다', () => {
  afterEach(() => { resetQuotaCooling() })

  it('★ Gemini 전부 한도, Groq 도 실패 → 원장에 groq 와 마지막 Groq 모델', async () => {
    resetQuotaCooling()
    const rows: CallLogRow[] = []
    setChainLedgerForTest({ async recordCall(r) { rows.push(r) }, async recordTransfer() {} })
    globalThis.fetch = (async (url: string) => {
      calls.push({ url: String(url), init: {} as RequestInit })
      return String(url).includes('groq')
        ? { ok: false, status: 500, json: async () => ({}) }
        : { ok: false, status: 429, json: async () => ({}) }
    }) as unknown as typeof fetch

    await assert.rejects(callGeminiJson({ prompt: 'p', apiKey: 'k', fallbackApiKey: 'g' }), GeminiCallError)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].provider_id, 'groq')
    assert.equal(rows[0].model_name, FALLBACK_MODELS[FALLBACK_MODELS.length - 1])
  })
})

/*
  (모델, 키) 단위 모델 없음 (실측 2026-12-24): 같은 모델이 어떤 키로는 404, 다른 키로는 200 이었다.
  404 는 그 키(프로젝트)의 사정이므로 같은 모델을 그 모델이 있는 다음 키로 한 번 더 부른다.
  키가 하나면 예전과 똑같다 (위 「404 모델 없음은 기억하고」 시험이 그대로 지킨다)
*/
describe('모델 없음은 (모델, 키) 단위', () => {
  const NEW_USERS = { status: 404, body: { error: { message: 'This model models/m-x is no longer available to new users.' } } }

  it('★ 첫 키가 404 면 같은 모델을 다음 키로 부르고, 고른 모델로 답한다', async () => {
    stubFetch([NEW_USERS, { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('기본', 'k1'), keyEntry('유료', 'k2')] }
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k1', model: 'm-x', keys })
    assert.equal(r.model, 'm-x')
    assert.equal(r.fallbackNotice, null)
    assert.deepEqual(usedKeys(), ['k1', 'k2'])
    assert.ok(calls.every((c) => c.url.includes('/m-x:')), '예비 모델로 가지 않았다')
    assert.equal(modelRestReason('m-x'), null, '되는 키가 있으면 모델을 통째로 빼지 않는다')
    assert.equal(isModelDeadForKey('m-x', '기본'), true)
    assert.equal(isModelDeadForKey('m-x', '유료'), false)
  })

  it('★ 다음 호출은 404 를 기억한 키를 그 모델에만 건너뛴다 (헛호출 없음)', async () => {
    markModelDeadForKey('m-x', '기본')
    stubFetch([{ status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('기본', 'k1'), keyEntry('유료', 'k2')] }
    await callGeminiJson({ prompt: 'p', apiKey: 'k1', model: 'm-x', keys })
    assert.deepEqual(usedKeys(), ['k2'])
  })

  it('★ 모든 키에서 없으면 모델을 통째로 빼고, 다음 모델은 처음 키로 돌아간다', async () => {
    stubFetch([NEW_USERS, NEW_USERS, { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('기본', 'k1'), keyEntry('유료', 'k2')] }
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k1', model: 'm-x', keys })
    assert.deepEqual(usedKeys(), ['k1', 'k2', 'k1'], '무료 키를 먼저 쓰는 순서를 다음 모델에서 지킨다')
    assert.equal(r.model, resolveGeminiModelChain('m-x')[1])
    assert.notEqual(modelRestReason('m-x'), null)
  })

  it('한도(429)로 키를 바꾸는 동작은 그대로다', async () => {
    stubFetch([QUOTA_429, { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('기본', 'k1'), keyEntry('유료', 'k2')] }
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k1', model: 'm-x', keys })
    assert.equal(r.model, 'm-x')
    assert.deepEqual(usedKeys(), ['k1', 'k2'])
    assert.equal(isModelDeadForKey('m-x', '기본'), false, '한도는 모델 없음이 아니다')
    resetQuotaCooling()
  })

  it('요청 쪽 400 (모델 이름 없는 문구)은 키를 바꾸지 않고 다음 모델로 간다', async () => {
    stubFetch([{ status: 400, body: { error: { message: 'Request contains an invalid argument.' } } }, { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('기본', 'k1'), keyEntry('유료', 'k2')] }
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k1', model: 'm-x', keys })
    assert.deepEqual(usedKeys(), ['k1', 'k1'])
    assert.equal(r.model, resolveGeminiModelChain('m-x')[1])
  })
})

describe('모델 없음 키 순환의 한계 (보안 리뷰 M2, M3)', () => {
  const NEW_USERS = { status: 404, body: { error: { message: 'This model models/m-x is no longer available to new users.' } } }

  it('★ 한 모델당 키 수 안에서 한 바퀴만 돈다 (키 셋이면 404 세 번 뒤 다음 모델)', async () => {
    stubFetch([NEW_USERS, NEW_USERS, NEW_USERS, { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('a', 'k1'), keyEntry('b', 'k2'), keyEntry('c', 'k3')] }
    const r = await callGeminiJson({ prompt: 'p', apiKey: 'k1', model: 'm-x', keys })
    assert.deepEqual(usedKeys(), ['k1', 'k2', 'k3', 'k1'])
    assert.equal(r.model, resolveGeminiModelChain('m-x')[1])
  })

  it('★ 이름 형식이 틀린 모델이나 이름이 틀렸다는 응답은 키를 돌지 않는다', async () => {
    assert.equal(shouldRotateOnGone('bad name!', false, 0, 3), false)
    assert.equal(shouldRotateOnGone('m-x', true, 0, 3), false)
    assert.equal(shouldRotateOnGone('m-x', false, 2, 3), false, '키 수 - 1 번까지만')
    assert.equal(shouldRotateOnGone('m-x', false, 1, 3), true)
    assert.equal(isInvalidModelNameMessage('Invalid model name: m-x'), true)
    assert.equal(isInvalidModelNameMessage('This model is no longer available to new users.'), false)
    stubFetch([{ status: 404, body: { error: { message: 'Invalid model name format.' } } }, { status: 200, body: okBody('{"a":1}') }])
    const keys: GeminiKeyPool = { entries: [keyEntry('a', 'k1'), keyEntry('b', 'k2')] }
    await callGeminiJson({ prompt: 'p', apiKey: 'k1', model: 'm-x', keys })
    assert.deepEqual(usedKeys(), ['k1', 'k1'], '이름이 틀렸으면 다음 모델로 간다')
  })

  it('★ 기억에는 상한이 있다', () => {
    for (let i = 0; i < MODEL_REST_MAX + 50; i++) {
      markModelDead(`m${i}`, '시험')
      markModelDeadForKey(`m${i}`, 'k')
    }
    const s = modelRestSizes()
    assert.equal(s.model, MODEL_REST_MAX)
    assert.equal(s.modelKey, MODEL_REST_MAX)
  })
})
