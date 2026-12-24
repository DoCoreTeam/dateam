/**
 * 영수증 올리기 화면의 말 (P0191 I07a)
 *
 * 칸 이름과 화면 이름은 lib/terms/expense.ts 가 든다. 여기는 올리기 흐름에만 나오는 말이다.
 * DARA 의 OCR 업로드 화면 문구를 옮기되 이 제품의 말(다시 시도, 내보내기, 진행 표기)로 맞췄다.
 * 서버 사정(실행기 창, 로그 경로, API 키 설정)을 말하던 문구는 사용자가 할 수 있는 일로 바꿨다.
 */
import { ACTION, progress } from './action.ts'

/** 단계 표시줄 */
export const UPLOAD_STEPS = {
  upload: '업로드',
  review: 'OCR 검토',
  done: '완료',
} as const

export const UPLOAD_ZONE = {
  cardTitle: '영수증 파일',
  prompt: '파일을 끌어다 놓거나 눌러서 고르세요',
  accepts: 'PNG, JPG, PDF, 휴대폰 사진(WEBP, HEIC), 한 파일 15MB까지, 여러 파일',
  over: '여기에 놓으세요',
  rejectedType: 'PNG, JPG, PDF, WEBP, HEIC만 허용됩니다.',
  rejectedSize: '파일 크기가 15MB를 초과합니다.',
  selectedHead: (n: number) => `선택된 파일 (${n})`,
  addMore: '+ 파일 추가',
  removeFile: (name: string) => `${name} 빼기`,
} as const

/** 올리기 전에 바꾸거나 줄이다 실패했을 때 (서버 요청 본문 상한 4MB, HEIC 는 JPG 로 바꿈) */
export const UPLOAD_LIMIT = {
  shrinkFailed: '사진을 4MB 아래로 줄이지 못했습니다. 더 작은 사진으로 다시 올려 주세요.',
  heicFailed: 'HEIC 사진을 JPG 로 바꾸지 못했습니다. 휴대폰에서 JPG 로 저장해 다시 올려 주세요.',
  pdfFailed: 'PDF 를 그림으로 바꾸지 못했습니다. 4MB 아래 PDF 나 사진으로 다시 올려 주세요.',
  pdfTooManyPages: (max: number) => `4MB 넘는 PDF 는 ${max}쪽까지 올릴 수 있습니다. 영수증 쪽만 나눠 올려 주세요.`,
  pdfShrinkFailed: 'PDF 를 4MB 아래 그림으로 줄이지 못했습니다. 쪽을 나눠 다시 올려 주세요.',
} as const

export const UPLOAD_BAR = {
  selected: (n: number) => `${n}개 파일 선택됨`,
  totalSize: (mb: string) => `총 ${mb}MB`,
  reset: '초기화',
  start: 'OCR 처리 시작',
  startWithCount: (n: number) => `OCR 처리 시작 (${n}개 파일)`,
  noFiles: '먼저 영수증 파일을 올려 주세요.',
} as const

export const SCAN_PROGRESS = {
  title: 'OCR 처리 중',
  preparing: '준비 중…',
  count: (done: number, total: number) => `${done} / ${total}개`,
  done: '완료',
  pending: '대기',
  error: '오류',
  analyzing: '분석 중',
  /** AI 분당 한도가 풀리기를 기다리는 줄과 머리 (I04f). 0초가 되면 다시 보내는 중 */
  waiting: (sec: number) => (sec > 0 ? `AI 분당 한도 때문에 ${sec}초 기다리는 중` : '다시 보내는 중'),
  cancel: ACTION.cancel,
} as const

/** 한 장의 OCR 이 실패한 사유. 서버가 준 사유가 있으면 그것을 먼저 쓴다 */
export const SCAN_ERROR = {
  timeout: (sec: number) => `시간 초과(${sec}초), AI 응답이 늦습니다. 다시 시도해 주세요.`,
  network: '서버에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도해 주세요.',
  tooLarge: '파일 크기 15MB 초과',
  unauthorized: '로그인이 만료되었습니다. 새로고침 후 다시 시도해 주세요.',
  forbidden: '영수증 정산을 쓸 권한이 없습니다. 관리자에게 요청해 주세요.',
  // 상태 번호는 사용자가 할 수 있는 일을 바꾸지 않아 화면에 싣지 않는다 (부르는 쪽 모양은 그대로 둔다)
  server: (_status: number) => '서버가 영수증을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  other: (_status: number) => '영수증을 처리하지 못했습니다. 다시 시도해 주세요.',
  allFailed: 'OCR 처리 중 오류가 발생했습니다. 계속되면 관리자에게 AI 설정 확인을 요청해 주세요.',
} as const

export const REVIEW = {
  title: 'OCR 결과 검토',
  hint: '행을 누르면 원본이 뜨고 카드, 지출내역, 참석자를 고칠 수 있습니다.',
  addToggle: '파일 추가',
  addClose: ACTION.close,
  addTitle: '추가 파일 OCR 처리',
  addRun: (n: number) => `${n}개 파일 OCR 추가 처리`,
  addProgress: (done: number, total: number) => `${done} / ${total}개 처리 중`,
  addDone: (n: number) => `${n}개 파일 추가 완료`,
  summaryHead: (sel: number, ok: number) => `OCR 완료, ${sel}/${ok}개 선택`,
  summaryTotal: '총액',
  summarySelected: (n: number) => `선택 영수증 ${n}장`,
  summaryBreakdown: (supply: string, vat: string) => `공급가액 ${supply} + 부가세 ${vat}`,
  summaryService: (svc: string) => ` + 봉사료 ${svc}`,
  dupBanner: (n: number) => `중복 영수증 ${n}건을 자동으로 제외했습니다`,
  dupInclude: '그래도 포함',
  dupSaved: (file: string) => `${file}: 이미 저장된 영수증입니다`,
  dupSame: (file: string, dup: string) => `${file}: ${dup}와(과) 동일`,
  dupMore: (k: number) => `외 ${k}건`,
  failBanner: (n: number) => `처리 실패 ${n}건`,
  failRetry: `실패 항목 ${ACTION.retry}`,
  failRetrying: progress(ACTION.retry),
  failNoSource: '원본 파일이 이 창에 없어 다시 올려야 합니다',
  failLine: (file: string, err: string) => `${file}: ${err}`,
  retryDone: (n: number) => `${n}개 항목 다시 처리 완료`,
  retryAllFailed: '다시 시도했지만 모든 항목이 또 실패했습니다.',
  retryError: `OCR ${ACTION.retry} 중 오류가 발생했습니다.`,
  emptyTitle: '검토할 영수증이 없습니다',
  emptyDesc: '실패한 항목을 다시 시도하거나 파일을 추가하세요.',
  colDate: '날짜',
  badgeDup: '중복',
  badgeEstimated: '추산',
  badgeEstimatedHint: '영수증에 부가세가 없어 총액의 11분의 1로 계산했습니다',
  badgeFilled: '입력됨',
  noImage: '원본 이미지가 없습니다. 파일을 다시 올리면 보입니다.',
  pdfThumb: 'PDF',
  totalRow: (n: number) => `합계 (${n}건)`,
  reset: '초기화',
  back: '이전으로',
  create: (n: number) => `정산서 생성 (${n}건)`,
  creating: progress('정산서 생성'),
  /** 정산서를 만들지 않고 영수증만 저장한다, 목록에 「정산서 미생성」으로 남는다 */
  save: (n: number) => `정산서 없이 저장 (${n}건)`,
  saving: progress('저장'),
  saveHint: '정산서는 나중에 영수증 목록에서 골라 만들 수 있습니다',
  rowSelect: (name: string) => `${name} 선택`,
  /** 검토 머리의 지출내역 작성 진행. 정산서는 골라진 줄의 지출내역이 다 있어야 만든다 */
  progress: (done: number, total: number) => `지출내역 작성 ${done}/${total}`,
  progressLabel: '지출내역 작성 진행',
  nextEmpty: '다음 빈 줄 작성',
  progressDone: '지출내역 모두 작성',
  createBlocked: (n: number) => `지출내역이 빈 영수증 ${n}건이 있어 정산서를 만들 수 없습니다`,
} as const

/** 편집 칸의 이름은 EXPENSE_FIELD, 칸 아래 안내는 EXPENSE_EDIT(목록 편집과 같은 말)를 쓴다 */
export const EDIT_FORM = {
  position: (i: number, n: number) => `${i} / ${n}`,
  saveNext: '저장하고 다음',
  saveLast: '저장하고 닫기',
  cancel: ACTION.cancel,
  shortcutSave: '저장',
  shortcutCancel: ACTION.cancel,
  /** 사람이 써야 하는 칸과 영수증에서 읽은 칸을 나눠 묶는다 */
  groupWrite: '작성할 내용',
  groupScanned: '판독 결과',
  groupScannedHint: '영수증에서 읽은 값입니다. 다르면 고치세요.',
  required: '필수',
  saveEmptyAgain: '비운 채 저장하려면 한 번 더 누르세요.',
} as const

export const LIGHTBOX = {
  title: '영수증 원본',
  openNew: '새 탭에서 열기',
  failed: '이미지를 불러오지 못했습니다',
  /** 원본을 먼저 보고 닫으면 지출내역 칸으로 간다 */
  closeHint: '원본을 누르거나 Esc 를 누르면 닫히고 지출내역 칸으로 갑니다',
  close: ACTION.close,
  closeImage: (name: string) => `${name} 원본 닫기`,
} as const

/** 줄 편집 안에 함께 보이는 영수증 원본. 누르면 원본 창으로 크게 본다 */
export const PREVIEW = {
  label: (name: string) => `${name} 영수증 원본`,
  enlarge: '크게 보기',
  /** 받는 중. 원본이 없을 때(REVIEW.noImage)와 못 받았을 때(LIGHTBOX.failed)와 다른 상태다 */
  loading: '원본을 불러오는 중…',
  enlargeLabel: (name: string) => `${name} 원본 크게 보기`,
} as const

export const CREATE = {
  missingExpense: (n: number) => `지출내역이 없는 영수증이 ${n}건 있습니다. 행을 눌러 지출내역을 넣어 주세요.`,
  success: '정산서를 만들었습니다.',
  existing: '동일한 영수증으로 이미 생성된 정산서가 있습니다. 기존 파일을 받을 수 있습니다.',
  failed: '정산서 생성 중 오류가 발생했습니다.',
  noneSelected: '정산할 영수증을 하나 이상 골라 주세요.',
  noneLeftAfterExclude: '중복을 빼면 남는 영수증이 없습니다. 그대로 진행하거나 영수증을 다시 골라 주세요.',
} as const

export const DUP_MODAL = {
  title: (n: number) => `중복 영수증 ${n}건`,
  subtitle: '같은 영수증이 두 번 정산될 수 있습니다',
  saved: '이미 저장된 영수증입니다',
  same: (dup: string) => `${dup}와(과) 동일`,
  byContent: '(사용일시, 금액 일치)',
  cancel: ACTION.cancel,
  createAnyway: '그대로 진행',
  exclude: '중복 제외',
} as const

export const SAVE = {
  success: '영수증을 저장했습니다.',
  failed: '영수증을 저장하지 못했습니다.',
} as const

/** 정산서 없이 저장한 뒤의 완료 단계 */
export const DONE_SAVED = {
  title: '영수증을 저장했습니다',
  desc: (n: number, won: string) => `영수증 ${n}건, 합계 ${won}을 정산서 없이 저장했습니다. 영수증 목록에서 골라 정산서를 만들 수 있습니다.`,
  toList: '영수증 목록에서 보기',
  newStart: '새로 올리기',
} as const

export const DONE = {
  title: '정산서를 만들었습니다',
  desc: '정산서와 영수증 파일을 받거나 영수증 목록에서 확인하세요.',
  excel: '정산서만 (.xlsx)',
  zip: '정산서 + 영수증 ZIP',
  failed: '파일을 받지 못했습니다. 다시 시도해 주세요.',
  missingImages: (n: number) => `받았습니다. 원본 이미지를 찾지 못한 영수증 ${n}건은 빈 파일로 들어갔습니다.`,
  newStart: '새 정산 시작',
  toList: '영수증 목록으로 이동',
} as const

/** 날짜 옆 요일. 주말은 붉게 그린다 */
export const WEEKDAY_SHORT = ['일', '월', '화', '수', '목', '금', '토'] as const

/** 금액 단위 */
export const wonText = (formatted: string): string => `${formatted}원`

export const DRAFT = {
  restored: '작성하던 OCR 검토 내용을 되살렸습니다.',
} as const

/** 검토를 버리는 자리의 확인창. 대상과 영향을 말한다 */
export const RESET_CONFIRM = {
  title: 'OCR 검토 내용을 비울까요?',
  body: (n: number) => `읽어 둔 영수증 ${n}장과 입력한 지출내역이 사라집니다. 파일은 다시 올려야 합니다.`,
  confirm: '비우기',
} as const

/** 검토 표 칸의 보조 말 */
export const REVIEW_TABLE = {
  tableLabel: 'OCR 결과',
  thumbOpen: (name: string) => `${name} 원본 보기`,
  edit: (name: string) => `${name} 고치기`,
  expenseMissing: '지출내역 필요',
  expenseRequired: '지출내역을 입력해야 정산서를 만들 수 있습니다.',
} as const

/** 검토 표 줄마다의 다시 읽기. 저장된 판독을 쓰지 않고 원래 파일을 AI 로 다시 읽는다 */
export const RESCAN = {
  run: '다시 읽기',
  running: progress('다시 읽기'),
  hint: '저장된 판독 결과를 쓰지 않고 이 영수증을 AI 로 다시 읽어 카드, 날짜, 업체명, 금액을 새로 채웁니다',
  label: (name: string) => `${name} 다시 읽기`,
  noSource: '원본 파일이 이 창에 없어 다시 읽을 수 없습니다. 파일을 다시 올려 주세요.',
  confirmTitle: '고친 값을 새로 읽은 값으로 바꿀까요?',
  confirmBody: (name: string) => `${name}에서 고친 카드, 날짜, 업체명, 금액이 새로 읽은 값으로 바뀝니다. 지출내역, 참석자, 국가과제는 그대로 둡니다.`,
  confirm: '다시 읽기',
  done: (name: string) => `${name}을(를) 다시 읽었습니다.`,
} as const
