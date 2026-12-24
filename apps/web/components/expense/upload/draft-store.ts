/**
 * 영수증 검토 초안을 브라우저에 두는 자리의 이름과 비우기
 *
 * 검토하던 내용은 localStorage 의 「expense_ocr_draft:사용자id」 에 24시간 남는다 (useUploadFlow).
 * 로그아웃 때 이것을 지우지 않으면 같은 PC 에서 다시 로그인했을 때 앞사람의 판독 결과가 되살아난다.
 * 로그아웃 단추(SidebarProfile)가 부르므로 이 파일은 아무것도 import 하지 않는다
 */

/** 초안 키의 머리. 사용자별 키는 「머리:사용자id」, 사용자 구분이 없던 옛 키는 머리 그대로다 */
export const DRAFT_KEY = 'expense_ocr_draft'

/** 이 키가 영수증 검토 초안인지 (옛 키와 사용자별 키 모두) */
export function isDraftKey(key: string | null): boolean {
  return key === DRAFT_KEY || Boolean(key?.startsWith(`${DRAFT_KEY}:`))
}

/** 저장소에서 초안 키를 전부 지운다. 지운 키를 돌려준다 */
export function clearDraftsIn(storage: Pick<Storage, 'length' | 'key' | 'removeItem'>): string[] {
  const keys: string[] = []
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i)
    if (key && isDraftKey(key)) keys.push(key)
  }
  for (const key of keys) storage.removeItem(key)
  return keys
}

/** 로그아웃 때: 이 브라우저의 영수증 검토 초안을 전부 지운다 */
export function clearUploadDrafts(): void {
  try { clearDraftsIn(window.localStorage) } catch { /* 저장소를 못 쓰는 창이면 지울 것도 없다 */ }
}
