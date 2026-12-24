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

/** 화면 제목 아래 설명. 처음 온 사람이 이 화면에서 무엇을 하는지 안다 */
export const EXPENSE_SCREEN_DESC = {
  dashboard: '이번 달 영수증과 최근 정산서를 봅니다. 지난 정산서의 엑셀과 ZIP 을 다시 받을 수 있습니다.',
  upload: '영수증 사진이나 PDF 를 올리면 AI 가 읽습니다. 읽은 내용을 확인하고 정산서를 만듭니다.',
  receipts: '올린 영수증을 찾고 고치고 지웁니다. 고른 영수증으로 정산서를 다시 받습니다.',
} as const

/** 화면 이동 탭의 한 줄 설명 */
export const EXPENSE_TAB_SUB = {
  dashboard: '요약과 최근 정산서',
  upload: 'AI 로 읽고 정산서 만들기',
  receipts: '찾기, 고치기, 다시 받기',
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
  createdAt: '정산일',
} as const

/** 카드 구분 두 값. 저장값과 같은 글자다 */
export const EXPENSE_CARD_TYPES = ['법인카드', '개인카드'] as const

/** 저장한 영수증으로 정산서를 만드는 사이 고른 영수증이 바뀌었을 때의 말. 지워진 것과 이미 정산된 것을 가른다 */
export const EXPENSE_ATTACH_MSG = {
  missingReceipt: (n: number): string => `고른 영수증 ${n}건이 그사이 지워졌습니다. 목록을 새로 읽고 다시 골라 주세요.`,
  changedReceipt: '고른 영수증이 그사이 바뀌었습니다. 목록을 새로 읽고 다시 골라 주세요.',
  settleIncomplete: '정산서가 일부만 만들어졌습니다. 정산 현황에서 방금 만든 정산서를 확인하고, 영수증이 빠졌으면 관리자에게 알려 주세요.',
  renameIncomplete: '정산서를 만들지 못했고 영수증 일부의 파일명이 바뀐 채 남았습니다. 영수증 목록에서 파일명을 확인한 뒤 다시 만들어 주세요.',
} as const

/** 국책사업비 기본값 */
export const EXPENSE_NO_NATIONAL_PROJECT = '해당사안없음'

/** AI 판독 실패의 말 (lib/expense/ocr-parse.ts ocrFailureMessage 가 고른다). 내부 구조와 HTTP 번호를 싣지 않는다 */
export const EXPENSE_OCR_MSG = {
  badInput: '파일을 읽을 수 없습니다. 파일이 깨지지 않았는지 보고 다시 찍거나 다른 파일로 올려 주세요.',
  blocked: (why: string): string => `AI 가 이 파일을 읽지 않았습니다 (${why}). 영수증만 보이게 다시 찍어 올려 주세요.`,
  empty: '영수증에서 읽은 내용이 없습니다. 영수증 전체가 밝게 보이게 다시 찍어 올리거나 다시 읽기를 눌러 주세요.',
  auth: 'AI 키가 거부됐습니다. 관리자 설정의 AI 키를 확인해 주세요.',
  quota: 'AI 요청 한도를 넘었습니다. 1~2분 뒤 다시 시도하고, 계속되면 관리자 설정의 AI 키와 결제 등급을 확인해 주세요.',
  noModel: '설정된 AI 모델을 쓸 수 없습니다. 관리자 설정의 AI 모델을 확인해 주세요.',
  timeout: '영수증을 읽는 데 시간이 너무 걸렸습니다. 잠시 뒤 다시 시도해 주세요.',
  badJson: 'AI 가 영수증 내용을 형식에 맞게 돌려주지 않았습니다. 다시 시도하거나 관리자 설정의 AI 모델을 확인해 주세요.',
  other: 'AI 가 영수증을 읽지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
} as const

/** 차단 사유 코드를 사람이 읽는 말로. 모르는 코드는 other */
export const EXPENSE_OCR_BLOCK_REASON: Readonly<Record<string, string>> = {
  SAFETY: '안전 기준에 걸림',
  IMAGE_SAFETY: '이미지 안전 기준에 걸림',
  PROHIBITED_CONTENT: '금지된 내용으로 판단함',
  BLOCKLIST: '금지어가 들어 있음',
  SPII: '민감한 개인정보가 들어 있음',
  RECITATION: '저작물 인용으로 판단함',
  other: '공급자 기준에 걸림',
}

/** 관리자 설정 AI 탭의 영수증 판독 모델 카드 */
export const EXPENSE_OCR_MODEL_TERMS = {
  description: '영수증을 읽을 때 쓸 Gemini 모델을 따로 정합니다. 다른 AI 기능의 모델은 바뀌지 않습니다.',
  followCommon: (model: string): string => `공통 모델 따름 (지금: ${model})`,
  needKey: 'Gemini API 키가 없어 모델 목록을 받을 수 없습니다. 위 Gemini 카드에서 키를 먼저 저장해 주세요.',
  note: '비워 두면 공통 Gemini 모델을 따릅니다. 가벼운 모델일수록 판독이 빠릅니다.',
  save: '저장',
  saving: '저장 중',
  saved: '저장했습니다',
  saveFailed: '저장하지 못했습니다',
  invalidName: '모델 이름은 영문, 숫자와 . - _ / : 만 100자까지 쓸 수 있습니다',
  notOcrModel: '영수증 판독에 쓸 수 없는 모델입니다. 글과 이미지를 읽는 Gemini 모델을 골라 주세요',
  /** 저장 전 확인 호출에서 이 키로 그 모델이 없다고 답했을 때 (404 400 403) */
  unreachable: (status: number | null): string =>
    `이 모델은 지금 키로 부를 수 없습니다${status ? `(${status})` : ''}. 다른 모델을 골라 주세요`,
  /** 저장은 했지만 확인 호출이 한도, 과부하, 시간 초과에 걸렸을 때 */
  savedButBusy: '저장했습니다. 이 모델은 지금 바빠서 확인하지 못했습니다. 판독이 느리면 다른 모델을 골라 주세요',
  /** 저장은 했지만 확인 호출을 못 했을 때 (키 없음, 알 수 없는 응답) */
  savedUnchecked: '저장했습니다. 지금 키로 이 모델을 확인하지 못했습니다. 위 Gemini 카드의 키를 확인해 주세요',
  /** 확인 호출에서 키가 거부됐을 때 (모델 탓이 아니다) */
  keyRejected: 'Gemini 키가 거부됐습니다. 위 Gemini 카드에서 키를 확인해 주세요',
  /** 저장은 했지만 확인 호출에서 키가 거부됐을 때 */
  savedKeyRejected: '저장했습니다. 다만 Gemini 키가 거부됐습니다. 위 Gemini 카드에서 키를 확인해 주세요',
  /** 카드가 판독 모델을 확인하는 동안 */
  checking: '판독 모델을 지금 키로 부를 수 있는지 확인하는 중입니다',
  /** 바쁘거나 한도에 걸려 확인을 못 했을 때 */
  checkUnavailable: '지금은 판독 모델을 확인하지 못했습니다. 잠시 뒤 다시 열어 주세요',
  /** 설정 페이지가 저장된 판독 모델을 못 부른다고 확인했을 때 */
  savedModelDown: (model: string, serving: string): string =>
    `저장된 모델 ${model} 를 부를 수 없어 지금은 ${serving} 로 판독합니다. 「공통 모델 따름」을 누르거나 다른 모델을 다시 골라 주세요`,
  /** 따로 고른 모델이 없고 공통 모델을 못 부를 때 */
  commonModelDown: (model: string, serving: string): string =>
    `공통 모델 ${model} 를 부를 수 없어 지금은 ${serving} 로 판독합니다. 위에서 다른 모델을 골라 주세요`,
} as const
