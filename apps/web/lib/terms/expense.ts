/**
 * 영수증 정산의 말 — SSOT (P0191)
 *
 * DARA 화면의 칸 이름을 그대로 가져왔다. 정산서 엑셀 머리글과 같은 말이어야
 * 사용자가 화면에서 본 칸을 엑셀에서 같은 이름으로 찾는다. 엑셀 머리글은 lib/expense/excel.ts 가 따로 든다
 * (회계 양식이라 화면 말과 묶어 바꾸지 않는다).
 */

/** 화면 이름. 사이드바와 제목이 같은 상수를 읽는다 */
export const EXPENSE_SCREEN = {
  root: '영수증 정산',
  dashboard: '정산 현황',
  upload: '영수증 올리기',
  receipts: '영수증 목록',
} as const

/** 칸 이름 */
export const EXPENSE_FIELD = {
  useDate: '사용일시',
  vendorName: '업체명',
  businessNumber: '사업자등록번호',
  totalAmount: '총액',
  vat: '부가세',
  serviceCharge: '봉사료',
  supplyAmount: '공급가액',
  cardType: '카드 구분',
  cardNumber: '카드번호',
  expenseDetail: '지출내역',
  attendees: '참석자 및 회사',
  nationalProject: '국책사업비 집행여부',
  filename: '파일명',
  userName: '사용자',
  image: '이미지',
  receiptCount: '영수증',
  createdAt: '만든 날',
} as const

/** 카드 구분 두 값. 저장값과 같은 글자다 */
export const EXPENSE_CARD_TYPES = ['법인카드', '개인카드'] as const

/** 국책사업비 기본값 */
export const EXPENSE_NO_NATIONAL_PROJECT = '해당사안없음'
