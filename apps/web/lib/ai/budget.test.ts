/**
 * 남은 AI 호출을 아는 자리 (P0030 I07)
 *
 * 여기서 잠그는 계약 셋
 *   ① 상한을 **모르면 막지 않는다** — 관측 장치가 장애 원인이 되면 안 된다
 *   ② 막을 때는 **무엇에 걸렸고 언제 풀리는지**를 함께 말한다
 *   ③ 하루와 분당은 **다른 벽**이다 — 무료 등급의 진짜 벽은 분당이다
 *
 * 실측 2026-09-20: 하루 23,318건(예산의 38.9배), 분당 40.2회(한도 5회의 8배)
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  decideBudget, toBudgetLimit, nextDailyResetIso, budgetFeaturePrefix,
  type BudgetLimit, type BudgetUsage, budgetKeysFor, pickLimit } from './budget.ts'

const limit: BudgetLimit = {
  feature: 'ci-discover', dailyLimit: 50, perMinuteLimit: 2, enabled: true,
}
const usage = (u: Partial<BudgetUsage> = {}): BudgetUsage => ({
  usedToday: 0, usedLastMinute: 0, oldestInWindowIso: null, ...u,
})

test('여유가 있으면 통과하고 남은 횟수를 알려준다', () => {
  const d = decideBudget(limit, usage({ usedToday: 10 }))
  assert.equal(d.allowed, true)
  assert.equal(d.allowed === true && d.remainingToday, 40)
})

test('★ 상한을 모르면 막지 않는다 — 셈이 안 된다고 사용자의 일을 멈추지 않는다', () => {
  const d = decideBudget(null, usage({ usedToday: 999_999 }))
  assert.equal(
    d.allowed, true,
    '원장을 못 읽었다고 AI 를 통째로 막으면 관측 장치가 새 단일 장애점이 된다',
  )
})

test('★ 하루 한도에 닿으면 막고, 언제 풀리는지 말한다', () => {
  const now = new Date('2026-09-20T05:00:00.000Z')   // 한국시간 14시
  const d = decideBudget(limit, usage({ usedToday: 50 }), now)

  assert.equal(d.allowed, false)
  assert.equal(d.allowed === false && d.reason, 'daily')
  assert.match(d.allowed === false ? d.message : '', /50\/50/, '지금 몇 번 썼는지 안 말한다')
  // 글자가 아니라 **시점**을 견준다. 이 저장소의 시간 SSOT 는 +09:00 앵커 문자열을 준다
  assert.equal(
    Date.parse(d.allowed === false ? d.retryAtIso : ''),
    Date.parse('2026-09-20T15:00:00.000Z'),
    '한국시간 다음날 0시여야 한다 (UTC 로는 같은 날 15시)',
  )
})

test('★ 분당 한도는 하루와 다른 벽이다 — 하루치가 남아도 걸린다', () => {
  const now = new Date('2026-09-20T05:00:30.000Z')
  const d = decideBudget(limit, usage({
    usedToday: 3,                                        // 하루치는 47회 남았다
    usedLastMinute: 2,
    oldestInWindowIso: '2026-09-20T05:00:10.000Z',
  }), now)

  assert.equal(d.allowed, false)
  assert.equal(d.allowed === false && d.reason, 'per_minute')
  assert.equal(
    d.allowed === false ? d.retryAtIso : '',
    '2026-09-20T05:01:10.000Z',
    '가장 오래된 호출로부터 60초 뒤에 풀린다',
  )
  assert.match(d.allowed === false ? d.message : '', /40초/, '몇 초 기다리면 되는지 말한다')
})

test('창 시각을 모르면 60초 뒤로 둔다 — 지어낸 시각을 주지 않는다', () => {
  const now = new Date('2026-09-20T05:00:00.000Z')
  const d = decideBudget(limit, usage({ usedLastMinute: 5, oldestInWindowIso: null }), now)
  assert.equal(d.allowed === false && d.retryAtIso, '2026-09-20T05:01:00.000Z')
})

test('하루 한도가 분당보다 먼저 판정된다 — 내일까지 막힌 것을 「40초 뒤」라고 하면 안 된다', () => {
  const d = decideBudget(limit, usage({ usedToday: 50, usedLastMinute: 9 }))
  assert.equal(d.allowed === false && d.reason, 'daily')
})

test('꺼진 기능은 막되 이유를 구분한다', () => {
  const d = decideBudget({ ...limit, enabled: false }, usage())
  assert.equal(d.allowed === false && d.reason, 'disabled')
  assert.match(d.allowed === false ? d.message : '', /켜/, '어떻게 푸는지 말해야 한다')
})

test('★ 막는 문구: 긴 줄표가 없고, 전체 기본 줄은 기능 이름을 빼고, 그 밖은 사람이 부르는 이름을 쓴다 (I04f)', () => {
  const EM_DASH = String.fromCharCode(0x2014)
  const now = new Date('2026-09-20T05:00:30.000Z')
  const 받아줌: BudgetLimit = { feature: '*', dailyLimit: 50, perMinuteLimit: 5, enabled: true }
  const 분당 = decideBudget(받아줌, usage({ usedLastMinute: 5, oldestInWindowIso: '2026-09-20T05:00:01.000Z' }), now)
  const 하루 = decideBudget(받아줌, usage({ usedToday: 50 }), now)
  const 꺼짐 = decideBudget({ ...받아줌, enabled: false }, usage(), now)
  const 문구 = [분당, 하루, 꺼짐].map((d) => (d.allowed === false ? d.message : ''))
  for (const m of 문구) {
    assert.ok(m.length > 0)
    assert.ok(!m.includes(EM_DASH), `긴 줄표가 남았다: ${m}`)
    assert.ok(!m.includes('*'), `기능 이름 자리에 '*' 가 나온다: ${m}`)
  }
  assert.equal(문구[0], 'AI 분당 한도 · 방금 5/5회, 31초 뒤에 다시 됩니다.')
  assert.match(문구[1], /^AI 하루 한도 소진 · 오늘 50\/50회, 내일 0시에 다시 됩니다\./)
  assert.match(문구[2], /^AI 사용이 꺼져 있습니다/)

  // 이름표에 있는 기능은 사람이 부르는 이름, 없는 기능은 코드 이름 그대로 (지어내지 않는다)
  assert.equal(budgetFeaturePrefix('ci-collect'), '콘텐츠 수집 ')
  assert.equal(budgetFeaturePrefix('ci-discover'), 'ci-discover ')
  assert.equal(budgetFeaturePrefix('*'), '')
  const 이름있음 = decideBudget({ ...받아줌, feature: 'ci-collect' }, usage({ usedLastMinute: 5 }), now)
  assert.match(이름있음.allowed === false ? 이름있음.message : '', /^AI 분당 한도 · 콘텐츠 수집 방금 5\/5회, 60초 뒤/)
})

test('하루 한도 0 은 「안 쓴다」로 동작한다', () => {
  const d = decideBudget({ ...limit, dailyLimit: 0 }, usage({ usedToday: 0 }))
  assert.equal(d.allowed, false)
  assert.equal(d.allowed === false && d.reason, 'daily')
})

test('한도 되살아나는 시각은 한국시간 자정이다', () => {
  // 한국시간 2026-09-20 08:59 → 다음 자정은 09-21 00:00 KST = 09-20 15:00 UTC
  assert.equal(
    Date.parse(nextDailyResetIso(new Date('2026-09-19T23:59:00.000Z'))),
    Date.parse('2026-09-20T15:00:00.000Z'),
  )
})

test('★ 이상한 상한 줄은 null 이 된다 — 0 이나 음수로 기능을 조용히 막지 않는다', () => {
  assert.equal(toBudgetLimit(null), null)
  assert.equal(toBudgetLimit({ feature: '', daily_limit: 5, per_minute_limit: 1 }), null)
  assert.equal(toBudgetLimit({ feature: 'x', daily_limit: -1, per_minute_limit: 1 }), null)
  assert.equal(toBudgetLimit({ feature: 'x', daily_limit: 5, per_minute_limit: 0 }), null)
  assert.equal(toBudgetLimit({ feature: 'x', daily_limit: 1.5, per_minute_limit: 1 }), null)
})

test('제대로 된 줄은 그대로 읽힌다', () => {
  const l = toBudgetLimit({ feature: ' ci-discover ', daily_limit: 50, per_minute_limit: 2, enabled: true })
  assert.deepEqual(l, { feature: 'ci-discover', dailyLimit: 50, perMinuteLimit: 2, enabled: true })
})

/*
  상한 이름이 창구 이름과 어긋날 때 (P0030 I19)

  상한 표에는 `crm` 한 줄이 있는데 원장에 남는 창구 이름은 `crm/quick_create` 였다.
  정확히 같은 이름만 찾던 탓에 그 상한이 **한 번도 안 걸렸다** — 켜 놨다고 생각한 동안
  그 창구는 무제한이었다. 실측 2026-09-20: 창구 마흔하나 중 서른둘이 같은 상태였다.
*/
test('★ 앞자리를 타고 올라가 상한을 찾는다', () => {
  assert.deepEqual(budgetKeysFor('crm/quick_create'), ['crm/quick_create', 'crm', '*'])
  assert.deepEqual(budgetKeysFor('daily/memo/label'), ['daily/memo/label', 'daily/memo', 'daily', '*'])
})

test('★ 빗금으로만 올라간다 — 붙임표까지 자르면 뜻이 어긋난다', () => {
  // ci-verify 가 ci 를 물려받으면 다른 기능의 상한을 쓰게 된다
  assert.deepEqual(budgetKeysFor('ci-discover-cluster'), ['ci-discover-cluster', '*'])
  assert.deepEqual(budgetKeysFor('ai-chat'), ['ai-chat', '*'])
})

test('★ 어떤 창구도 받아 주는 줄에는 닿는다 — 무제한이 안 생긴다', () => {
  for (const s of ['', '   ', 'rfp', 'a/b/c/d', 'weird_name']) {
    assert.ok(budgetKeysFor(s).includes('*'), `${JSON.stringify(s)} 가 받아 주는 줄에 안 닿는다`)
  }
})

test('★ 맞는 줄이 여럿이면 가장 좁은 것이 이긴다', () => {
  const 넓음 = toBudgetLimit({ feature: 'crm', daily_limit: 200, per_minute_limit: 3, enabled: true })
  const 좁음 = toBudgetLimit({ feature: 'crm/quick_create', daily_limit: 10, per_minute_limit: 1, enabled: true })
  const 받아줌 = toBudgetLimit({ feature: '*', daily_limit: 50, per_minute_limit: 2, enabled: true })

  assert.equal(pickLimit('crm/quick_create', [받아줌, 넓음, 좁음])?.dailyLimit, 10, '좁은 줄이 안 이겼다')
  assert.equal(pickLimit('crm/quick_create', [받아줌, 넓음])?.dailyLimit, 200, '앞자리를 안 물려받았다')
  assert.equal(pickLimit('crm/card-read', [받아줌, 넓음])?.feature, 'crm')
  assert.equal(pickLimit('처음보는창구', [받아줌, 넓음])?.feature, '*', '받아 주는 줄이 안 걸렸다')
})

test('★ 받아 주는 줄조차 없으면 그때만 「모른다」다', () => {
  const 넓음 = toBudgetLimit({ feature: 'crm', daily_limit: 200, per_minute_limit: 3, enabled: true })
  assert.equal(pickLimit('rfp', [넓음]), null)
  // 모르면 막지 않는다 — 그 규칙은 그대로다
  assert.equal(decideBudget(null, { usedToday: 9999, usedLastMinute: 9999, oldestInWindowIso: null }).allowed, true)
})

test('★ 예약 왕복이 느리면 기다리지 않고 null, 늦게 온 값은 놓을 수 있게 건넨다', async () => {
  const { withinTimeout } = await import('./budget.ts')
  let late: unknown = 'none'
  const slow = new Promise<{ id: string }>((r) => setTimeout(() => r({ id: 'r9' }), 30))
  const out = await withinTimeout(slow, 5, (v) => { late = v })
  assert.equal(out, null, '느린 예약을 기다렸다')
  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(late, { id: 'r9' }, '늦게 잡힌 예약을 못 놓는다')

  let called = false
  assert.deepEqual(await withinTimeout(Promise.resolve(1), 50, () => { called = true }), 1)
  assert.equal(called, false)
  await assert.rejects(withinTimeout(Promise.reject(new Error('x')), 50, () => {}), /x/)
})

test('★ 예약 잠금을 못 잡으면 한 번 다시 묻고, 그래도 못 잡으면 busy (메모리 셈으로 떨어지지 않는다)', async () => {
  const { askReserveWithRetry, isLockBusy } = await import('./budget.ts')
  const busy = { data: null, error: { code: '55P03', message: 'lock timeout' } }
  const deadlock = { data: null, error: { code: '40P01', message: 'deadlock' } }
  const ok = { data: { allowed: true }, error: null }
  const other = { data: null, error: { code: '42883', message: 'function does not exist' } }
  const seq = (...xs: unknown[]) => { let i = 0; const calls = { n: 0 }; return { calls, rpc: async () => { calls.n += 1; return xs[Math.min(i++, xs.length - 1)] as typeof ok } } }
  const opts = { timeoutMs: 100, retryDelayMs: 1, onLate: () => {} }

  const a = seq(busy, busy)
  assert.equal(await askReserveWithRetry(a.rpc, opts), 'busy')
  assert.equal(a.calls.n, 2, '다시 한 번 묻지 않았다')

  const b = seq(deadlock, ok)
  assert.deepEqual(await askReserveWithRetry(b.rpc, opts), ok, '교착 뒤 다시 물어 잡은 예약을 버렸다')

  // 그 밖의 DB 오류는 몰린 것이 아니다. 답을 그대로 주고 부르는 쪽이 통과로 본다(막지 않음)
  const c = seq(other)
  assert.deepEqual(await askReserveWithRetry(c.rpc, opts), other)
  assert.equal(c.calls.n, 1)
  assert.equal(isLockBusy(other.error), false)
  assert.equal(isLockBusy(null), false)
})

test('★ 몰려서 못 잡은 예약은 분당 한도 거절이고 몇 초 뒤에 풀린다', async () => {
  const { budgetBusyDecision, BUDGET_BUSY_RETRY_SEC } = await import('./budget.ts')
  const now = new Date('2026-12-24T03:00:00.000Z')
  const d = budgetBusyDecision('ci/burst', now)
  assert.equal(d.allowed, false)
  if (d.allowed) return
  assert.equal(d.reason, 'per_minute')
  assert.match(d.message, /^AI 분당 한도 · /, '분당 한도와 같은 문구가 아니다')
  assert.equal(Date.parse(d.retryAtIso) - now.getTime(), BUDGET_BUSY_RETRY_SEC * 1000)
})

test('★ 몰려서 다시 물었는데 시간을 넘기면 busy, 처음부터 느리면 null (막지 않음)', async () => {
  const { askReserveWithRetry } = await import('./budget.ts')
  const busy = { data: null, error: { code: '55P03' } }
  const never = () => new Promise<typeof busy>(() => {})
  const opts = { timeoutMs: 10, retryDelayMs: 1, onLate: () => {} }
  let n = 0
  assert.equal(await askReserveWithRetry(async () => (++n === 1 ? busy : never()), opts), 'busy')
  assert.equal(await askReserveWithRetry(never, opts), null)
})
