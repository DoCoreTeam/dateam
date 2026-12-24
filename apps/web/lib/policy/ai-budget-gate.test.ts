/**
 * 벤더로 나가는 길은 전부 예산을 묻는다 (P0030 I08)
 *
 * ## 무엇을 막는가
 *
 * 상한을 아는 자리가 한 곳도 없었다. 사슬도 재시도도 냉각도 간격도 각자 맞는 판단인데,
 * 아무도 「오늘 몇 번 남았나」를 몰라 멈추라고 말할 자리가 없었다.
 *
 * 실측 2026-09-20
 *   하루 23,318건 — 무료 등급 예산(약 600건)의 38.9배
 *   그중 22,131건은 어차피 한도로 실패했다. 보내 봐야 못 가는 호출이었다
 *
 * ## 왜 갈래를 세지 않고 전수로 보나
 *
 * 「지금 있는 넷이 묻는가」만 보면 다섯째가 생기는 날 아무도 못 잡는다. 그래서
 * guarded-call.ts 가 내보내는 **벤더로 나가는 함수 전부**를 소스에서 찾아 각각 확인한다.
 * 새 갈래를 더하면 그 함수도 자동으로 검사 대상이 된다.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const WEB = process.cwd()
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const guarded = strip(readFileSync(join(WEB, 'lib/ai/guarded-call.ts'), 'utf8'))
const gate = strip(readFileSync(join(WEB, 'lib/ai/budget-gate.ts'), 'utf8'))
const rfp = strip(readFileSync(join(WEB, 'lib/rfp/ai/gateway.ts'), 'utf8'))
const budget = strip(readFileSync(join(WEB, 'lib/ai/budget.ts'), 'utf8'))

/**
 * 벤더로 나가는 갈래로 치지 않는 것.
 *
 * 글자만 만지는 도우미와 시험용 주입구다. 여기 이름을 더하는 것은
 * 「이 함수는 벤더를 안 부른다」는 선언이므로, 더할 때 근거를 함께 적는다.
 */
const NOT_A_LANE = new Set([
  'setBudgetGateForTest',  // 시험이 가짜 창구를 끼운다
  'resolveBudgetGate',     // 묻는 창구를 내어 주는 자리 자체다
  'unmaskStreaming',       // 이미 받은 글자에서 자리표만 되돌린다
  'reserveBudgetSlot',     // 묻고 예약하는 자리 자체다. askBudget 과 RFP 관문이 이것을 부른다
])

function bodyOf(src: string, name: string): string {
  const start = src.indexOf(`function ${name}`)
  assert.notEqual(start, -1, `${name} 을 찾지 못했다`)
  let i = src.indexOf('(', start)
  for (let depth = 0; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) break
  }
  /*
    본문의 여는 중괄호를 찾는다. 반환형이 먼저 오고 그 안에 중괄호가 있을 수 있어서
    (`): Promise<T & { k: v }> {`) 그냥 첫 중괄호를 잡으면 반환형을 본문으로 착각한다 —
    실제로 그 착각 때문에 guardedMedia 가 「예산을 안 묻는다」로 잘못 잡혔다.
    꺾쇠 깊이가 0 인 자리의 중괄호만 본문이다. `=>` 의 `>` 는 꺾쇠가 아니므로 건너뛴다.
  */
  let open = -1
  for (let j = i + 1, angle = 0; j < src.length; j++) {
    if (src[j] === '=' && src[j + 1] === '>') { j++; continue }
    if (src[j] === '<') angle++
    else if (src[j] === '>') angle = Math.max(0, angle - 1)
    else if (src[j] === '{' && angle === 0) { open = j; break }
  }
  assert.notEqual(open, -1, `${name} 본문의 시작을 찾지 못했다`)

  for (let depth = 0, j = open; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}' && --depth === 0) return src.slice(open, j + 1)
  }
  assert.fail(`${name} 본문의 끝을 찾지 못했다`)
}

function lanes(): string[] {
  return [...guarded.matchAll(/^export (?:async )?function (\w+)/gm)]
    .map((m) => m[1])
    .filter((n) => !NOT_A_LANE.has(n))
}

test('★ 벤더로 나가는 갈래가 전부 예산을 묻는다', () => {
  const found = lanes()
  assert.ok(found.length >= 4, `갈래를 ${found.length}개밖에 못 찾았다. 정규식이 빗나갔다`)

  for (const fn of found) {
    assert.match(
      bodyOf(guarded, fn),
      /await\s+askBudget\s*\(/,
      `${fn} 이 예산을 안 묻는다. 창구마다 붙이면 언젠가 한 곳이 빠지고, `
      + '빠진 그 길로 예산 밖 호출이 나간다',
    )
  }
})

test('★ 묻는 자리가 벤더를 부르기 전이다', () => {
  for (const fn of lanes()) {
    const body = bodyOf(guarded, fn)
    const askAt = body.indexOf('askBudget')
    // 실제 벤더 호출은 주입받은 call() 이거나 전송 기록이다. 둘 중 먼저 오는 것보다 앞이어야 한다
    const outbound = [body.indexOf('await call('), body.indexOf('recordTransfer')]
      .filter((i) => i >= 0)
    assert.ok(outbound.length > 0, `${fn} 에서 나가는 자리를 못 찾았다`)
    assert.ok(
      askAt < Math.min(...outbound),
      `${fn} 이 나간 뒤에 묻는다. 그러면 막아도 이미 나간 뒤다`,
    )
  }
})

test('★ 거절은 원장에 남고 전송 기록에는 안 남는다', () => {
  const body = bodyOf(guarded, 'askBudget')
  assert.match(body, /recordCall/, '거절을 원장에 안 적는다. 「왜 아무 일도 안 일어났나」에 답할 수 없다')
  assert.ok(
    !/recordTransfer/.test(body),
    '거절을 전송 기록에 적는다. 나가지 않은 것을 나갔다고 적는 원장은 아무 기록도 없는 것보다 나쁘다',
  )
  assert.match(body, /throw\s+err/, '거절하고도 그냥 진행한다')
})

test('★ RFP 관문도 같은 창구에서 받아 간다', () => {
  assert.match(rfp, /reserveBudgetSlot\s*\(/, 'RFP 관문이 예산을 안 묻거나 예약 없이 확인만 한다')
  assert.ok(!/\.check\s*\(/.test(rfp), 'RFP 관문이 check 를 직접 부른다. 예약을 안 거치면 동시 호출이 한도를 넘긴다')
  // 자기 창구를 따로 만들면 끼워 넣은 가짜가 한쪽에만 들어가고, 그 틈이 곧 새는 길이 된다
  assert.ok(
    !/serverBudgetGate/.test(rfp),
    'RFP 관문이 세는 모듈을 직접 끌어온다. 창구는 guarded-call 한 곳에서만 고른다',
  )
  const at = rfp.indexOf('reserveBudgetSlot(')
  const callAt = rfp.indexOf('callGateway(')
  assert.ok(at < callAt, '모델을 두드린 뒤에 묻는다. 예산이 없으면 어느 모델로 가든 결과가 같다')
})

test('★ 던지는 쪽이 세는 모듈을 끌어오지 않는다', () => {
  // budget-gate.ts 는 서비스롤을 쓰느라 server-only 를 달고 있다. 던지기만 하려는 쪽이
  // 그 모듈을 정적으로 끌어오면 서버 밖에서는 아예 안 열린다 (실측: RFP 단위 시험 8개 사망)
  for (const [name, src] of [['guarded-call', guarded], ['rfp/ai/gateway', rfp]] as const) {
    assert.ok(
      !/^import[^\n]*from '[^']*budget-gate\.ts'/m.test(src.replace(/import type[^\n]*\n/g, '')),
      `${name} 이 budget-gate 를 정적으로 끌어온다`,
    )
  }
  assert.match(
    budget,
    /export class BudgetDeniedError/,
    '거절 예외가 순수 계층에 없다. 이름과 모양은 규칙이지 왕복이 아니다',
  )
})

test('★ 세는 모듈을 못 열어도 막지 않는다', () => {
  const body = bodyOf(guarded, 'resolveBudgetGate')
  assert.match(body, /\.catch\(/, '못 열면 그대로 터진다. 관측 장치가 새 단일 장애점이 된다')
  assert.match(body, /decideBudget\(null/, '못 열었을 때 통과로 안 떨어진다')
})

test('★ 상한을 못 읽으면 막지 않는다 — 관측 장치가 장애 원인이 되면 안 된다', () => {
  // 실패 경로마다 decideBudget(null, ...) 로 떨어져야 한다
  const body = bodyOf(gate, 'serverBudgetGate')
  const nullPaths = [...body.matchAll(/decideBudget\(\s*null/g)].length
  assert.ok(
    nullPaths >= 3,
    `못 읽는 길이 ${nullPaths}개만 통과로 떨어진다. 상한 읽기 실패·세기 실패·예외 셋을 다 덮어야 한다`,
  )
  assert.match(body, /if \(limitErr\)/, 'supabase-js 는 오류를 던지지 않고 돌려준다. 안 읽으면 조용히 통과가 된다')
})

test('서비스롤을 다루는 모듈은 server-only 를 끈다', () => {
  assert.match(gate, /import 'server-only'/, '관리자 클라이언트를 쓰는 모듈이 브라우저 묶음에 들어갈 수 있다')
})

/*
  여기부터는 소스 대조가 아니라 **실제로 돌려 보는** 시험이다.

  소스 대조는 「묻는 줄이 있나」를 보고, 이 아래는 「물어서 안 된다고 하면 실제로 안 나가나」를
  본다. 둘 다 필요하다 — 줄만 있고 던지지 않는 코드도, 던지지만 원장에 안 적는 코드도
  대조만으로는 통과한다.
*/
import {
  guardedText, guardedMedia, beginGuardedCall, guardedVector,
  setBudgetGateForTest, type AiLedger,
} from '../ai/guarded-call.ts'
import { BudgetDeniedError, decideBudget } from '../ai/budget.ts'

function spyLedger() {
  const calls: unknown[] = []
  const transfers: unknown[] = []
  const ledger: AiLedger = {
    async recordCall(r) { calls.push(r) },
    async recordTransfer(r) { transfers.push(r) },
  }
  return { ledger, calls, transfers }
}

const CTX = { surface: 'ci/discover', purpose: 'discover' }

/** 오늘 30/30 을 써서 하루 한도에 닿은 상태 */
const 소진 = decideBudget(
  { feature: 'ci/discover', dailyLimit: 30, perMinuteLimit: 5, enabled: true },
  { usedToday: 30, usedLastMinute: 0, oldestInWindowIso: null },
)

test('★ 거절되면 벤더로 한 글자도 안 나간다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  setBudgetGateForTest({ check: async () => 소진 })

  const { ledger, calls, transfers } = spyLedger()
  let 불렸나 = false
  await assert.rejects(
    guardedText('안녕', CTX, ledger, async () => { 불렸나 = true; return { text: 'ok' } }),
    (e: unknown) => e instanceof BudgetDeniedError && e.reason === 'daily',
  )

  assert.equal(불렸나, false, '막혔는데 벤더를 불렀다')
  assert.equal(transfers.length, 0, '나간 것이 없는데 전송 기록이 남았다')
  assert.equal(calls.length, 1, '거절이 원장에 안 남았다. 「왜 아무 일도 안 일어났나」에 답할 수 없다')
  const c = calls[0] as { ok: boolean; error: string; latency_ms: number }
  assert.equal(c.ok, false)
  assert.match(c.error, /ai_budget_denied\(daily\)/)
})

test('★ 거절 예외가 언제 풀리는지 함께 말한다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  setBudgetGateForTest({ check: async () => 소진 })

  const { ledger } = spyLedger()
  const e = await guardedText('안녕', CTX, ledger, async () => ({ text: 'ok' })).catch((x) => x)
  assert.ok(e instanceof BudgetDeniedError)
  assert.ok(Date.parse(e.retryAtIso) > Date.now(), '풀리는 시각이 지금보다 뒤가 아니다')
  assert.match(e.userMessage, /하루 한도/, '사용자가 읽을 말이 없다')
})

test('★ 전송을 적는 갈래도 적기 전에 막힌다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  setBudgetGateForTest({ check: async () => 소진 })

  for (const [이름, 실행] of [
    ['guardedMedia', (l: AiLedger) => guardedMedia(
      [{ kind: 'image' as const, bytes: 10 }], CTX, l, async () => ({ text: 'ok' }))],
    ['beginGuardedCall', (l: AiLedger) => beginGuardedCall('안녕', CTX, l)],
    ['guardedVector', (l: AiLedger) => guardedVector('안녕', CTX, l, async () => [0.1])],
  ] as const) {
    const { ledger, transfers } = spyLedger()
    await assert.rejects(실행(ledger), BudgetDeniedError, `${이름} 이 막히지 않았다`)
    assert.equal(transfers.length, 0, `${이름} 이 나가지도 않은 전송을 적었다`)
  }
})

test('★ 상한을 모르면 막지 않는다 — 관측 장치가 일을 멈추면 안 된다', async (t) => {
  t.after(() => setBudgetGateForTest(null))
  // 상한 줄이 없거나 못 읽은 상태 = decideBudget(null, ...)
  setBudgetGateForTest({
    check: async () => decideBudget(null, { usedToday: 0, usedLastMinute: 0, oldestInWindowIso: null }),
  })

  const { ledger, calls } = spyLedger()
  const out = await guardedText('안녕', CTX, ledger, async () => ({ text: 'ok' }))
  assert.equal(out.text, 'ok', '상한을 모른다고 사용자의 일을 멈췄다')
  assert.equal((calls[0] as { ok: boolean }).ok, true)
})

/*
  어떤 창구도 무제한이 아니다 (P0030 I19)

  상한 표에 `crm` 한 줄이 있는데 원장에 남는 창구 이름은 `crm/quick_create` 였다.
  정확히 같은 이름만 찾던 탓에 그 상한이 한 번도 안 걸렸고, 재어 보니 그것만이 아니었다 —
  **창구 마흔하나 중 서른둘이 상한이 아예 없었다.** 게이트는 모르면 통과가 설계라
  그 서른둘은 무제한이었다. 켜 놨다고 생각한 것과 실제가 달랐다.
*/
test('★ 게이트와 화면이 같은 규칙으로 상한을 고른다', () => {
  const gateSrc = strip(readFileSync(join(WEB, 'lib/ai/budget-gate.ts'), 'utf8'))
  const usage = strip(readFileSync(join(WEB, 'lib/ai/usage-query.ts'), 'utf8'))
  for (const [name, src] of [['budget-gate', gateSrc], ['usage-query', usage]] as const) {
    assert.match(src, /pickLimit\(/, `${name} 이 공용 규칙을 안 쓴다 — 둘이 갈라지면 화면이 거짓말을 한다`)
  }
  assert.match(gateSrc, /\.in\('feature', keys\)/, '게이트가 좁은 이름 하나만 읽는다')
  assert.ok(
    !/\.eq\('feature', feature\)/.test(gateSrc),
    '정확히 같은 이름만 찾는 옛 질의가 남아 있다',
  )
})

test('★ 등재부의 창구가 전부 상한에 닿는다', async () => {
  const { AI_LANES } = await import('../ai/actor.ts')
  const { budgetKeysFor, BUDGET_FALLBACK_KEY } = await import('../ai/budget.ts')
  const surfaces = new Set<string>()
  for (const lane of AI_LANES) for (const s of lane.surfaces) surfaces.add(s)
  surfaces.add('rfp')   // lib/rfp/ai/gateway.ts 의 RFP_BUDGET_FEATURE

  assert.ok(surfaces.size >= 30, `창구를 ${surfaces.size}개만 찾았다. 등재부가 비었나`)
  for (const s of surfaces) {
    assert.ok(
      budgetKeysFor(s).includes(BUDGET_FALLBACK_KEY),
      `${s} 가 받아 주는 줄에 안 닿는다 — 이 창구는 무제한이 된다`,
    )
  }
})

test('★ 받아 주는 줄을 씨앗에 심어 둔다 — 규칙만 있고 줄이 없으면 여전히 무제한이다', () => {
  const mig = readFileSync(join(WEB, '..', '..', 'supabase/migrations/268_ai_call_budget_coverage.sql'), 'utf8')
  assert.match(mig, /'\*'/, '받아 주는 줄을 안 심는다')
  assert.match(mig, /on conflict \(feature\) do nothing/i, '이미 사람이 고쳐 둔 값을 덮어쓴다')
})

test('★ 사용량을 셀 때 거절 줄은 빼고 오류 없는 줄은 남긴다', () => {
  const src = strip(readFileSync(join(WEB, 'lib/ai/budget-gate.ts'), 'utf8'))
  assert.match(src, /NOT_DENIED = 'error\.is\.null,error\.not\.like\.ai_budget_denied\*'/)
  const counts = src.split(".from('ai_llm_calls')").slice(1)
  assert.equal(counts.length, 2, '하루 셈과 분당 창 두 자리')
  for (const q of counts) assert.ok(q.slice(0, 200).includes('.or(NOT_DENIED)'), '거절 줄을 빼지 않는 셈이 있다')
})

/*
  인스턴스를 넘는 예약 (마이그 338)

  메모리 예약은 인스턴스 하나 안에서만 서로를 본다. 운영은 인스턴스가 여럿이라
  다른 인스턴스로 같은 순간에 온 호출은 못 막았다. 그래서 확인과 예약을 DB 한 트랜잭션에서
  창구별 잠금 아래 한다. 아래는 그 길이 실제로 묶여 있는지를 본다.
*/
test('★ 묻는 자리가 DB 예약을 먼저 쓰고, 못 쓸 때만 메모리 예약으로 떨어진다', () => {
  assert.match(bodyOf(guarded, 'askBudget'), /reserveBudgetSlot\(/, 'askBudget 이 예약 경로를 안 거친다')
  const slot = bodyOf(guarded, 'reserveBudgetSlot')
  const reserveAt = slot.indexOf('gate.reserve(')
  const checkAt = slot.indexOf('gate.check(')
  assert.ok(reserveAt >= 0, 'DB 예약을 안 부른다')
  assert.ok(checkAt > reserveAt, '원장 셈(check)이 DB 예약보다 먼저다. 그러면 인스턴스를 넘는 호출을 못 본다')
  assert.match(bodyOf(gate, 'serverBudgetGate'), /reserveOnce\(/, '세는 창구가 DB 예약을 안 묻는다')
  assert.match(bodyOf(gate, 'reserveOnce'), /rpc\('ai_budget_reserve'/, '세는 창구가 DB 예약 함수를 안 부른다')
  assert.match(gate, /rpc\('ai_budget_release'/, '예약을 안 푼다')
})

test('★ 예약 표와 함수가 잠겨 있다, 서비스롤만 부른다', () => {
  const mig = readFileSync(join(WEB, '..', '..', 'supabase/migrations/338_ai_budget_reservations.sql'), 'utf8')
  assert.match(mig, /alter table public\.ai_budget_reservations enable row level security/i, '예약 표 RLS 를 같은 판에서 안 켠다')
  assert.ok(!/create policy/i.test(mig), '예약 표에 정책을 열었다. 서비스롤만 쓰는 표다')
  assert.match(mig, /revoke all on table public\.ai_budget_reservations from public, anon, authenticated/i)
  for (const fn of ['ai_budget_reserve', 'ai_budget_release']) {
    assert.match(mig, new RegExp(`revoke execute on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated`, 'i'), `${fn} 실행 권한이 익명에게 남는다`)
    assert.match(mig, new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role`, 'i'))
  }
  assert.ok(!/security definer/i.test(mig), '정의자 권한으로 돈다. 서비스롤만 부르므로 호출자 권한이면 된다')
  assert.equal([...mig.matchAll(/set search_path = public, pg_temp/gi)].length, 2, '함수 search_path 가 안 박혔다')
  // 세는 조건이 게이트(NOT_DENIED)와 같아야 DB 예약과 원장 셈이 같은 수를 낸다
  assert.equal([...mig.matchAll(/error is null or error not like 'ai_budget_denied%'/g)].length, 2)
  assert.match(mig, /pg_advisory_xact_lock\(hashtext\('ai_budget:' \|\| p_surface\)\)/, '창구별 잠금이 없다')
})

test('★ 원장 줄이 예약을 같은 트랜잭션에서 지운다, 예약은 한 번 왕복이고 오래 안 기다린다 (마이그 339)', () => {
  const mig = readFileSync(join(WEB, '..', '..', 'supabase/migrations/339_ai_budget_reservation_release.sql'), 'utf8')
  assert.match(mig, /add column if not exists budget_reservation_id uuid/i)
  assert.match(mig, /after insert on public\.ai_llm_calls[\s\S]*?when \(new\.budget_reservation_id is not null\)/i, '원장 줄이 예약을 안 지운다')
  // 번호로 지운다. 가장 오래된 것을 지우면 남의 예약이 사라진다
  assert.match(mig, /delete from public\.ai_budget_reservations where id = new\.budget_reservation_id/i)
  assert.ok(!/security definer/i.test(mig), '정의자 권한 함수가 생겼다')
  assert.equal([...mig.matchAll(/set search_path = public, pg_temp/gi)].length, 2, '함수 search_path 가 안 박혔다')
  assert.match(mig, /set lock_timeout = '1s'/i, '예약 함수가 잠금을 끝없이 기다린다')
  assert.match(mig, /delete from public\.ai_budget_reservations where expires_at <= v_now;/i, '지난 예약을 창구마다만 치운다')
  assert.match(mig, /revoke execute on function public\.ai_budget_reserve\(text, text\[\], int\) from public, anon, authenticated/i)
  assert.match(mig, /revoke execute on function public\.ai_budget_release_on_ledger\(\) from public, anon, authenticated/i)
  assert.ok(!/raise exception/i.test(mig), '한도가 없을 때 예외로 막는다. 모르면 통과다')

  assert.match(gate, /askReserveWithRetry[\s\S]{0,400}?timeoutMs: RESERVE_TIMEOUT_MS/, '예약 왕복에 시간 제한이 없다')
  assert.match(gate, /p_keys: budgetKeysFor\(feature\)/, '상한 읽기와 예약이 왕복 둘로 갈렸다')
})

test('★ 예약 해제는 기다려 부르고, 갈래는 예약을 실은 원장으로 적는다', () => {
  assert.ok(!/void gate\.release/.test(guarded), '해제를 안 기다린다. 서버리스에서 사라진다')
  assert.ok(!/(^|[^\w.])release\(\)/m.test(guarded.replace(/await release\(\)/g, '')), '기다리지 않는 release() 가 남았다')
  for (const fn of lanes()) {
    const body = bodyOf(guarded, fn)
    const after = body.slice(body.indexOf('askBudget'))
    assert.ok(!/\bledger\.recordCall\(/.test(after), `${fn} 이 예약 번호 없는 원장으로 적는다`)
  }
})

/**
 * 흐름 갈래(beginGuardedCall, guardedGeminiStream)를 직접 쓰는 곳. 흐름이 끊기거나 던지면
 * done 이 빠지고, 그러면 원장에 줄이 안 남고 예산 예약이 만료까지 분당 창을 부풀린다.
 * 그래서 이 자리들은 finally 에서 done 을 한 번 더 부른다(done 은 두 번 불려도 한 번만 적는다)
 */
const STREAM_LANE_USERS: readonly [file: string, handle: string][] = [
  ['lib/ai-chat/providers/gemini.ts', 'gate'],
  ['app/api/reports/aggregate-stream/route.ts', 'gemini'],
  ['app/api/ai/analyze-work/route.ts', 'gemini'],
  ['app/api/pricing/gpu/db-chat/route.ts', 'gemini'],
]

test('★ 흐름 갈래를 쓰는 곳은 어느 길로 끝나든 finally 에서 done 을 부른다', () => {
  for (const [rel, handle] of STREAM_LANE_USERS) {
    const src = strip(readFileSync(join(WEB, rel), 'utf8'))
    assert.match(src, /\b(?:beginGuardedCall|guardedGeminiStream)\s*\(/, `${rel} 이 흐름 갈래를 안 쓴다. 목록이 낡았다`)
    assert.match(
      src,
      new RegExp(`finally\\s*\\{\\s*await ${handle}\\??\\.done\\(`),
      `${rel}: 흐름이 끊기거나 던지면 done 이 안 불려 예약이 만료까지 남는다`,
    )
  }
})

test('★ 트레이딩 지식 호출은 흐름 갈래를 직접 안 연다, done 은 부르는 호출기가 맡는다', () => {
  // callGeminiText(lib/ai/gemini-call.ts) 와 callCompatibleText 가 갈래를 열고 닫는다.
  // 여기서 직접 열면 위 목록에 넣고 finally done 을 둬야 한다
  const src = strip(readFileSync(join(WEB, 'lib/trading/knowledge/ai-call.ts'), 'utf8'))
  assert.ok(!/\b(?:beginGuardedCall|guardedGeminiStream)\s*\(/.test(src), '트레이딩 지식 호출이 흐름 갈래를 직접 연다')
  assert.match(src, /callGeminiText\(/)
})

test('★ 예약 잠금이 몰리면 분당 한도로 거절하고, 그 밖의 DB 오류는 막지 않는다 (마이그 340)', () => {
  const reserveBody = gate.slice(gate.indexOf('async reserve('), gate.indexOf('async release('))
  assert.match(reserveBody, /=== 'busy'\)\s*\{[\s\S]{0,200}?budgetBusyDecision\(/, '몰렸을 때 거절하지 않는다. 메모리 셈으로 떨어지면 몰릴수록 한도가 풀린다')
  assert.match(reserveBody, /if \(error \|\| !data[^)]*\)\s*\{[\s\S]{0,120}?return null/, '그 밖의 DB 오류를 통과(null)로 안 본다')
  assert.match(budget, /LOCK_BUSY_CODES = new Set\(\['55P03', '40P01'\]\)/)

  const mig = readFileSync(join(WEB, '..', '..', 'supabase/migrations/340_ai_budget_reserve_skip_locked.sql'), 'utf8')
  assert.match(mig, /for update skip locked/i, '지난 예약 청소가 남의 줄을 기다린다. 창구끼리 교착할 수 있다')
  assert.match(mig, /set lock_timeout = '1s'/i)
  assert.match(mig, /set search_path = public, pg_temp/i)
  assert.ok(!/security definer/i.test(mig))
  assert.match(mig, /revoke execute on function public\.ai_budget_reserve\(text, text\[\], int\) from public, anon, authenticated/i)
  assert.match(mig, /notify pgrst, 'reload schema'/i, 'PostgREST 가 339 의 새 칸을 모른다')
})

test('★ RFP 관문은 폴백 중에 예약을 안 놓는다, 사슬이 끝난 뒤 푼다', () => {
  assert.ok(!/budget_reservation_id/.test(rfp), 'RFP 원장 줄이 예약을 지운다. 뒤 모델 호출이 진행 중으로 안 세어진다')
  assert.match(rfp, /finally\s*\{[\s\S]{0,200}?await release\(\)/, 'RFP 관문이 사슬이 끝난 뒤 예약을 안 푼다')
})
