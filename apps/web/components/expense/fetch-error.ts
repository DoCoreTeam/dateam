/**
 * 영수증 정산 화면의 오류 글 (공용 하나)
 *
 * 요청이 네트워크 단계에서 실패하면 fetch 가 TypeError 를 던지고 그 원문(「Failed to fetch」, Safari 「Load failed」)이
 * 그대로 화면에 나왔다. 서버가 준 문장은 사용자가 할 일을 말하므로 그대로 두고, 연결 실패는 용어집 문구로 바꾼다.
 * 사용자가 취소한 요청(AbortError)은 알릴 것이 없다.
 */
import { EXPENSE_LIST } from '../../lib/terms/expense-list.ts'

/** 브라우저마다 다른 연결 실패 원문 (Chrome, Firefox, Safari, Node) */
const NETWORK_MESSAGES: readonly RegExp[] = [/failed to fetch/i, /networkerror/i, /load failed/i, /fetch failed/i, /network request failed/i]

export function isAbortError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError'
}

export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError && NETWORK_MESSAGES.some((re) => re.test(e.message))
}

/**
 * 동작이 실패했을 때 보일 글. 취소면 null(보이지 않는다), 연결 실패면 용어집 문구,
 * 서버가 준 문장(api.ts 가 Error 로 싣는다)은 그대로, 코드 결함(그 밖의 TypeError)이나 모르는 값은 fallback
 */
export function errorText(e: unknown, fallback: string): string | null {
  if (isAbortError(e)) return null
  if (isNetworkError(e)) return EXPENSE_LIST.networkFail(fallback)
  if (e instanceof TypeError) return fallback
  if (e instanceof Error && e.message) return e.message
  return fallback
}

/** 불러오기 실패 판(ListSurface, ErrorState): 머리 문장과 덧붙일 서버 문장. 연결 실패와 코드 결함의 원문은 싣지 않는다 */
export function loadErrorView(e: unknown, fallback: string): { message: string; code?: string } {
  if (isNetworkError(e)) return { message: EXPENSE_LIST.networkFail(fallback) }
  if (e instanceof Error && !(e instanceof TypeError) && !isAbortError(e) && e.message) return { message: fallback, code: e.message }
  return { message: fallback }
}
