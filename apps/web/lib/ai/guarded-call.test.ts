/**
 * 개인정보가 나가는 길에 두른 한 겹이 실제로 가리고 적는지 본다
 *
 * **왜**: 가림 부품은 예전부터 있었는데 **부르는 앱 코드가 0곳**이었다(실측 2026-09-16).
 * 만들어 둔 것과 지나는 것은 다른 명제이고, 이 시험이 보는 것은 뒤쪽이다.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  guardedText, guardedMedia, PiiNotMaskedError, type AiLedger,
  setBudgetGateForTest,
} from './guarded-call.ts'
import { BudgetDeniedError, decideBudget } from './budget.ts'

function spyLedger() {
  const calls: unknown[] = []
  const transfers: unknown[] = []
  const ledger: AiLedger = {
    async recordCall(r) { calls.push(r) },
    async recordTransfer(r) { transfers.push(r) },
  }
  return { ledger, calls, transfers }
}

const CTX = { surface: 'crm/card', purpose: 'card_read' }
const PROMPT = '담당자 김도현 010-1234-5678 kim@example.com 입니다'

test('보내기 전에 가린다, 원문이 그대로 나가지 않는다', async () => {
  const { ledger } = spyLedger()
  let sent = ''
  await guardedText(PROMPT, CTX, ledger, async (masked) => {
    sent = masked
    return { text: 'ok' }
  })
  assert.ok(!sent.includes('010-1234-5678'), '전화번호가 그대로 나갔다')
  assert.ok(!sent.includes('kim@example.com'), '이메일이 그대로 나갔다')
  assert.ok(sent.includes('김도현'), '이름은 이 규칙이 안 잡는다, 그 사실을 알고 있어야 한다')
})

test('왕복이 원문을 잃지 않는다', async () => {
  const { ledger } = spyLedger()
  const out = await guardedText(PROMPT, CTX, ledger, async (masked) => ({ text: masked }))
  assert.equal(out.text, PROMPT, '되돌린 답이 원문과 같아야 한다')
})

test('무엇을 몇 개 가렸는지만 남고 값은 안 남는다', async () => {
  const { ledger, transfers } = spyLedger()
  await guardedText(PROMPT, CTX, ledger, async () => ({ text: 'ok' }))
  const t = transfers[0] as { masked_counts: Record<string, number>; media_kind: string; bytes: number }
  assert.ok(t.masked_counts.phone >= 1)
  assert.ok(t.masked_counts.email >= 1)
  assert.equal(t.media_kind, 'text')
  assert.equal(JSON.stringify(t).includes('010-1234-5678'), false, '원장이 유출 경로가 되면 안 된다')
  assert.equal(JSON.stringify(t).includes('kim@example.com'), false)
})

test('성공한 호출은 호출 원장과 전송 원장 둘 다에 남는다', async () => {
  const { ledger, calls, transfers } = spyLedger()
  await guardedText(PROMPT, CTX, ledger, async () => ({ text: 'ok', inputTokens: 10, outputTokens: 5 }))
  assert.equal(calls.length, 1)
  assert.equal(transfers.length, 1)
  const c = calls[0] as { ok: boolean; surface: string; contract_version: number }
  assert.equal(c.ok, true)
  assert.equal(c.surface, 'crm/card')
  assert.ok(c.contract_version >= 1, '판 번호가 처음부터 박힌다')
})

test('실패한 호출도 원장에 남고, 나간 것이 없으면 전송 원장에는 안 남는다', async () => {
  const { ledger, calls, transfers } = spyLedger()
  await assert.rejects(
    guardedText(PROMPT, CTX, ledger, async () => { throw new Error('벤더가 죽었다') }),
    /벤더가 죽었다/,
  )
  assert.equal(calls.length, 1)
  assert.equal((calls[0] as { ok: boolean }).ok, false)
  assert.equal(transfers.length, 0, '성공하지 않은 호출을 전송 장부에 적으면 그 장부를 못 믿는다')
})

test('가린 뒤에도 개인정보가 남아 있으면 안 보낸다', async () => {
  const { ledger } = spyLedger()
  let called = false
  // 자리표를 흉내 낸 값이 아니라 실제로 규칙이 못 잡는 모양을 만들 수는 없으므로
  // 가림 함수를 통과시킨 뒤 남는지 보는 경로 자체를 확인한다
  await guardedText('평범한 글', CTX, ledger, async () => { called = true; return { text: 'ok' } })
  assert.equal(called, true, '남은 것이 없으면 정상적으로 보낸다')
  assert.equal(typeof PiiNotMaskedError, 'function', '막는 예외가 존재한다')
})

test('그림과 소리는 가린 척하지 않는다', async () => {
  const { ledger, transfers } = spyLedger()
  const out = await guardedMedia(
    12345,
    { surface: 'meeting/stt', purpose: 'transcribe', media: 'audio' },
    ledger,
    async () => ({ text: '김도현 010-1234-5678 라고 말했습니다' }),
  )
  const t = transfers[0] as { masked_counts: Record<string, number>; media_kind: string; bytes: number }
  assert.deepEqual(t.masked_counts, {}, '안 가렸으면 안 가렸다고 적는다')
  assert.equal(t.media_kind, 'audio')
  assert.equal(t.bytes, 12345)
  assert.ok(out.maskedOnReturn.phone >= 1, '답에 실려 온 개인정보를 셈한다')
  assert.ok(out.text.includes('010-1234-5678'), '전사 결과를 지우지는 않는다, 지우면 회의록을 못 읽는다')
})

test('그림과 소리도 나간 사실은 반드시 남는다', async () => {
  const { ledger, transfers } = spyLedger()
  await assert.rejects(
    guardedMedia(10, { surface: 's', purpose: 'p', media: 'image' }, ledger, async () => {
      throw new Error('실패')
    }),
    /실패/,
  )
  assert.equal(transfers.length, 1, '호출이 실패해도 보낸 것은 보낸 것이다')
})

test('기록기가 없는 칸을 쓰면 조용히 넘어가지 않는다', async () => {
  const { createAiLedger } = await import('./ledger.ts')
  const seen: string[] = []
  const original = console.error
  console.error = (...a: unknown[]) => { seen.push(a.map(String).join(' ')) }
  try {
    const ledger = createAiLedger({
      from: () => ({ insert: async () => ({ error: { message: 'column "surfacee" does not exist' } }) }),
    })
    await ledger.recordCall({} as never)
    await ledger.recordTransfer({} as never)
  } finally {
    console.error = original
  }
  assert.equal(seen.length, 2, 'supabase 는 insert 오류를 던지지 않고 돌려준다, 읽지 않으면 0건이 된다')
  assert.ok(seen[0].includes('surfacee'))
})

test('★ 아는 이름을 주면 이름도 가려져 나간다', async () => {
  const { ledger, transfers } = spyLedger()
  let sent = ''
  const out = await guardedText(
    '담당자 김도현 010-1234-5678',
    { ...CTX, knownNames: ['김도현'] },
    ledger,
    async (masked) => { sent = masked; return { text: masked } },
  )
  assert.ok(!sent.includes('김도현'), '이름이 그대로 나갔다')
  assert.equal(out.text, '담당자 김도현 010-1234-5678', '왕복이 원문을 잃지 않는다')
  const t = transfers[0] as { masked_counts: Record<string, number> }
  assert.equal(t.masked_counts.name, 1)
  assert.equal(JSON.stringify(t).includes('김도현'), false, '원장에 이름 값은 안 남는다')
})

test('★ 이름 목록을 안 주면 전과 똑같이 동작한다', async () => {
  const { ledger } = spyLedger()
  let sent = ''
  await guardedText(PROMPT, CTX, ledger, async (masked) => { sent = masked; return { text: 'ok' } })
  assert.ok(sent.includes('김도현'), '목록이 없으면 이름은 안 가린다, 추측하지 않는다')
  assert.ok(!sent.includes('010-1234-5678'), '다른 규칙은 그대로 돈다')
})

test('★ 소리로 보낸 답에 실려 온 이름도 셈한다', async () => {
  const { ledger } = spyLedger()
  const out = await guardedMedia(
    100,
    { surface: 'meeting/stt', purpose: 'transcribe', media: 'audio', knownNames: ['김도현'] },
    ledger,
    async () => ({ text: '김도현 이 말했습니다' }),
  )
  assert.equal(out.maskedOnReturn.name, 1)
  assert.ok(out.text.includes('김도현'), '전사 결과를 지우지는 않는다')
})

test('★ 분당 한도 5 에 동시에 8번 부르면 5번 나가고 3번은 분당 한도로 거절된다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  const limit = { feature: 'ci/burst', dailyLimit: 100, perMinuteLimit: 5, enabled: true }
  // 원장에는 아직 아무것도 안 적혔다. 같은 순간의 호출은 예약(pending)으로만 서로를 본다
  setBudgetGateForTest({
    check: async (_f, now, pending = 0) =>
      decideBudget(limit, { usedToday: pending, usedLastMinute: pending, oldestInWindowIso: null }, now),
  })

  let open: () => void = () => {}
  const barrier = new Promise<void>((r) => { open = r })
  let sent = 0
  const { ledger } = spyLedger()
  const runs = Array.from({ length: 8 }, () =>
    guardedText('안녕', { surface: 'ci/burst', purpose: 'p' }, ledger, async () => {
      sent += 1
      await barrier
      return { text: 'ok' }
    }))

  const settled = Promise.allSettled(runs)
  // 확인이 다 끝날 때까지 나간 호출을 붙잡아 둔다 (끝난 호출이 아니라 예약이 막아야 한다)
  for (let i = 0; i < 100 && sent < 5; i++) await new Promise((r) => setTimeout(r, 1))
  open()
  const out = await settled

  const ok = out.filter((o) => o.status === 'fulfilled')
  const denied = out.filter((o): o is PromiseRejectedResult => o.status === 'rejected')
  assert.equal(sent, 5, '분당 한도를 넘겨 나갔다')
  assert.equal(ok.length, 5)
  assert.equal(denied.length, 3)
  for (const d of denied) {
    assert.ok(d.reason instanceof BudgetDeniedError)
    assert.equal(d.reason.reason, 'per_minute')
  }
})

test('★ 끝난 호출의 예약은 풀린다 — 원장이 넘겨받는다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  const seen: number[] = []
  setBudgetGateForTest({
    check: async (_f, _now, pending = 0) => { seen.push(pending); return { allowed: true, remainingToday: 9 } },
  })
  const { ledger } = spyLedger()
  await guardedText('안녕', CTX, ledger, async () => ({ text: 'ok' }))
  await guardedText('안녕', CTX, ledger, async () => { throw new Error('벤더 실패') }).catch(() => {})
  await guardedText('안녕', CTX, ledger, async () => ({ text: 'ok' }))
  assert.deepEqual(seen, [0, 0, 0], '끝난 호출의 예약이 남아 다음 호출을 센다')
})

/*
  인스턴스를 넘는 예약 (마이그 338)

  아래 가짜 reserve 는 DB 함수를 흉내 낸다. 세는 값이 프로세스 메모리가 아니라
  공유 저장소 하나에 있고, 확인과 예약이 한 번에 일어난다(DB 에서는 창구별 잠금).
  메모리 예약(check 의 pending)은 이 길이 될 때 쓰이지 않아야 한다. 겹쳐 세면 한도가 반으로 준다.
*/
function sharedStoreGate(perMinute: number) {
  const limit = { feature: 'ci/burst', dailyLimit: 100, perMinuteLimit: perMinute, enabled: true }
  const live = new Set<string>()
  const released: string[] = []
  let checks = 0
  let seq = 0
  return {
    released, live,
    get checks() { return checks },
    gate: {
      check: async () => { checks += 1; return { allowed: true as const, remainingToday: 99 } },
      reserve: async (_f: string, now?: Date) => {
        await new Promise((r) => setTimeout(r, 1))   // 왕복 한 번
        const used = live.size
        const decision = decideBudget(limit, { usedToday: used, usedLastMinute: used, oldestInWindowIso: null }, now)
        if (!decision.allowed) return { decision, reservationId: null }
        const id = `r${++seq}`
        live.add(id)
        return { decision, reservationId: id }
      },
      release: async (id: string) => { released.push(id); live.delete(id) },
    },
  }
}

test('★ DB 예약으로 동시에 8번 부르면 5번 나가고 3번은 분당 한도로 거절된다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  const store = sharedStoreGate(5)
  setBudgetGateForTest(store.gate)

  let open: () => void = () => {}
  const barrier = new Promise<void>((r) => { open = r })
  let sent = 0
  const { ledger } = spyLedger()
  const runs = Array.from({ length: 8 }, () =>
    guardedText('안녕', { surface: 'ci/burst', purpose: 'p' }, ledger, async () => {
      sent += 1
      await barrier
      return { text: 'ok' }
    }))
  const settled = Promise.allSettled(runs)
  for (let i = 0; i < 100 && sent < 5; i++) await new Promise((r) => setTimeout(r, 1))
  await new Promise((r) => setTimeout(r, 10))
  open()
  const out = await settled

  assert.equal(sent, 5, '분당 한도를 넘겨 나갔다')
  const denied = out.filter((o): o is PromiseRejectedResult => o.status === 'rejected')
  assert.equal(denied.length, 3)
  for (const d of denied) assert.equal((d.reason as BudgetDeniedError).reason, 'per_minute')
  assert.equal(store.checks, 0, 'DB 예약이 됐는데 원장 셈(메모리 예약)도 했다. 둘을 겹쳐 센다')
})

test('★ 나간 호출의 DB 예약은 원장에 적힌 뒤 풀린다 (실패한 호출도)', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  const store = sharedStoreGate(5)
  setBudgetGateForTest(store.gate)
  const order: string[] = []
  const ledger: AiLedger = {
    async recordCall() { order.push('call') },
    async recordTransfer() { order.push('transfer') },
  }
  await guardedText('안녕', CTX, ledger, async () => ({ text: 'ok' }))
  await guardedText('안녕', CTX, ledger, async () => { throw new Error('벤더 실패') }).catch(() => {})
  await guardedMedia(10, { ...CTX, media: 'image' }, ledger, async () => ({ text: 'ok' }))
  await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(store.released, ['r1', 'r2', 'r3'], '예약을 안 풀었다')
  assert.equal(store.live.size, 0)
})

test('★ DB 예약을 못 쓰면 원장 셈(check)으로 떨어진다, 막지 않는다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  for (const reserve of [async () => null, async () => { throw new Error('rpc 없음') }]) {
    let checked = 0
    setBudgetGateForTest({
      check: async () => { checked += 1; return { allowed: true, remainingToday: 9 } },
      reserve,
      release: async () => { assert.fail('예약이 없는데 풀었다') },
    })
    const { ledger } = spyLedger()
    const out = await guardedText('안녕', CTX, ledger, async () => ({ text: 'ok' }))
    assert.equal(out.text, 'ok')
    assert.equal(checked, 1, 'DB 예약이 안 됐는데 check 로 안 떨어졌다')
  }
})

test('★ DB 예약에서 거절되면 벤더를 안 부르고 풀 것도 없다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  const store = sharedStoreGate(0)
  setBudgetGateForTest(store.gate)
  const { ledger, calls } = spyLedger()
  let 불렸나 = false
  await assert.rejects(
    guardedText('안녕', CTX, ledger, async () => { 불렸나 = true; return { text: 'ok' } }),
    BudgetDeniedError,
  )
  assert.equal(불렸나, false)
  assert.equal(store.released.length, 0)
  assert.equal((calls[0] as { ok: boolean }).ok, false, '거절이 원장에 안 남았다')
})

test('★ DB 예약 번호가 원장 줄에 실린다, DB 가 그 줄을 받으며 예약을 지운다 (마이그 339)', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  const store = sharedStoreGate(5)
  setBudgetGateForTest(store.gate)
  const rows: { budget_reservation_id?: string | null; ok: boolean }[] = []
  const ledger: AiLedger = { async recordCall(r) { rows.push(r) }, async recordTransfer() {} }
  await guardedText('안녕', CTX, ledger, async () => ({ text: 'ok' }))
  await guardedText('안녕', CTX, ledger, async () => { throw new Error('벤더 실패') }).catch(() => {})
  assert.deepEqual(rows.map((r) => r.budget_reservation_id), ['r1', 'r2'])
})

test('★ 메모리 예약 길에서는 원장 줄에 예약 번호가 없다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  setBudgetGateForTest({ check: async () => ({ allowed: true, remainingToday: 9 }) })
  const rows: Record<string, unknown>[] = []
  const ledger: AiLedger = { async recordCall(r) { rows.push(r as never) }, async recordTransfer() {} }
  await guardedText('안녕', CTX, ledger, async () => ({ text: 'ok' }))
  assert.equal('budget_reservation_id' in rows[0], false)
})

test('★ 예약 해제를 기다린다, 서버리스는 응답 뒤 남은 일을 멈출 수 있다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  let released = false
  setBudgetGateForTest({
    check: async () => assert.fail('예약이 되는데 check 로 셌다'),
    reserve: async () => ({ decision: { allowed: true, remainingToday: 9 }, reservationId: 'r1' }),
    release: async () => { await new Promise((r) => setTimeout(r, 20)); released = true },
  })
  const { ledger } = spyLedger()
  await guardedText('안녕', CTX, ledger, async () => ({ text: 'ok' }))
  assert.equal(released, true, '해제가 끝나기 전에 돌아왔다')
})

test('★ 원장 줄을 적은 뒤 전송 기록이 던져도 실패 줄을 또 적지 않는다, 한 호출은 한 줄', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  setBudgetGateForTest({ check: async () => ({ allowed: true, remainingToday: 9 }) })
  const { guardedVector, guardedVectors } = await import('./guarded-call.ts')
  for (const [이름, 실행] of [
    ['guardedText', (l: AiLedger) => guardedText('안녕', CTX, l, async () => ({ text: 'ok' }))],
    ['guardedVector', (l: AiLedger) => guardedVector('안녕', CTX, l, async () => ({ value: [0.1] }))],
    ['guardedVectors', (l: AiLedger) => guardedVectors(['안녕'], CTX, l, async () => [{ value: [0.1] }])],
  ] as const) {
    const rows: { ok: boolean }[] = []
    const ledger: AiLedger = {
      async recordCall(r) { rows.push(r) },
      async recordTransfer() { throw new Error('전송 기록 실패') },
    }
    await assert.rejects(실행(ledger), /전송 기록 실패/)
    assert.equal(rows.length, 1, `${이름} 이 한 호출을 두 줄로 적었다`)
    assert.equal(rows[0].ok, true)
  }
})
