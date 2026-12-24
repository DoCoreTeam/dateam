import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  classifyOcrModelResponse, probeOcrModel, keyIdOf, rememberBounded, parseCheckRecord, isFreshCheckRecord,
  decideOcrModelHealth, OCR_MODEL_CHECK_TTL_MS, type OcrModelSend, checkModelAcrossKeys, poolIdOf, takeFreshCheckSlot, OCR_FRESH_CHECKS_PER_MINUTE,
} from './ocr-model-check.ts'
import { isModelDeadForKey, markModelDeadForKey, resetModelDeath } from '../ai/gemini-call.ts'
import type { OcrModelCheck } from './ocr-model.ts'

const gone404 = JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: 'This model models/gemini-2.5-flash is no longer available to new users.' } })

test('404 는 못 부름, 429 5xx 는 바쁨, 2xx 는 됨, 401 은 키 거부', () => {
  assert.equal(classifyOcrModelResponse(404, gone404, 'gemini-2.5-flash'), 'gone')
  for (const s of [429, 500, 503]) assert.equal(classifyOcrModelResponse(s, '', 'gemini-x'), 'busy', String(s))
  assert.equal(classifyOcrModelResponse(200, '{}', 'gemini-x'), 'ok')
  assert.equal(classifyOcrModelResponse(401, '', 'gemini-x'), 'keyRejected')
})

test('400 403 은 모델 없음 표시가 있을 때만 못 부름이다', () => {
  const notFound = JSON.stringify({ error: { code: 400, status: 'NOT_FOUND', message: 'x' } })
  assert.equal(classifyOcrModelResponse(400, notFound, 'gemini-x'), 'gone')
  const named = JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'models/gemini-x is not found for API version v1beta' } })
  assert.equal(classifyOcrModelResponse(400, named, 'gemini-x'), 'gone')
  // 다른 모델 이름이 든 문구는 이 모델 탓이 아니다
  assert.equal(classifyOcrModelResponse(400, named, 'gemini-x-lite'), 'unchecked')
  const other = JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Request contains an invalid argument.' } })
  assert.equal(classifyOcrModelResponse(400, other, 'gemini-x'), 'unchecked')
})

test('키 거부는 모델 탓으로 안내하지 않는다 (API_KEY_INVALID, PERMISSION_DENIED)', () => {
  const badKey = JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } })
  assert.equal(classifyOcrModelResponse(400, badKey, 'gemini-x'), 'keyRejected')
  const denied = JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Permission denied' } })
  assert.equal(classifyOcrModelResponse(403, denied, 'gemini-x'), 'keyRejected')
  assert.equal(classifyOcrModelResponse(403, 'not json', 'gemini-x'), 'unchecked')
})

function fakeSend(status: number, body: string, seen: Array<{ model: string; body: unknown }> = []): OcrModelSend {
  return async (model, b) => {
    seen.push({ model, body: b })
    return new Response(body, { status })
  }
}

test('확인 호출은 JSON 모드로 한 번 부르고 응답 본문을 결과에 싣지 않는다', async () => {
  const seen: Array<{ model: string; body: unknown }> = []
  const r = await probeOcrModel(fakeSend(404, gone404, seen), 'models/gemini-2.5-flash')
  assert.deepEqual(r, { state: 'gone', status: 404 })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].model, 'gemini-2.5-flash')
  assert.match(JSON.stringify(seen[0].body), /application\/json/)
  assert.ok(!JSON.stringify(r).includes('new users'), '결과에 응답 본문이 없다')
})

test('확인 호출: 200 은 됨, 429 503 은 바쁨', async () => {
  assert.equal((await probeOcrModel(fakeSend(200, '{}'), 'gemini-3.1-flash-lite')).state, 'ok')
  assert.equal((await probeOcrModel(fakeSend(429, ''), 'gemini-3-flash-preview')).state, 'busy')
  assert.equal((await probeOcrModel(fakeSend(503, ''), 'gemini-3.6-flash')).state, 'busy')
})

test('확인 호출: 시간 초과와 네트워크 오류는 바쁨, 응답 없음', async () => {
  const hang: OcrModelSend = (_m, _b, signal) => new Promise((_res, rej) => {
    signal.addEventListener('abort', () => rej(new Error('aborted')))
  })
  assert.deepEqual(await probeOcrModel(hang, 'gemini-x', { timeoutMs: 20 }), { state: 'busy', status: null })
  const boom: OcrModelSend = async () => { throw new Error('net') }
  assert.deepEqual(await probeOcrModel(boom, 'gemini-x'), { state: 'busy', status: null })
})

test('확인 호출: 이름이 틀리면 부르지 않는다', async () => {
  const seen: Array<{ model: string; body: unknown }> = []
  assert.equal((await probeOcrModel(fakeSend(200, '{}', seen), 'bad name')).state, 'unchecked')
  assert.equal(seen.length, 0)
})

test('키 식별자는 키도 그 조각도 아닌 해시 앞 8 글자', () => {
  const id = keyIdOf('AIzaSyEXAMPLEKEY123456')
  assert.match(id, /^[0-9a-f]{8}$/)
  assert.ok(!'AIzaSyEXAMPLEKEY123456'.includes(id))
  assert.notEqual(keyIdOf('a'), keyIdOf('b'))
})

test('기억에는 상한이 있고 가장 오래된 것부터 버린다', () => {
  const m = new Map<string, number>()
  for (let i = 0; i < 5; i++) rememberBounded(m, String(i), i, 3)
  assert.deepEqual([...m.keys()], ['2', '3', '4'])
  rememberBounded(m, '2', 9, 3)
  assert.deepEqual([...m.keys()], ['3', '4', '2'], '다시 넣으면 최신이 된다')
})

test('나눠 쓰는 기록: 같은 모델, 같은 키, 5분 안에만 그대로 쓴다', () => {
  const rec = parseCheckRecord(JSON.stringify({ model: 'm', keyId: 'k', at: 1000, health: { state: 'ok', model: 'm' } }))
  assert.ok(rec)
  assert.equal(isFreshCheckRecord(rec, 'm', 'k', 1000 + OCR_MODEL_CHECK_TTL_MS - 1), true)
  assert.equal(isFreshCheckRecord(rec, 'm', 'k', 1000 + OCR_MODEL_CHECK_TTL_MS), false)
  assert.equal(isFreshCheckRecord(rec, 'other', 'k', 1001), false)
  assert.equal(isFreshCheckRecord(rec, 'm', 'other-key', 1001), false, '키가 바뀌면 다시 확인한다')
  assert.equal(parseCheckRecord('not json'), null)
  assert.equal(parseCheckRecord({ model: 'm', keyId: 'k', at: 1, health: { state: 'weird', model: 'm' } }), null)
})

test('판독 모델 상태: 못 부르면 lite 를 차례로 확인해 되는 것에서 멈춘다', async () => {
  const asked: string[] = []
  const answers: Record<string, OcrModelCheck> = {
    'gemini-2.5-flash': { state: 'gone', status: 404 },
    'gemini-3.1-flash-lite': { state: 'busy', status: 503 },
    'gemini-3.5-flash-lite': { state: 'ok', status: 200 },
  }
  const h = await decideOcrModelHealth('gemini-2.5-flash', async (m) => { asked.push(m); return answers[m] ?? { state: 'ok', status: 200 } })
  assert.deepEqual(h, { state: 'down', model: 'gemini-2.5-flash', servingModel: 'gemini-3.5-flash-lite', status: 404 })
  assert.deepEqual(asked, ['gemini-2.5-flash', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'])
})

test('판독 모델 상태: 됨, 키 거부, 바쁨(예산 거절 포함)은 예비를 안 두드린다', async () => {
  for (const [state, want] of [['ok', 'ok'], ['keyRejected', 'keyRejected'], ['busy', 'unchecked'], ['unchecked', 'unchecked']] as const) {
    let n = 0
    const h = await decideOcrModelHealth('gemini-x', async () => { n++; return { state, status: null } })
    assert.equal(h.state, want, state)
    assert.equal(n, 1, state)
  }
})

test('판독 호출과 확인 호출은 같은 키 선택 함수 하나를 쓴다', () => {
  const src = readFileSync(new URL('./ocr.ts', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  assert.equal(src.match(/resolveProviderKey\(/g)?.length, 1, 'resolveProviderKey 는 ocrKeyChoice 안 한 자리에서만 부른다')
  const run = src.slice(src.indexOf('async function runOcr'), src.indexOf('function cacheWriter'))
  assert.match(run, /await ocrKeyChoice\(\)/)
  const health = readFileSync(new URL('./ocr-model-health.ts', import.meta.url), 'utf8')
  assert.ok(!/resolveProviderKey/.test(health), '확인 자리는 키를 따로 고르지 않는다')
  const keys = health.slice(health.indexOf('async function checkKeys'))
  assert.match(keys, /await ocrKeyChoice\(\)/)
  const check = health.slice(health.indexOf('export async function checkOcrModelWithStoredKey'))
  assert.match(check, /await checkKeys\(\)/)
  assert.ok(!/fetch\(/.test(src + health), '확인 호출도 직접 fetch 하지 않는다')
})

test('확인 호출은 공통 관문(예산 예약, 원장)을 지나고 예산 거절은 바쁨이다', () => {
  const src = readFileSync(new URL('./ocr-model-health.ts', import.meta.url), 'utf8')
  const fn = src.slice(src.indexOf('async function guardedProbe'), src.indexOf('export async function checkOcrModelWithStoredKey'))
  assert.match(fn, /beginGuardedCall\(/)
  assert.match(fn, /BudgetDeniedError\) return \{ state: 'busy'/)
  assert.ok(fn.indexOf('beginGuardedCall(') < fn.indexOf('probeOcrModel('), '관문을 먼저 지난 뒤에 부른다')
  assert.match(fn, /gate\.done\(/)
})


/* ── 판독과 같은 키 순서, 같은 규칙 (실측 2026-12-24: 페이지 확인 404, 저장 확인 200 으로 갈렸다) ── */

const KEYS = [{ id: '기본' }, { id: 'pickup' }, { id: '유료' }]

test('★ 첫 키가 404 여도 다음 키가 되면 된다 (판독 호출과 같은 규칙)', async () => {
  resetModelDeath()
  const asked: string[] = []
  const r = await checkModelAcrossKeys(KEYS, 'm-x', async (k) => {
    asked.push(k.id)
    return k.id === '유료' ? { state: 'ok', status: 200 } : { state: 'gone', status: 404 }
  })
  assert.equal(r.state, 'ok')
  assert.deepEqual(asked, ['기본', 'pickup', '유료'])
  assert.equal(isModelDeadForKey('m-x', '기본'), true, '판독이 그 키를 건너뛰게 호출기와 같은 기억에 남긴다')
  resetModelDeath()
})

test('★ 되는 키를 찾으면 멈춘다, 기억된 404 키는 다시 안 부른다', async () => {
  resetModelDeath()
  markModelDeadForKey('m-x', '기본')
  const asked: string[] = []
  const r = await checkModelAcrossKeys(KEYS, 'm-x', async (k) => { asked.push(k.id); return { state: 'ok', status: 200 } })
  assert.equal(r.state, 'ok')
  assert.deepEqual(asked, ['pickup'])
  resetModelDeath()
})

test('★ 모든 키에서 404 일 때만 못 부름이다, 하나라도 바쁘면 바쁨이다', async () => {
  resetModelDeath()
  const allGone = await checkModelAcrossKeys(KEYS, 'm-y', async () => ({ state: 'gone', status: 404 }))
  assert.equal(allGone.state, 'gone')
  resetModelDeath()
  const oneBusy = await checkModelAcrossKeys(KEYS, 'm-z', async (k) => (k.id === 'pickup' ? { state: 'busy', status: 429 } : { state: 'gone', status: 404 }))
  assert.equal(oneBusy.state, 'busy')
  resetModelDeath()
  const rejectedAndGone = await checkModelAcrossKeys(KEYS, 'm-w', async (k) => (k.id === '기본' ? { state: 'keyRejected', status: 401 } : { state: 'gone', status: 404 }))
  assert.equal(rejectedAndGone.state, 'gone')
  resetModelDeath()
  assert.equal((await checkModelAcrossKeys([], 'm', async () => ({ state: 'ok', status: 200 }))).state, 'unchecked')
})

test('키 묶음 식별자는 키 순서(쉬는 키)에 따라 안 바뀐다', () => {
  assert.equal(poolIdOf(['a', 'b', 'c']), poolIdOf(['c', 'a', 'b']))
  assert.notEqual(poolIdOf(['a', 'b']), poolIdOf(['a', 'b', 'c']))
})

test('★ 페이지 확인, 저장 확인, 판독이 같은 키 순서를 쓴다 (소스)', () => {
  const health = readFileSync(new URL('./ocr-model-health.ts', import.meta.url), 'utf8')
  assert.match(health, /geminiCallKeyOrder\(choice\.apiKey\)/)
  assert.match(health, /checkModelAcrossKeys\(/)
  const actions = readFileSync(new URL('../../app/admin/settings/actions.ts', import.meta.url), 'utf8')
  const save = actions.slice(actions.indexOf('export async function saveExpenseOcrModel'))
  assert.match(save.slice(0, save.indexOf('\n}\n')), /readOcrModelHealth\(next, \{ actorId, fresh: true \}\)/, '저장 확인이 공유 기록에 안 적힌다')
})

test('★ 저장 때 새로 확인은 관리자별 분당 상한까지만, 1분이 지나면 다시 된다', () => {
  const log = new Map<string, number[]>()
  for (let i = 0; i < OCR_FRESH_CHECKS_PER_MINUTE; i++) assert.equal(takeFreshCheckSlot(log, 'admin-a', 1_000 + i), true)
  assert.equal(takeFreshCheckSlot(log, 'admin-a', 2_000), false)
  assert.equal(takeFreshCheckSlot(log, 'admin-b', 2_000), true, '다른 관리자는 따로 센다')
  assert.equal(takeFreshCheckSlot(log, 'admin-a', 62_000), true)
})

test('★ 상한을 넘긴 저장 확인은 호출하지 않고 공유 기록을 쓴다 (소스)', () => {
  const health = readFileSync(new URL('./ocr-model-health.ts', import.meta.url), 'utf8')
  const fn = health.slice(health.indexOf('export async function checkOcrModelWithStoredKey'))
  assert.match(fn, /takeFreshCheckSlot\(/)
  assert.ok(fn.indexOf('checkFromSharedRecord(') < fn.indexOf('checkModelAcrossKeys('), '상한을 넘기면 호출 전에 돌아간다')
  const probe = health.slice(health.indexOf('async function guardedProbe'))
  assert.match(probe.slice(0, probe.indexOf('\n}\n')), /finally \{[\s\S]*gate\.done\(/)
})
