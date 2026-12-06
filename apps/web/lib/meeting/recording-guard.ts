/**
 * 녹음 지킴 — **사람이 없는데 녹음이 끝없이 도는 것을 막는다.**
 *
 * 왜 생겼나 (사용자 지적 2026-12-06): 녹음을 안 끄고 노트북을 덮은 채 30시간이 지난 회의가 있었다.
 * 덮으면 기기가 잠들고 브라우저도 멈춘다. 깨어나면 녹음은 그대로 이어지고,
 * 경과 시간과 구간 길이는 벽시계로 세니 잠든 30시간이 통째로 들어갔다.
 * 깨어난 뒤에도 사람이 없으니 빈 방 소리가 10분마다 올라가 전사됐다.
 *
 * 지키는 것 셋, 순서가 곧 우선순위다
 *   ① 물어 둔 것에 답이 없으면 끝낸다 ({@link ANSWER_WAIT_MS})
 *   ② 1초 타이머의 틈이 {@link SLEEP_GAP_MS} 를 넘으면 기기가 잠들었던 것이다, 멈추고 묻는다
 *   ③ 소리가 {@link SILENCE_STOP_MS} 이어서 없으면 끝낸다, {@link SILENCE_WARN_MS} 부터 알린다
 *   ④ 녹음이 {@link LONG_RECORDING_MS} 를 채울 때마다 멈추고 묻는다
 *
 * 판정은 rAF 가 아니라 1초 타이머에서 돈다. 뒤에 깔린 탭은 rAF 가 아예 안 돈다.
 * 시각을 인자로 받으므로 30시간 뒤와 20분 뒤를 시험이 그 자리에서 센다 (E-6).
 */

import { QUIET_EXIT_LEVEL } from './mic-silence.ts'

/**
 * 1초 타이머가 이만큼 넘게 안 돌았으면 기기가 잠들었던 것이다.
 * 크롬은 뒤에 오래 깔린 탭의 타이머를 1분 단위로 몰아 돌린다, 그 틈을 잠듦으로 읽지 않게 3분으로 둔다
 */
export const SLEEP_GAP_MS = 3 * 60_000
/** 소리가 이만큼 이어서 없으면 곧 끝낸다고 알린다 */
export const SILENCE_WARN_MS = 15 * 60_000
/** 소리가 이만큼 이어서 없으면 녹음을 끝낸다 */
export const SILENCE_STOP_MS = 20 * 60_000
/** 녹음이 이만큼 찰 때마다 계속할지 묻는다 */
export const LONG_RECORDING_MS = 4 * 60 * 60_000
/** 물은 뒤 이만큼 답이 없으면 끝낸다 */
export const ANSWER_WAIT_MS = 2 * 60_000

export type GuardAskKind = 'slept' | 'long'

export interface GuardAsk {
  kind: GuardAskKind
  /** 이 시각까지 답이 없으면 끝낸다(ms) */
  deadlineMs: number
  /** 잠들어 있던 길이(ms), 잠듦일 때만 0 보다 크다 */
  gapMs: number
}

/** 저절로 끝낸 까닭 */
export type GuardEndReason = 'silence' | 'slept' | 'long'

export interface GuardState {
  /** 직전에 타이머가 돈 시각(ms), 0 이면 아직 안 돎 */
  lastTickMs: number
  /** 마지막으로 소리가 잡힌 시각(ms), 시작과 이어하기도 소리로 친다 */
  lastSoundMs: number
  /** 다음에 물을 녹음 길이(ms) */
  nextLongAtMs: number
  ask: GuardAsk | null
}

export interface GuardInput {
  nowMs: number
  /** 받아적는 중인가, 멈춰 있으면 false */
  recording: boolean
  /** 이번 표본의 마이크 세기(0~1), 미터를 못 만들면 null (무음 지킴을 끈다) */
  level: number | null
  /** 멈춘 시간을 뺀 녹음 길이(ms) */
  recordedMs: number
}

export type GuardAction =
  | { type: 'none' }
  /** 멈추고 묻는다, gapMs 는 잠들어 있던 길이로 멈춤 장부에 더한다 */
  | { type: 'pause'; gapMs: number }
  | { type: 'stop'; reason: GuardEndReason }

export interface GuardStep {
  next: GuardState
  action: GuardAction
}

/** 녹음을 시작할 때의 상태 */
export function initialGuard(nowMs: number): GuardState {
  return { lastTickMs: nowMs, lastSoundMs: nowMs, nextLongAtMs: LONG_RECORDING_MS, ask: null }
}

/** 이어하기나 계속 녹음을 눌렀다, 물음을 거두고 무음 시계를 새로 연다 */
export function guardAnswered(state: GuardState, nowMs: number): GuardState {
  return { ...state, lastTickMs: nowMs, lastSoundMs: nowMs, ask: null }
}

/** 두 타이머 사이의 틈이 잠듦인가, 잠듦이면 그 길이(ms) 아니면 0 */
export function sleptGapMs(lastTickMs: number, nowMs: number): number {
  if (lastTickMs <= 0) return 0
  const gap = nowMs - lastTickMs
  return gap > SLEEP_GAP_MS ? gap : 0
}

/** 타이머 한 번을 먹고 다음 상태와 할 일을 돌려준다. 부수효과 없음 */
export function stepGuard(prev: GuardState, input: GuardInput): GuardStep {
  const { nowMs, recording, level, recordedMs } = input
  const gapMs = sleptGapMs(prev.lastTickMs, nowMs)
  const base: GuardState = { ...prev, lastTickMs: nowMs }

  if (prev.ask && nowMs >= prev.ask.deadlineMs) {
    return { next: { ...base, ask: null }, action: { type: 'stop', reason: prev.ask.kind } }
  }
  if (!recording) {
    // 멈춘 채 잠들었다 깨도 묻는다, 안 물으면 마이크가 열린 채 세션이 끝없이 남는다 (멈춤은 이미 걸려 있다)
    if (gapMs > 0 && !prev.ask) {
      const ask: GuardAsk = { kind: 'slept', deadlineMs: nowMs + ANSWER_WAIT_MS, gapMs }
      return { next: { ...base, ask }, action: { type: 'none' } }
    }
    return { next: base, action: { type: 'none' } }
  }

  if (gapMs > 0) {
    const ask: GuardAsk = { kind: 'slept', deadlineMs: nowMs + ANSWER_WAIT_MS, gapMs }
    return { next: { ...base, ask }, action: { type: 'pause', gapMs } }
  }

  const heard = level === null || level >= QUIET_EXIT_LEVEL
  const lastSoundMs = heard ? nowMs : prev.lastSoundMs
  if (nowMs - lastSoundMs >= SILENCE_STOP_MS) {
    return { next: { ...base, lastSoundMs }, action: { type: 'stop', reason: 'silence' } }
  }

  if (recordedMs >= prev.nextLongAtMs) {
    const ask: GuardAsk = { kind: 'long', deadlineMs: nowMs + ANSWER_WAIT_MS, gapMs: 0 }
    return {
      next: { ...base, lastSoundMs, ask, nextLongAtMs: prev.nextLongAtMs + LONG_RECORDING_MS },
      action: { type: 'pause', gapMs: 0 },
    }
  }

  return { next: { ...base, lastSoundMs }, action: { type: 'none' } }
}

/** 화면에 띄울 것, 물음이 무음 알림보다 앞선다 */
export type GuardNotice =
  | { kind: 'slept'; gapMs: number; secondsLeft: number }
  | { kind: 'long'; hours: number; secondsLeft: number }
  | { kind: 'silence'; silentMs: number; secondsLeft: number }

export function guardNotice(state: GuardState, nowMs: number, recording: boolean): GuardNotice | null {
  if (state.ask) {
    const secondsLeft = Math.max(0, Math.ceil((state.ask.deadlineMs - nowMs) / 1000))
    return state.ask.kind === 'slept'
      ? { kind: 'slept', gapMs: state.ask.gapMs, secondsLeft }
      : { kind: 'long', hours: Math.round((state.nextLongAtMs - LONG_RECORDING_MS) / 3_600_000), secondsLeft }
  }
  if (!recording) return null
  const silentMs = nowMs - state.lastSoundMs
  if (silentMs < SILENCE_WARN_MS) return null
  return {
    kind: 'silence',
    silentMs,
    secondsLeft: Math.max(0, Math.ceil((state.lastSoundMs + SILENCE_STOP_MS - nowMs) / 1000)),
  }
}

/** 시간축 표본(0~255)의 세기를 0~1 로, 미터와 무음 지킴이 같은 값을 본다 */
export function rmsLevel(buf: Uint8Array): number {
  if (buf.length === 0) return 0
  let sum = 0
  for (let i = 0; i < buf.length; i += 1) {
    const v = (buf[i] - 128) / 128
    sum += v * v
  }
  return Math.min(1, Math.sqrt(sum / buf.length) * 4)
}

/*
  ── 화면 문구 ──
  사실과 남은 시간만 말한다. 사용법 안내나 권유는 쓰지 않는다 (사용자 지시 2026-12-06 「덮으면 녹음이 멈춰요 같은 멘트는 시스템 멘트가 아니다」).
  고를 것은 단추가 말한다: 멈춘 녹음은 녹음 패널의 이어하기와 종료, 무음 예고는 {@link KEEP_RECORDING_LABEL}
*/

/** 무음 종료 예고에 답하는 단추 */
export const KEEP_RECORDING_LABEL = '계속 녹음'

/** 길이를 사람 말로, 1분 아래는 1분으로 올린다 */
export function formatGap(ms: number): string {
  const totalMin = Math.max(1, Math.round(ms / 60_000))
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h === 0) return `${m}분`
  return m === 0 ? `${h}시간` : `${h}시간 ${m}분`
}

/** 남은 초를 「1:05 뒤 종료」로 */
export function countdownText(secondsLeft: number): string {
  const s = Math.max(0, Math.trunc(secondsLeft))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} 뒤 종료`
}

/** 지킴 알림 한 줄, 남은 시간까지 */
export function guardNoticeText(n: GuardNotice): string {
  const left = countdownText(n.secondsLeft)
  if (n.kind === 'slept') return `녹음이 ${formatGap(n.gapMs)} 동안 멈춰 있었습니다 · ${left}`
  if (n.kind === 'long') return `녹음 ${n.hours}시간째입니다 · ${left}`
  return `${Math.floor(n.silentMs / 60_000)}분째 소리가 없습니다 · ${left}`
}

/** 저절로 끝낸 까닭 한 줄 */
export function guardEndText(reason: GuardEndReason): string {
  if (reason === 'silence') return `소리가 ${formatGap(SILENCE_STOP_MS)} 동안 없어 녹음을 끝냈습니다`
  if (reason === 'long') return '녹음이 길어져 물었고 답이 없어 끝냈습니다'
  return '녹음이 멈춘 뒤 답이 없어 끝냈습니다'
}
