// 영수증 판독에 쓸 Gemini 모델을 고른다
//
// 관리자가 AI 탭에서 영수증 판독 모델을 따로 고를 수 있다 (META expense_ocr_model)
// 비워 두면 공통 Gemini 모델(META gemini_model)을 따르고, 그것도 없으면 코드 기본값을 쓴다
// 못 쓰는 모델이면 공통 호출기(lib/ai/gemini-call.ts)가 사슬로 대체한다
// 순수 함수라 DB 를 읽지 않는다, 읽는 쪽은 lib/expense/ocr.ts configuredModel

import { DEFAULT_GEMINI_MODEL } from '../ai/gemini-model.ts'

/** META 의 영수증 판독 모델 칸 이름 */
export const EXPENSE_OCR_MODEL_META = 'expense_ocr_model'

/** 공통 Gemini 모델 칸 이름 (다른 AI 기능이 함께 쓴다) */
export const COMMON_GEMINI_MODEL_META = 'gemini_model'

/** 모델 이름 최대 길이 */
export const MODEL_NAME_MAX_LENGTH = 100

const MODEL_NAME_PATTERN = new RegExp(`^[A-Za-z0-9._/:-]{1,${MODEL_NAME_MAX_LENGTH}}$`)

/** 모델 이름 형식만 받는다: 영숫자와 . - _ / : 만, 1~100자 */
export function isValidModelName(name: string): boolean {
  return MODEL_NAME_PATTERN.test(name)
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
