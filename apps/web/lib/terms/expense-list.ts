/**
 * 영수증 정산 화면(정산 현황, 영수증 목록)의 말 (P0191)
 *
 * 칸 이름과 화면 이름은 lib/terms/expense.ts 에 있다. 여기는 두 화면에만 쓰는 단추, 안내, 빈 상태 말이다.
 */

export const EXPENSE_TABS_LABEL = '영수증 정산 화면'

export const EXPENSE_DASHBOARD = {
  monthSection: '영수증 현황',
  monthCount: '이번 달 영수증',
  monthAmount: '이번 달 지출 금액',
  total: '전체 기간',
  corp: '법인카드 (전체 기간)',
  pers: '개인카드 (전체 기간)',
  recentSection: '최근 정산 내역',
  seeAll: '영수증 목록 보기',
  detail: '내역',
  receipts: '영수증',
  redownload: '다시 받기',
  excelAgain: '엑셀 다시 받기',
  zipAgain: 'ZIP(영수증 포함) 다시 받기',
  emptyTitle: '정산 내역이 없습니다',
  emptyDesc: '영수증을 올려 정산서를 만들면 여기에 쌓입니다',
  statsError: '정산 현황을 불러오지 못했습니다.',
  listError: '정산 내역을 불러오지 못했습니다.',
  noDetail: '지출내역 없음',
} as const

export const EXPENSE_LIST = {
  tabAll: '전체',
  search: '업체명, 사용자, 파일명 검색',
  periodFrom: '기간 시작',
  periodTo: '기간 끝',
  period: '사용일 기간',
  resetFilters: '조건 초기화',
  refresh: '새로고침',
  review: '리뷰 모드',
  reviewSelected: '선택 리뷰',
  reviewHint: '보이는 영수증을 하나씩 넘기며 지출내역, 참석자, 국책을 채웁니다',
  reviewSelectedHint: '고른 영수증만 하나씩 넘기며 지출내역, 참석자, 국책을 채웁니다',
  excelSelected: '선택 엑셀 받기',
  zipSelected: '선택 ZIP 받기',
  deleteSelected: '선택 삭제',
  edit: '수정',
  remove: '삭제',
  excel: '정산서 엑셀 받기',
  zip: '정산서 ZIP 받기',
  noSettlement: '아직 정산서로 만들지 않은 영수증이라 받을 정산서가 없습니다',
  emptyTitle: '영수증 내역이 없습니다',
  emptyFiltered: '조건에 맞는 영수증이 없습니다',
  emptyDesc: '영수증을 올려 정산서를 만들면 영수증이 여기에 쌓입니다',
  loadError: '영수증 목록을 불러오지 못했습니다.',
  deleteConfirm: '이 영수증을 삭제할까요?',
  deleteBody: '정산서에서도 빠집니다. 마지막 영수증이면 그 정산 내역도 함께 지워집니다.',
  bulkDeleteConfirm: (n: number) => `영수증 ${n}건을 삭제할까요?`,
  bulkDeleteFail: '삭제하지 못했습니다.',
  bulkDeleteDone: (ok: number) => `${ok}건을 삭제했습니다`,
  downloadFail: '내려받지 못했습니다.',
  missingImages: (n: number) => `받았습니다. 원본 이미지를 찾지 못한 영수증 ${n}건은 묶음에 빠졌거나 빈 파일로 들어갔습니다.`,
  saveFail: '저장하지 못했습니다.',
  saved: '저장했습니다',
  deleted: '삭제했습니다',
} as const

export const EXPENSE_EDIT = {
  title: (name: string) => `영수증 수정: ${name}`,
  cardNumberHint: '마지막 4자리 또는 전체',
  useDateHint: 'YYYY.MM.DD.HH:mm:ss',
  serviceHint: '영수증에 없으면 0',
  supplyHint: '총액에서 부가세와 봉사료를 뺀 값',
  detailHint: '팀 회식, 거래처 미팅 등',
  attendeesHint: '홍길동(자사), 김철수(ABC회사)',
  save: '저장',
  cancel: '취소',
  saving: '저장 중',
  useDateInvalid: '사용일시는 YYYY.MM.DD 로 시작해야 합니다',
} as const

export const EXPENSE_REVIEW = {
  title: '리뷰 모드',
  next: '저장 후 다음',
  finish: '완료',
  prev: '이전',
  shortcut: '⌘/Ctrl+Enter',
  imageZoom: '누르면 크게 보기',
  imageFit: '누르면 전체 보기',
  imageClose: '이미지 닫기 (Esc)',
  imageLoading: '영수증을 불러오는 중입니다',
  imageDownload: '파일로 받기',
  imageOpen: '이미지 보기',
  noImage: '이 영수증에는 저장된 이미지가 없습니다',
  imageError: '이미지를 불러오지 못했습니다',
  escCloseImage: 'Esc: 이미지 닫기',
  escEndReview: 'Esc: 리뷰 끝내기',
  detailTabHint: 'Tab 으로 다음 칸',
  imageAlt: (name: string) => `${name} 영수증 이미지`,
  pdfTitle: (name: string) => `${name} 영수증 PDF`,
} as const
