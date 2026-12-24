// 영수증 판독 모델을 지금 키로 부를 수 있는지 확인하는 규칙 (서버 전용 쓰임새, 화면은 lib/expense/ocr-model.ts 의 형만 읽는다)
//
// 확인 호출 자체는 lib/expense/ocr.ts 가 공통 관문(beginGuardedCall, 예산 예약과 원장 한 줄)을 지나 보낸다.
// 여기는 판정과 기억만 맡아 시험으로 잰다. 응답 본문은 판정에만 쓰고 결과에도 로그에도 싣지 않는다

import { createHash } from 'node:crypto'
import {
  isModelDeadForKey, isModelGoneMessage, markModelDeadForKey, rememberBounded as rememberBoundedIn,
} from '../ai/gemini-call.ts'
import {
  isValidModelName, pickOcrServingModel, resolveOcrModelChain, OCR_LITE_FALLBACKS,
  type OcrModelCheck, type OcrModelHealth, type OcrModelState,
} from './ocr-model.ts'

/** 확인 호출 한 번의 시간 상한 */
export const OCR_MODEL_CHECK_TIMEOUT_MS = 8_000

/** 확인 결과를 기억하는 시간 (인스턴스 사이에도 system_settings 로 나눈다) */
export const OCR_MODEL_CHECK_TTL_MS = 5 * 60_000

/** 인스턴스 메모리 기억의 상한. 넘으면 가장 오래된 것부터 버린다 */
export const OCR_MODEL_CHECK_CACHE_MAX = 32

/** 확인 결과를 나누는 system_settings 칸 */
export const OCR_MODEL_CHECK_SETTING = 'expense_ocr_model_check'

/** 확인 호출의 말. 개인정보가 없다 */
export const OCR_MODEL_CHECK_PROMPT = 'Return {"ok":true} as JSON.'

/** 확인 호출 본문: JSON 모드로 아주 짧게 */
export const OCR_MODEL_CHECK_BODY = {
  contents: [{ role: 'user', parts: [{ text: OCR_MODEL_CHECK_PROMPT }] }],
  generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 32, temperature: 0 },
} as const

/** 키 거부를 뜻하는 공급자 표시 (error.status 또는 details 의 reason) */
const KEY_REJECTED_MARKS = ['API_KEY_INVALID', 'PERMISSION_DENIED', 'UNAUTHENTICATED', 'API_KEY_SERVICE_BLOCKED']

function errorFields(body: string): { status: string; message: string; raw: string } {
  try {
    const e = (JSON.parse(body) as { error?: { status?: unknown; message?: unknown } } | null)?.error
    return {
      status: typeof e?.status === 'string' ? e.status : '',
      message: typeof e?.message === 'string' ? e.message : '',
      raw: body,
    }
  } catch {
    return { status: '', message: body, raw: body }
  }
}

/**
 * 응답을 판정으로. 본문은 여기서만 읽는다.
 * - gone: 404, 또는 400 403 중 error.status 가 NOT_FOUND 이거나 모델 이름이 든 모델 없음 문구
 * - keyRejected: 401, 또는 400 403 중 키 거부 표시
 * - busy: 429 와 5xx (기다리면 풀린다)
 * - 그 밖의 400 403 은 unchecked (요청 쪽 사정일 수 있어 모델 탓으로 단정하지 않는다)
 */
export function classifyOcrModelResponse(status: number, body: string, model: string): OcrModelState {
  if (status >= 200 && status < 300) return 'ok'
  if (status === 404) return 'gone'
  if (status === 429 || status >= 500) return 'busy'
  if (status === 401) return 'keyRejected'
  if (status === 400 || status === 403) {
    const e = errorFields(body)
    if (e.status === 'NOT_FOUND' || isModelGoneMessage(e.message, model)) return 'gone'
    if (KEY_REJECTED_MARKS.some((m) => e.status === m || e.raw.includes(m))) return 'keyRejected'
  }
  return 'unchecked'
}

/** 확인 호출을 보내는 자리. 키는 부르는 쪽이 쥐고 있고 이 모듈은 모른다 */
export type OcrModelSend = (model: string, body: unknown, signal: AbortSignal) => Promise<{ status: number; text(): Promise<string> }>

/**
 * 그 모델에 짧은 JSON 호출을 한 번 한다. 응답 본문은 돌려주지도 남기지도 않는다.
 * 시간 초과와 네트워크 오류는 busy 다 (모델이 없다는 증거가 아니다)
 */
export async function probeOcrModel(
  send: OcrModelSend,
  model: string,
  deps: { timeoutMs?: number } = {},
): Promise<OcrModelCheck> {
  const name = model.trim().replace(/^models\//i, '')
  if (!isValidModelName(name)) return { state: 'unchecked', status: null }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? OCR_MODEL_CHECK_TIMEOUT_MS)
  try {
    const res = await send(name, OCR_MODEL_CHECK_BODY, controller.signal)
    const body = await res.text().catch(() => '')
    return { state: classifyOcrModelResponse(res.status, body, name), status: res.status }
  } catch {
    return { state: 'busy', status: null }
  } finally {
    clearTimeout(timer)
  }
}

/** 기억과 원장에 쓰는 키 식별자. 키 자체도 조각도 아닌 해시 앞 8 글자다 */
export function keyIdOf(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 8)
}

/** 키 묶음의 식별자. 키 순서(쉬는 키에 따라 바뀐다)가 아니라 묶음에 든 키 id 들로 정한다 */
export function poolIdOf(keyIds: readonly string[]): string {
  return keyIdOf([...keyIds].sort().join(','))
}

/** 상한이 있는 기억에 넣는다. 넘치면 가장 먼저 넣은 것부터 버린다 */
export function rememberBounded<V>(map: Map<string, V>, key: string, value: V, max: number = OCR_MODEL_CHECK_CACHE_MAX): void {
  rememberBoundedIn(map, key, value, max)
}

/** 저장할 때 새로 확인(fresh)하는 횟수의 관리자별 분당 상한. 넘으면 기억과 공유 기록을 다시 쓴다 */
export const OCR_FRESH_CHECKS_PER_MINUTE = 6
const FRESH_WINDOW_MS = 60_000

/**
 * 이 관리자가 지금 새로 확인해도 되나. 되면 그 시각을 적는다 (지난 1분 안의 기록만 센다).
 * 저장 단추를 연타해 확인 호출(돈이 드는 실호출)을 쏟아붓지 못하게 한다
 */
export function takeFreshCheckSlot(log: Map<string, number[]>, actorId: string | null, now: number = Date.now()): boolean {
  const who = actorId ?? 'unknown'
  const recent = (log.get(who) ?? []).filter((t) => now - t < FRESH_WINDOW_MS)
  if (recent.length >= OCR_FRESH_CHECKS_PER_MINUTE) {
    rememberBounded(log, who, recent)
    return false
  }
  rememberBounded(log, who, [...recent, now])
  return true
}

/** 인스턴스 사이에 나누는 확인 기록 */
export interface OcrModelCheckRecord {
  model: string
  keyId: string
  at: number
  health: OcrModelHealth
}

/** 저장된 기록을 읽는다. 모양이 틀리면 null */
export function parseCheckRecord(raw: unknown): OcrModelCheckRecord | null {
  try {
    const v = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Partial<OcrModelCheckRecord> | null
    if (!v || typeof v.model !== 'string' || typeof v.keyId !== 'string' || typeof v.at !== 'number') return null
    const h = v.health as OcrModelHealth | undefined
    if (!h || typeof h.model !== 'string' || !['ok', 'down', 'keyRejected', 'unchecked'].includes(h.state)) return null
    return { model: v.model, keyId: v.keyId, at: v.at, health: h }
  } catch {
    return null
  }
}

/** 이 기록을 지금 그대로 써도 되나: 같은 모델, 같은 키, 5분 안 */
export function isFreshCheckRecord(rec: OcrModelCheckRecord | null, model: string, keyId: string, now: number = Date.now()): boolean {
  return !!rec && rec.model === model && rec.keyId === keyId && now - rec.at >= 0 && now - rec.at < OCR_MODEL_CHECK_TTL_MS
}

/** 여러 키의 답을 하나로 모을 때의 순서: 되는 키가 하나라도 있으면 된다, 그다음 바쁨, 확인 못 함, 없음, 키 거절 */
const ACROSS_KEYS_RANK: Record<OcrModelState, number> = { ok: 4, busy: 3, unchecked: 2, gone: 1, keyRejected: 0 }

/**
 * 판독 호출(lib/ai/gemini-call.ts)과 **같은 규칙, 같은 키 순서**로 그 모델을 부를 수 있는지 본다.
 * 호출은 한 키가 모델 없음(404)이면 그 (모델, 키)를 기억하고 같은 모델을 다음 키로 부른다. 그래서 여기도
 * 키 순서대로 묻고, 되는 키를 찾으면 멈춘다. 모델 없음 기억은 호출기와 같은 자리에 남겨 실제 판독이 그 키를 건너뛴다.
 * 결과는 키 하나의 사정이 아니라 키 전체의 사정이다 (첫 키가 쉬는 중이라 바뀌어도 답이 같다)
 */
export async function checkModelAcrossKeys<K extends { id: string }>(
  keys: readonly K[],
  model: string,
  probe: (key: K, model: string) => Promise<OcrModelCheck>,
): Promise<OcrModelCheck> {
  let best: OcrModelCheck | null = null
  for (const key of keys) {
    // 이미 그 키에 없다고 기억된 것은 다시 부르지 않는다 (호출기도 건너뛴다)
    const r: OcrModelCheck = isModelDeadForKey(model, key.id) ? { state: 'gone', status: 404 } : await probe(key, model)
    if (r.state === 'ok') return r
    if (r.state === 'gone') markModelDeadForKey(model, key.id)
    if (!best || ACROSS_KEYS_RANK[r.state] > ACROSS_KEYS_RANK[best.state]) best = r
  }
  return best ?? { state: 'unchecked', status: null }
}

/**
 * 판독 모델 상태를 정한다. 못 부르면 lite 예비를 차례로 확인해 먼저 될 모델을 고른다 (되는 것을 찾으면 멈춘다)
 */
export async function decideOcrModelHealth(
  model: string,
  check: (model: string) => Promise<OcrModelCheck>,
): Promise<OcrModelHealth> {
  const own = await check(model)
  if (own.state === 'ok') return { state: 'ok', model }
  if (own.state === 'keyRejected') return { state: 'keyRejected', model }
  if (own.state !== 'gone') return { state: 'unchecked', model }
  const checks = new Map<string, OcrModelState>([[model, own.state]])
  const candidates = resolveOcrModelChain(model).filter((m) => m !== model).slice(0, OCR_LITE_FALLBACKS.length)
  for (const m of candidates) {
    const r = await check(m)
    checks.set(m, r.state)
    if (r.state === 'ok') break
  }
  return { state: 'down', model, servingModel: pickOcrServingModel(model, checks), status: own.status }
}
