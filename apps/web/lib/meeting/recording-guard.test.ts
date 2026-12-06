/**
 * 녹음 지킴 — 덮고 30시간, 빈 방 20분, 4시간째를 시각 인자로 잠근다.
 * 왜: 이 판정은 실브라우저로 밟으려면 몇 시간이 걸린다, 틀려도 회의가 끝난 뒤에야 드러난다
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ANSWER_WAIT_MS, LONG_RECORDING_MS, SILENCE_STOP_MS, SILENCE_WARN_MS, SLEEP_GAP_MS,
  guardAnswered, guardNotice, initialGuard, rmsLevel, sleptGapMs, stepGuard,
  type GuardState,
} from './recording-guard.ts'

const T0 = 1_000_000
const LOUD = 0.5
const QUIET = 0

/** 1초씩 n 번 돌린다, 마지막 상태와 처음 나온 할 일을 돌려준다 */
function run(state: GuardState, fromMs: number, seconds: number, level: number, recordedFromMs = 0) {
  let s = state
  for (let i = 1; i <= seconds; i += 1) {
    const step = stepGuard(s, { nowMs: fromMs + i * 1000, recording: true, level, recordedMs: recordedFromMs + i * 1000 })
    s = step.next
    if (step.action.type !== 'none') return { state: s, action: step.action, atMs: fromMs + i * 1000 }
  }
  return { state: s, action: { type: 'none' } as const, atMs: fromMs + seconds * 1000 }
}

test('타이머 틈이 3분 이하면 잠듦이 아니다 (뒤 탭의 1분 몰아 돌리기)', () => {
  assert.equal(sleptGapMs(T0, T0 + 60_000), 0)
  assert.equal(sleptGapMs(T0, T0 + SLEEP_GAP_MS), 0)
  assert.equal(sleptGapMs(0, T0), 0)
})

test('덮고 30시간 뒤 깨면 멈추고 묻는다, 잠든 길이를 돌려준다', () => {
  const gap = 30 * 3600_000
  const step = stepGuard(initialGuard(T0), { nowMs: T0 + gap, recording: true, level: LOUD, recordedMs: 60_000 })
  assert.deepEqual(step.action, { type: 'pause', gapMs: gap })
  assert.equal(step.next.ask?.kind, 'slept')
  assert.equal(step.next.ask?.deadlineMs, T0 + gap + ANSWER_WAIT_MS)
})

test('물은 뒤 2분 답이 없으면 끝낸다, 그 사이 또 잠들어도 끝낸다', () => {
  const asked = stepGuard(initialGuard(T0), { nowMs: T0 + SLEEP_GAP_MS + 1, recording: true, level: LOUD, recordedMs: 0 }).next
  const askAt = T0 + SLEEP_GAP_MS + 1
  const before = stepGuard(asked, { nowMs: askAt + ANSWER_WAIT_MS - 1000, recording: false, level: null, recordedMs: 0 })
  assert.equal(before.action.type, 'none')
  const after = stepGuard(before.next, { nowMs: askAt + ANSWER_WAIT_MS, recording: false, level: null, recordedMs: 0 })
  assert.deepEqual(after.action, { type: 'stop', reason: 'slept' })
  const slept = stepGuard(asked, { nowMs: askAt + 10 * 3600_000, recording: false, level: null, recordedMs: 0 })
  assert.deepEqual(slept.action, { type: 'stop', reason: 'slept' })
})

test('답하면 물음이 거둬지고 무음 시계가 새로 열린다', () => {
  const asked = stepGuard(initialGuard(T0), { nowMs: T0 + 10 * 60_000, recording: true, level: LOUD, recordedMs: 0 }).next
  const answered = guardAnswered(asked, T0 + 10 * 60_000 + 5000)
  assert.equal(answered.ask, null)
  assert.equal(answered.lastSoundMs, T0 + 10 * 60_000 + 5000)
  const step = stepGuard(answered, { nowMs: T0 + 10 * 60_000 + 6000, recording: true, level: LOUD, recordedMs: 0 })
  assert.equal(step.action.type, 'none')
})

test('멈춘 채 잠들었다 깨도 묻고 2분 무응답이면 끝낸다, 멈춤은 이미 걸려 있다', () => {
  const wake = T0 + 30 * 3600_000
  const step = stepGuard(initialGuard(T0), { nowMs: wake, recording: false, level: null, recordedMs: 0 })
  assert.equal(step.action.type, 'none')
  assert.equal(step.next.ask?.kind, 'slept')
  const end = stepGuard(step.next, { nowMs: wake + ANSWER_WAIT_MS, recording: false, level: null, recordedMs: 0 })
  assert.deepEqual(end.action, { type: 'stop', reason: 'slept' })
})

test('소리가 15분 없으면 알리고 20분이면 끝낸다', () => {
  const s0 = initialGuard(T0)
  const warn = run(s0, T0, SILENCE_WARN_MS / 1000, QUIET)
  assert.equal(warn.action.type, 'none')
  const n = guardNotice(warn.state, warn.atMs, true)
  assert.equal(n?.kind, 'silence')
  assert.equal(n?.secondsLeft, (SILENCE_STOP_MS - SILENCE_WARN_MS) / 1000)
  const stop = run(warn.state, warn.atMs, (SILENCE_STOP_MS - SILENCE_WARN_MS) / 1000, QUIET, SILENCE_WARN_MS)
  assert.deepEqual(stop.action, { type: 'stop', reason: 'silence' })
  assert.equal(stop.atMs, T0 + SILENCE_STOP_MS)
})

test('소리가 한 번이라도 잡히면 무음 시계가 처음부터', () => {
  const quiet = run(initialGuard(T0), T0, 19 * 60, QUIET)
  const heard = stepGuard(quiet.state, { nowMs: quiet.atMs + 1000, recording: true, level: LOUD, recordedMs: 0 })
  assert.equal(heard.next.lastSoundMs, quiet.atMs + 1000)
  assert.equal(guardNotice(heard.next, quiet.atMs + 1000, true), null)
})

test('미터를 못 만들면 무음으로 끝내지 않는다', () => {
  const r = run(initialGuard(T0), T0, SILENCE_STOP_MS / 1000 + 5, null as unknown as number)
  assert.equal(r.action.type, 'none')
})

test('4시간째에 멈추고 묻는다, 이어하면 다음은 8시간째', () => {
  const s = { ...initialGuard(T0) }
  const at = stepGuard(s, { nowMs: T0 + 1000, recording: true, level: LOUD, recordedMs: LONG_RECORDING_MS })
  assert.deepEqual(at.action, { type: 'pause', gapMs: 0 })
  assert.equal(at.next.ask?.kind, 'long')
  assert.equal(at.next.nextLongAtMs, LONG_RECORDING_MS * 2)
  const ans = guardAnswered(at.next, T0 + 2000)
  const again = stepGuard(ans, { nowMs: T0 + 3000, recording: true, level: LOUD, recordedMs: LONG_RECORDING_MS + 2000 })
  assert.equal(again.action.type, 'none')
  const noAnswer = stepGuard(at.next, { nowMs: T0 + 1000 + ANSWER_WAIT_MS, recording: false, level: null, recordedMs: LONG_RECORDING_MS })
  assert.deepEqual(noAnswer.action, { type: 'stop', reason: 'long' })
})

test('물음이 무음 알림보다 앞서고 남은 초를 센다', () => {
  const asked = stepGuard(initialGuard(T0), { nowMs: T0 + 3600_000, recording: true, level: QUIET, recordedMs: 0 }).next
  const n = guardNotice(asked, T0 + 3600_000 + 30_000, false)
  assert.deepEqual(n, { kind: 'slept', gapMs: 3600_000, secondsLeft: ANSWER_WAIT_MS / 1000 - 30 })
})

test('세기 계산, 무음은 0 이고 1 을 넘지 않는다', () => {
  assert.equal(rmsLevel(new Uint8Array(512).fill(128)), 0)
  assert.equal(rmsLevel(new Uint8Array(512).fill(255)), 1)
  assert.equal(rmsLevel(new Uint8Array(0)), 0)
})

/*
  배선 — 판정이 맞아도 녹음기가 안 부르면 소용없다 (단위 시험 초록이 곧 불린다는 뜻이 아니다)
*/
const RECORDER = readFileSync(new URL('./use-recorder.ts', import.meta.url), 'utf8')

test('녹음기는 1초 타이머에서 지킴을 돌린다, rAF 가 아니다 (뒤 탭에서도 돈다)', () => {
  assert.match(RECORDER, /setInterval\(\(\) => tickGuardRef\.current\(\), 1000\)/)
  assert.match(RECORDER, /stepGuard\(guardRef\.current, \{[\s\S]{0,200}level: sampleLevel\(\)/)
})

test('잠든 길이를 멈춤 장부와 구간 장부에서 뺀다', () => {
  assert.match(RECORDER, /if \(action\.gapMs > 0\) excludeGap\(action\.gapMs\)/)
  assert.match(RECORDER, /function excludeGap[\s\S]{0,300}pausedTotalMs: clockRef\.current\.pausedTotalMs \+ gapMs[\s\S]{0,100}partPausedMsRef\.current \+= gapMs/)
})

test('회전 타이머가 먼저 돌아도 지킴이 앞선다', () => {
  assert.match(RECORDER, /rotateTimerRef\.current = setTimeout\(\(\) => \{[\s\S]{0,200}tickGuardRef\.current\(\)[\s\S]{0,80}rec\.stop\(\)/)
})

test('저절로 끝낼 때도 사용자 종료와 같은 stop 길을 탄다 (마지막 구간이 올라간다)', () => {
  assert.match(RECORDER, /setEndedBy\(action\.reason\)\s*\n\s*void stop\(\)/)
})

test('멈춘 채로 끝내면 지금 멈춤을 구간 길이에서 뺀다', () => {
  assert.match(RECORDER, /const pausedAt = clockRef\.current\.pausedAtMs\s*\n\s*if \(pausedAt !== null\) partPausedMsRef\.current \+=/)
})

/* 화면 문구 — 사실과 남은 시간만, 사용법 안내나 권유 없음 (사용자 지시 2026-12-06) */
import { countdownText, formatGap, guardEndText, guardNoticeText } from './recording-guard.ts'

test('길이와 남은 시간을 사람 말로', () => {
  assert.equal(formatGap(30 * 3600_000 + 12 * 60_000), '30시간 12분')
  assert.equal(formatGap(4 * 3600_000), '4시간')
  assert.equal(formatGap(20_000), '1분')
  assert.equal(countdownText(65), '1:05 뒤 종료')
})

test('알림과 끝낸 까닭 문구', () => {
  assert.equal(guardNoticeText({ kind: 'slept', gapMs: 30 * 3600_000, secondsLeft: 120 }), '녹음이 30시간 동안 멈춰 있었습니다 · 2:00 뒤 종료')
  assert.equal(guardNoticeText({ kind: 'long', hours: 4, secondsLeft: 90 }), '녹음 4시간째입니다 · 1:30 뒤 종료')
  assert.equal(guardNoticeText({ kind: 'silence', silentMs: 15 * 60_000, secondsLeft: 300 }), '15분째 소리가 없습니다 · 5:00 뒤 종료')
  assert.equal(guardEndText('silence'), '소리가 20분 동안 없어 녹음을 끝냈습니다')
})

test('지킴 문구에 사용법 안내나 권유가 없다', () => {
  const src = readFileSync(new URL('./recording-guard.ts', import.meta.url), 'utf8')
  const strings = src.match(/'[^'\n]*'|`[^`]*`/g) ?? []
  const said = strings.filter((s) => /[가-힣]/.test(s)).join('\n')
  assert.doesNotMatch(said, /주세요|하세요|덮으면|덮지|확인해|마세요|권장/)
})

test('녹음 패널과 상주 바가 지킴 알림을 그린다', () => {
  const panel = readFileSync(new URL('../../components/meeting/RecordingPanel.tsx', import.meta.url), 'utf8')
  const bar = readFileSync(new URL('../../components/meeting/RecordingBar.tsx', import.meta.url), 'utf8')
  for (const src of [panel, bar]) {
    assert.match(src, /guardNoticeText\(/)
    assert.match(src, /KEEP_RECORDING_LABEL/)
  }
  assert.match(panel, /guardEndText\(rec\.endedBy\.reason\)/)
})

test('stop 은 두 번 불려도 한 번만 돈다', () => {
  assert.match(RECORDER, /const stop = useCallback\(async \(\) => \{[\s\S]{0,200}if \(stoppingRef\.current\) return\s*\n\s*stoppingRef\.current = true/)
})

test('멈추지 못했으면 그 자리에서 끝낸다', () => {
  assert.match(RECORDER, /if \(canPause\) pause\(\)[\s\S]{0,120}if \(recorderRef\.current\?\.state !== 'paused'\) \{[\s\S]{0,80}void stop\(\)/)
})

test('끝낸 까닭은 다음 시작을 누르는 즉시 지운다 (마이크 허락 전)', () => {
  assert.match(RECORDER, /const start = useCallback\(async \(\) => \{\s*\n\s*setError\(null\)\s*\n\s*setEndedBy\(null\)/)
})
