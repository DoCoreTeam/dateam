// lib/ai/budget.ts — 남은 AI 호출이 몇 번인지 아는 자리 (순수 계산)
//
// ## 왜 생겼나
//
// 상한을 아는 자리가 한 곳도 없었다. 사슬도 재시도도 냉각도 간격도 각자 맞는 판단인데,
// 아무도 「오늘 몇 번 남았나」를 몰라서 멈추라고 말할 수 있는 자리가 없었다.
//
// 실측 2026-09-20
//   하루 호출 23,318건, 그중 22,131건이 실패 — 무료 등급 하루 예산(약 600건)의 38.9배
//   분당으로는 40.2회, 한도는 5회 — 8배
//   원장 50,243건 전부 주인이 비어 있어 누가 태웠는지도 못 가렸다
//
// ## 왜 순수 함수인가
//
// 판단을 DB 왕복 안에 섞으면 확인하려고 Supabase 를 세워야 하고, 그렇게 세운 시험은
// 규칙이 아니라 연결을 본다. 여기는 «센 숫자»를 받아 «되나 안 되나»만 답한다.
//
// ## 막힐 때 세 가지를 함께 말한다
//
// 무엇에 걸렸는지(하루인지 분당인지), 언제 풀리는지, 지금 몇 번 썼는지.
// 「한도 초과」한 마디는 사람이 할 일을 못 정하게 한다 — 기다릴지 설정을 바꿀지 모른다.

import { kstDateKey, addKstDays, kstWallToIso } from '../datetime/kst.ts'
import { featureLabel } from '../system-log/labels.ts'

/** 한 기능의 상한. DB(ai_call_budget)에서 온다 — env 에 새 값을 두지 않는다 */
export interface BudgetLimit {
  feature: string
  /** 하루 몇 번까지. 0 이면 이 기능은 AI 를 안 쓴다는 뜻 */
  dailyLimit: number
  /** 분당 몇 번까지 */
  perMinuteLimit: number
  enabled: boolean
}

/** 원장에서 센 값 */
export interface BudgetUsage {
  /** 오늘(한국시간) 이 기능이 부른 횟수 */
  usedToday: number
  /** 최근 60초 안에 부른 횟수 */
  usedLastMinute: number
  /** 최근 60초 창에서 가장 오래된 호출 시각. 없으면 null */
  oldestInWindowIso: string | null
}

export type BudgetDenyReason = 'daily' | 'per_minute' | 'disabled'

export type BudgetDecision =
  | { allowed: true; remainingToday: number }
  | {
      allowed: false
      reason: BudgetDenyReason
      /** 사용자가 읽을 말. 무엇에 걸렸고 언제 풀리는지 */
      message: string
      /** 언제 다시 되나. ISO. 하루 한도는 다음 자정(한국시간) */
      retryAtIso: string
      usedToday: number
      dailyLimit: number
    }

/**
 * 어떤 창구도 상한 없이 두지 않는 **받아 주는 줄**의 이름.
 *
 * 이 줄이 없으면 상한 표에 이름이 없는 창구는 그냥 통과한다. 실측 2026-09-20:
 * 창구 마흔하나 중 서른둘이 그 상태였다 — 상한을 켜 놨다고 생각한 동안 대부분이 무제한이었다.
 */
/**
 * 끝을 못 알린 예산 예약이 저절로 빠지는 시간.
 *
 * 가장 긴 AI 창구의 제한 시간(라우트 maxDuration 최댓값 300초)보다 길게 둔다.
 * 짧으면 오래 흐르는 호출이 아직 도는 동안 예약이 빠져 그 호출이 안 세어진다.
 * 정상 경로의 예약은 원장 줄이 들어갈 때 DB 가 바로 지우므로(마이그 339) 이 시간은 사고 때만 쓰인다
 */
export const BUDGET_RESERVATION_TTL_MS = 6 * 60_000

/**
 * 시간 안에 오면 그 값, 넘으면 null. 넘긴 뒤에 온 값은 `onLate` 가 받는다(실패면 null).
 *
 * 예산 셈은 관측 장치다. 느린 DB 왕복이 사용자의 호출을 붙잡으면 관측 장치가 장애가 된다.
 * 늦게 잡힌 예약을 놓을 수 있게 늦은 값을 버리지 않고 건넨다
 */
export async function withinTimeout<T>(
  p: PromiseLike<T>,
  ms: number,
  onLate: (late: T | null) => void,
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => { timedOut = true; resolve(null) }, ms)
  })
  const settled = Promise.resolve(p).then(
    (v) => { if (timedOut) onLate(v); return v },
    (e: unknown) => { if (timedOut) { onLate(null); return null } throw e },
  )
  try {
    return await Promise.race([settled, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** 예약 잠금이 몰려 못 잡았을 때 다시 해 보라고 할 시간 */
export const BUDGET_BUSY_RETRY_SEC = 5

/**
 * 예약 잠금을 못 잡았을 때의 판정. **분당 한도 거절**로 본다.
 *
 * 한도 줄은 예약 함수 안에서 읽으므로 이때는 모른다. 그래서 `usedToday`·`dailyLimit` 는 0 이다.
 * 이 두 값을 화면에 띄우는 곳은 없다(실측 2026-12-24: 거절 판정을 받는 쪽은 사유와 문구와 풀리는 시각만 쓴다).
 * 문구에도 숫자를 넣지 않는다. 0/0 처럼 틀린 숫자를 보이는 것보다 낫다
 *
 * 잠금을 못 잡는 것은 같은 창구에 호출이 몰렸다는 뜻이다. 그때 통과시키거나 이 서버의 메모리 셈으로
 * 떨어지면 몰릴수록 한도가 풀린다(2차 보안 리뷰 MEDIUM 1). DB 를 아예 못 읽는 것과는 다르다,
 * 그쪽은 지금처럼 막지 않는다
 */
export function budgetBusyDecision(feature: string, now: Date = new Date()): BudgetDecision {
  return {
    allowed: false,
    reason: 'per_minute',
    message: `AI 분당 한도 · ${budgetFeaturePrefix(feature)}요청이 몰렸습니다, ${BUDGET_BUSY_RETRY_SEC}초 뒤에 다시 됩니다.`,
    retryAtIso: new Date(now.getTime() + BUDGET_BUSY_RETRY_SEC * 1000).toISOString(),
    usedToday: 0,
    dailyLimit: 0,
  }
}

/** 잠금 대기 실패(lock_timeout)와 교착. 이것만 「몰렸다」로 본다 */
const LOCK_BUSY_CODES = new Set(['55P03', '40P01'])
/** 잠금을 못 잡았을 때 다시 묻기 전에 쉬는 시간 */
export const RESERVE_BUSY_RETRY_DELAY_MS = 150

/** 몰려서 못 잡았는지. 그 밖의 오류는 「못 읽음」이고 막지 않는다 */
export function isLockBusy(error: { code?: string } | null | undefined): boolean {
  return !!error?.code && LOCK_BUSY_CODES.has(error.code)
}

/**
 * 예약 왕복. 잠금을 못 잡으면(55P03, 40P01) 짧게 쉬고 한 번 더 묻는다.
 * 그래도 못 잡거나 다시 물은 것이 시간을 넘기면 'busy', 처음 물은 것이 시간을 넘기면 null,
 * 그 밖에는 받은 답을 그대로 준다
 * (그 밖의 오류를 어떻게 볼지는 부르는 쪽이 정한다, 지금은 막지 않음)
 */
export async function askReserveWithRetry<T extends { error: { code?: string } | null }>(
  rpc: () => PromiseLike<T>,
  opts: { timeoutMs: number; retryDelayMs?: number; onLate: (late: T | null) => void },
): Promise<T | 'busy' | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await withinTimeout(rpc(), opts.timeoutMs, opts.onLate)
    // 처음부터 느리면 「못 읽음」이라 막지 않는다. 몰린 뒤 다시 물었는데 느리면 여전히 몰린 것이다
    if (!out) return attempt === 0 ? null : 'busy'
    if (!isLockBusy(out.error)) return out
    if (attempt === 0) await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? RESERVE_BUSY_RETRY_DELAY_MS))
  }
  return 'busy'
}

export const BUDGET_FALLBACK_KEY = '*'

/**
 * 이 창구의 상한을 어느 이름에서 찾을까 — **좁은 것부터 넓은 것 순서**.
 *
 * 창구 이름은 `crm/quick_create` 처럼 빗금으로 갈래를 나눈다. 그런데 상한 표에는
 * `crm` 한 줄만 있었고, 정확히 같은 이름만 찾던 탓에 그 상한이 **한 번도 안 걸렸다**.
 * 새 창구가 생길 때마다 같은 일이 되풀이되므로 이름을 하나 고치는 대신 규칙을 고친다.
 *
 * 빗금으로만 올라간다. 붙임표(`ci-discover-cluster`)는 갈래 구분이 아니라 이름의 일부라
 * 그것까지 잘라 올리면 `ci-verify` 가 `ci` 를 물려받는 것처럼 뜻이 어긋난다.
 */
export function budgetKeysFor(surface: string): string[] {
  const s = (surface ?? '').trim()
  if (!s) return [BUDGET_FALLBACK_KEY]

  const keys: string[] = [s]
  const parts = s.split('/')
  for (let i = parts.length - 1; i > 0; i--) {
    const prefix = parts.slice(0, i).join('/')
    if (prefix && !keys.includes(prefix)) keys.push(prefix)
  }
  if (!keys.includes(BUDGET_FALLBACK_KEY)) keys.push(BUDGET_FALLBACK_KEY)
  return keys
}

/**
 * 읽어 온 줄들 중 이 창구에 쓸 것을 고른다.
 *
 * **가장 좁은 것이 이긴다.** `crm/quick_create` 에 제 줄이 생기면 그것이 `crm` 을 덮어야
 * 하고, 그래야 넓은 줄을 지우지 않고도 한 창구만 따로 조일 수 있다.
 */
export function pickLimit(
  surface: string,
  rows: readonly (BudgetLimit | null)[],
): BudgetLimit | null {
  const byFeature = new Map<string, BudgetLimit>()
  for (const r of rows) if (r) byFeature.set(r.feature, r)
  for (const key of budgetKeysFor(surface)) {
    const hit = byFeature.get(key)
    if (hit) return hit
  }
  return null
}

/** 오늘이 끝나고 한도가 되살아나는 시각 (한국시간 자정) */
/**
 * 문구에 넣을 기능 이름. 받아 주는 줄('*')은 기능 하나가 아니라 전체 기본값이라 이름을 빼고,
 * 그 밖에는 사람이 부르는 이름(lib/system-log/labels.ts)을 쓴다. 뒤에 띄어쓰기를 붙여 돌려준다
 */
export function budgetFeaturePrefix(feature: string): string {
  const f = (feature ?? '').trim()
  if (!f || f === BUDGET_FALLBACK_KEY) return ''
  return `${featureLabel(f)} `
}

export function nextDailyResetIso(now: Date = new Date()): string {
  return kstWallToIso(addKstDays(kstDateKey(now.toISOString()), 1), '00:00')
}

/**
 * 이 호출을 보내도 되나.
 *
 * ## 못 읽으면 통과시킨다
 *
 * `limit` 이 null 이면 «상한을 모른다»는 뜻이고, 그때는 막지 않는다.
 * 셈이 안 된다고 사용자의 일을 멈추는 것은 관측 장치가 장애 원인이 되는 것이다
 * (이 저장소는 그 사고를 이미 한 번 겪었다 — 원장을 못 적으면 AI 가 전부 죽었다).
 * 상한이 있는데 못 지키는 것과, 상한이 무엇인지 모르는 것은 다르다.
 */
export function decideBudget(
  limit: BudgetLimit | null,
  usage: BudgetUsage,
  now: Date = new Date(),
): BudgetDecision {
  if (!limit) return { allowed: true, remainingToday: Number.POSITIVE_INFINITY }

  if (!limit.enabled) {
    return {
      allowed: false,
      reason: 'disabled',
      message: `${budgetFeaturePrefix(limit.feature)}AI 사용이 꺼져 있습니다. 관리자 설정에서 켜 주세요.`,
      retryAtIso: nextDailyResetIso(now),
      usedToday: usage.usedToday,
      dailyLimit: limit.dailyLimit,
    }
  }

  if (usage.usedToday >= limit.dailyLimit) {
    const retryAtIso = nextDailyResetIso(now)
    return {
      allowed: false,
      reason: 'daily',
      message:
        `AI 하루 한도 소진 · ${budgetFeaturePrefix(limit.feature)}오늘 ${usage.usedToday}/${limit.dailyLimit}회, `
        + '내일 0시에 다시 됩니다. 더 필요하면 관리자 설정에서 한도를 올려 주세요.',
      retryAtIso,
      usedToday: usage.usedToday,
      dailyLimit: limit.dailyLimit,
    }
  }

  if (usage.usedLastMinute >= limit.perMinuteLimit) {
    /*
      분당 창은 «가장 오래된 호출로부터 60초»에 풀린다. 그 시각을 모르면(창이 비었는데
      숫자만 들어온 경우) 그냥 60초 뒤로 둔다 — 지어낸 시각을 주는 것보다 낫다.
    */
    const base = usage.oldestInWindowIso ? Date.parse(usage.oldestInWindowIso) : NaN
    const retryAt = Number.isFinite(base) ? new Date(base + 60_000) : new Date(now.getTime() + 60_000)
    const waitSec = Math.max(1, Math.ceil((retryAt.getTime() - now.getTime()) / 1000))
    return {
      allowed: false,
      reason: 'per_minute',
      message:
        `AI 분당 한도 · ${budgetFeaturePrefix(limit.feature)}방금 ${usage.usedLastMinute}/${limit.perMinuteLimit}회, `
        + `${waitSec}초 뒤에 다시 됩니다.`,
      retryAtIso: retryAt.toISOString(),
      usedToday: usage.usedToday,
      dailyLimit: limit.dailyLimit,
    }
  }

  return { allowed: true, remainingToday: limit.dailyLimit - usage.usedToday }
}

/**
 * 상한 줄 하나를 DB 모양에서 우리 모양으로.
 *
 * 값이 이상하면 **null 을 준다** — 0 이나 음수를 그대로 쓰면 그 기능이 조용히 통째로
 * 막힌다. 모르는 것은 모른다고 하고 통과시키는 편이 낫다.
 */
export function toBudgetLimit(row: unknown): BudgetLimit | null {
  const r = row as {
    feature?: unknown; daily_limit?: unknown; per_minute_limit?: unknown; enabled?: unknown
  } | null
  if (!r || typeof r.feature !== 'string' || !r.feature.trim()) return null

  const daily = Number(r.daily_limit)
  const perMinute = Number(r.per_minute_limit)
  if (!Number.isInteger(daily) || daily < 0) return null
  if (!Number.isInteger(perMinute) || perMinute < 1) return null

  return {
    feature: r.feature.trim(),
    dailyLimit: daily,
    perMinuteLimit: perMinute,
    enabled: r.enabled !== false,
  }
}

/**
 * 상한에 걸려 안 나간 호출. 벤더로는 한 글자도 안 갔다는 뜻이다.
 *
 * ## 왜 순수 계층에 있나
 *
 * 던지는 자리(가림 한 겹·RFP 관문)와 세는 자리(budget-gate.ts)가 다르다. 세는 자리는
 * 서비스롤을 쓰므로 `server-only` 를 달고 있고, 그 모듈을 끌어오는 순간 던지기만 하려던
 * 쪽까지 서버 묶음에 묶인다. 실제로 RFP 관문이 그렇게 묶여 단위 시험 여덟 개가 죽었다.
 * 이름과 모양은 규칙이지 왕복이 아니므로 여기 둔다.
 */
export class BudgetDeniedError extends Error {
  readonly reason: BudgetDenyReason
  readonly retryAtIso: string
  /** 화면에 그대로 띄울 수 있는 말 */
  readonly userMessage: string

  constructor(d: Extract<BudgetDecision, { allowed: false }>) {
    super(`ai_budget_denied(${d.reason}): ${d.message}`)
    this.name = 'BudgetDeniedError'
    this.reason = d.reason
    this.retryAtIso = d.retryAtIso
    this.userMessage = d.message
  }
}
