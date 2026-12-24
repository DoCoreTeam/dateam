// 영수증 판독에 쓸 Gemini 모델을 고른다
//
// 관리자가 AI 탭에서 영수증 판독 모델을 따로 고를 수 있다 (META expense_ocr_model)
// 비워 두면 공통 Gemini 모델(META gemini_model)을 따르고, 그것도 없으면 코드 기본값을 쓴다
// 못 쓰는 모델이면 공통 호출기(lib/ai/gemini-call.ts)가 판독 전용 사슬(lite 먼저, resolveOcrModelChain)로 대체한다
// 순수 함수라 DB 를 읽지 않는다, 읽는 쪽은 lib/expense/ocr.ts configuredModel

import {
  DEFAULT_GEMINI_MODEL, GEMINI_MODEL_FALLBACKS, MODEL_NAME_MAX_LENGTH, isWellFormedModelName, resolveGeminiModelChain, supportsJsonMode,
} from '../ai/gemini-model.ts'

/** META 의 영수증 판독 모델 칸 이름 */
export const EXPENSE_OCR_MODEL_META = 'expense_ocr_model'

/** 공통 Gemini 모델 칸 이름 (다른 AI 기능이 함께 쓴다) */
export const COMMON_GEMINI_MODEL_META = 'gemini_model'

export { MODEL_NAME_MAX_LENGTH }

/** 모델 이름 형식만 받는다: 영숫자와 . - _ / : 만, 1~100자 (규칙은 lib/ai/gemini-model.ts 한 곳) */
export function isValidModelName(name: string): boolean {
  return isWellFormedModelName(name)
}

/**
 * 영수증 판독에 못 쓰는 계열. 음악(Lyria), 받아쓰기, 로봇, 에이전트(Antigravity, computer-use),
 * 음성 생성과 실시간 음성(tts, live, audio), 이미지와 영상 생성(image, imagen, veo), 임베딩.
 * Gemma 와 aqa 는 supportsJsonMode 가 이미 막는다
 */
const NOT_OCR_PATTERNS: readonly RegExp[] = [
  /lyria/i,
  /transcri/i,
  /robotics/i,
  /antigravity/i,
  /computer-use/i,
  /tts/i,
  /live/i,
  /audio/i,
  /image/i,
  /imagen/i,
  /veo/i,
  /embed/i,
]

/** 영수증 판독에 쓸 수 있는 모델인가: JSON 모드를 받는 gemini 계열이고 위 계열이 아니다 */
export function isOcrCapableModel(id: string): boolean {
  const name = (typeof id === 'string' ? id : '').trim().replace(/^models\//i, '')
  if (!/^gemini-/i.test(name)) return false
  if (!supportsJsonMode(name)) return false
  return !NOT_OCR_PATTERNS.some((re) => re.test(name))
}

function cleanString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/** 공통 Gemini 모델, 없으면 코드 기본값 */
export function pickCommonGeminiModel(meta: Readonly<Record<string, unknown>> | null | undefined): string {
  return cleanString(meta?.[COMMON_GEMINI_MODEL_META]) || DEFAULT_GEMINI_MODEL
}

/** 영수증 판독 모델: 따로 고른 값, 없으면 공통 모델, 없으면 기본값 */
export function pickExpenseOcrModel(meta: Readonly<Record<string, unknown>> | null | undefined): string {
  return cleanString(meta?.[EXPENSE_OCR_MODEL_META]) || pickCommonGeminiModel(meta)
}


/**
 * 영수증 판독 전용 예비. 설정 모델이 안 되면 빠른 lite 부터 시도한다 (실측 2026-12-24 운영 키:
 * gemini-3.1-flash-lite 판독 평균 1378ms, 3.5-flash-lite 1614ms, 공통 예비 3.6-flash 는 503 으로 9~39초)
 */
export const OCR_LITE_FALLBACKS: readonly string[] = [
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
]

/** 판독 예비 사슬: lite 먼저, 그 뒤 공통 예비. 중복은 앞의 것만 남긴다 */
export const OCR_FALLBACK_MODELS: readonly string[] = Array.from(new Set([...OCR_LITE_FALLBACKS, ...GEMINI_MODEL_FALLBACKS]))

/** 판독이 시도할 모델 순서. 설정 모델이 이미 lite 면 중복을 뺀다 */
export function resolveOcrModelChain(configured: string | null | undefined): string[] {
  return resolveGeminiModelChain(configured, { requireJson: true, fallbacks: OCR_FALLBACK_MODELS })
}

/**
 * 모델을 이 키로 부를 수 있나: ok 됨, gone 이 키로는 없는 모델, busy 지금 바쁨(한도 과부하 시간 초과 예산 거절),
 * keyRejected 키가 거부됨(모델 탓 아님), unchecked 확인 못 함. 판정은 lib/expense/ocr-model-check.ts
 */
export type OcrModelState = 'ok' | 'gone' | 'busy' | 'keyRejected' | 'unchecked'

export interface OcrModelCheck {
  state: OcrModelState
  /** HTTP 상태, 응답이 없었으면 null */
  status: number | null
}

/** 설정 화면 카드가 보일 판독 모델 상태 (lib/expense/ocr.ts readOcrModelHealth) */
export type OcrModelHealth =
  | { state: 'ok'; model: string }
  /** 지금 키로 못 부른다, servingModel 이 대신 판독한다 */
  | { state: 'down'; model: string; servingModel: string; status: number | null }
  | { state: 'keyRejected'; model: string }
  /** 바쁘거나 예산에 걸리거나 키가 없어 확인 못 함 */
  | { state: 'unchecked'; model: string }

/**
 * 설정 모델을 못 부를 때 실제로 판독할 모델. 확인 결과가 ok 인 첫 예비,
 * 없으면 아직 확인 안 한 첫 예비, 그것도 없으면 사슬 첫 lite
 */
export function pickOcrServingModel(
  configured: string,
  checks: ReadonlyMap<string, OcrModelState>,
): string {
  const rest = resolveOcrModelChain(configured).filter((m) => m !== configured.trim())
  return rest.find((m) => checks.get(m) === 'ok')
    ?? rest.find((m) => !checks.has(m))
    ?? rest[0]
    ?? OCR_LITE_FALLBACKS[0]
}
