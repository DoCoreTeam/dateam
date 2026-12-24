/**
 * 영수증 정산 순수 규칙 모음 (DARA 이식)
 *
 * 서버 모듈을 부르지 않는 순수 함수만 둔다. 원본 동작은 DARA 명세 3.2, 4, 4.4, 4.5, 5.1, 6.1, 6.2, 6.3 절을 그대로 옮겼다.
 * 원본 Python 의 정규식과 키워드 목록을 바꾸지 않는다, 중복 판정과 파일명 규칙이 기존 데이터와 맞아야 하기 때문
 */

export type CardType = '법인카드' | '개인카드'

export const DEFAULT_NATIONAL_PROJECT = '해당사안없음'

const CORP: CardType = '법인카드'
const PERSONAL: CardType = '개인카드'

/** Python round() 와 같은 은행가 반올림 (정확히 .5 면 짝수 쪽) */
export function bankersRound(n: number): number {
  if (!Number.isFinite(n)) return 0
  const floor = Math.floor(n)
  const diff = n - floor
  if (diff > 0.5) return floor + 1
  if (diff < 0.5) return floor
  return floor % 2 === 0 ? floor : floor + 1
}

// 결제 시각이 인쇄되지 않은 영수증의 표시 (명세 3.2)
const NO_TIME_SUFFIX = '00:00:00'

/** 영수증 내용 동일성 키, 사용일시가 없으면 빈 문자열 (명세 3.2) */
export function contentKey(
  useDate: string | null | undefined,
  totalAmount: number | null | undefined,
  businessNumber?: string | null,
): string {
  const stamp = (useDate ?? '').trim()
  if (!stamp) return ''
  const amount = bankersRound(Number(totalAmount || 0))
  const key = `${stamp}|${amount}`
  if (!stamp.endsWith(NO_TIME_SUFFIX)) return key
  const digits = (businessNumber ?? '').replace(/\D/g, '')
  return `${key}|${digits}`
}

// 한국 법인카드 BIN 앞 4자리 (6221-6228 BC 법인, 6370-6371 하나 법인, 6940)
const CORP_BIN_4: readonly string[] = [
  '6221', '6222', '6223', '6224', '6225', '6226', '6227', '6228',
  '6370', '6371', '6940',
]
const CORP_BIN_3: readonly string[] = ['622', '637']

/** 카드번호 앞자리로 법인 개인 판정, 판단 불가면 null (명세 4.4) */
export function detectCardTypeFromNumber(cardNumber: string | null | undefined): CardType | null {
  if (!cardNumber) return null
  const cleaned = cardNumber.replace(/[\s-]/g, '')
  const m = /^\d+/.exec(cleaned)
  if (!m) return null
  const prefix = m[0]
  if (prefix[0] === '9') return CORP
  if (prefix.length >= 4) {
    return CORP_BIN_4.some((bin) => prefix.startsWith(bin)) ? CORP : PERSONAL
  }
  if (prefix.length >= 2 && CORP_BIN_3.includes(prefix.slice(0, 3))) return CORP
  return null
}

// 카드번호 칸에 이것이 있으면 확실한 개인카드 (통신사 간편결제)
const DEFINITE_PERSONAL_IN_CARD: readonly string[] = [
  'lgu+', 'lg u+', 'lg유플러스', 'skt', 'sk텔레콤', 'kt ',
  '통신할인', 't-money', '티머니', '제로페이', '카카오페이', '네이버페이',
]

/** 캐시된 카드 구분을 BIN 과 키워드로 다시 판정 (명세 4 단계 4) */
export function revalidateCardType(cached: string | null | undefined, cardNumber: string | null | undefined): CardType {
  const card = cardNumber ?? ''
  if (detectCardTypeFromNumber(card) === CORP) return CORP
  const lower = card.toLowerCase()
  if (DEFINITE_PERSONAL_IN_CARD.some((k) => lower.includes(k))) return PERSONAL
  if (!card.trim() && cached === CORP) return PERSONAL
  return cached === CORP || cached === PERSONAL ? cached : PERSONAL
}

/** 두 자리로 읽힌 연도를 20XX 로 보정 (명세 4.5 _fix_year) */
export function fixYear(useDate: string): string {
  if (!useDate) return useDate
  const m = /^(\d{1,4})(\.[\s\S]*)$/.exec(useDate)
  if (!m) return useDate
  const [, yearStr, rest] = m
  const year = Number(yearStr)
  // 원본 Python 은 20-99 분기를 먼저 봐서 '0026' 이 '200026' 이 됐음, 명세 의도('0026' -> '2026')대로 네 자리 표기를 먼저 봄
  if (year < 100 && yearStr.length === 4) return `20${yearStr.slice(2)}${rest}`
  if (year >= 20 && year <= 99) return `20${yearStr.padStart(2, '0')}${rest}`
  return useDate
}

const pad2 = (s: string): string => s.padStart(2, '0')

/** 여러 날짜 시간 표기를 YYYY.MM.DD.HH:mm:ss 로 맞춤 (명세 4.5 _normalize_datetime) */
export function normalizeDateTime(useDate: string): string {
  if (!useDate) return useDate
  const s = useDate.trim()
  if (/^\d{4}\.\d{2}\.\d{2}\.\d{2}:\d{2}:\d{2}$/.test(s)) return s
  const dt = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})[.\sT](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s)
  if (dt) {
    const [, y, mo, d, h, mi, sec] = dt
    return `${y}.${pad2(mo)}.${pad2(d)}.${pad2(h)}:${mi}:${sec ?? '00'}`
  }
  const dateOnly = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/.exec(s)
  if (dateOnly) {
    const [, y, mo, d] = dateOnly
    return `${y}.${pad2(mo)}.${pad2(d)}.00:00:00`
  }
  if (/\d{2}:\d{2}:\d{2}$/.test(s)) return s
  if (/\d{2}:\d{2}$/.test(s)) return `${s}:00`
  return s
}

// 업체명 키워드와 분류, 위에서부터 먼저 맞는 것을 씀 (명세 5.1, 순서가 판정을 바꾸므로 고치지 않음)
const KEYWORD_RULES: readonly (readonly [string, readonly string[]])[] = [
  ['교통비', [
    '택시', 'taxi', '우티', 'uber', '카카오t', '카카오 t', '타다', '이동의즐거움',
    '고속버스', '시외버스', '고속', '티머니', 't-money', '대중교통', '지하철', '철도',
    '한국철도', '코레일', 'korail', '에스알', 'srt', 'ktx', '공항철도',
    '주차', 'парк', '하이패스', '통행료', '렌터카', '모빌리티',
    '항공', '에어', 'airline', 'air ', '대한항공', '아시아나',
  ]],
  ['숙박비', [
    '야놀자', '여기어때', '호텔', 'hotel', '모텔', 'motel', '게스트하우스',
    '리조트', 'resort', '펜션', '에어비앤비', 'airbnb', '숙박',
  ]],
  ['소프트웨어', [
    'anthropic', 'claude', 'openai', 'chatgpt', 'github', 'google cloud',
    'aws', 'amazon web', 'notion', 'slack', 'figma', 'adobe', 'microsoft',
    'subscription', '구독',
  ]],
  ['식대', [
    '식당', '식사', '맛집', '치킨', '족발', '보쌈', '고기', '구이', '칼국수',
    '국밥', '분식', '한식', '중식', '일식', '양식', '피자', '버거', '파스타',
    '카페', '커피', 'coffee', 'cafe', '스타벅스', '메가', '이디야', '투썸',
    '베이커리', '제과', '주점', '호프', '맥주', '포차', '술집', '바베큐',
    '횟집', '초밥', '스시', '마라', '쌀국수', '곱창', '닭', '삼겹', '김밥',
    '떡볶이', '도시락', '뷔페', '레스토랑', '다이닝', '밥', '면', '집',
    '축산', '미트', '정육', '식품',
  ]],
  ['소모품비', [
    '편의점', 'cu', 'gs25', '세븐일레븐', '이마트', '홈플러스', '다이소',
    '문구', '오피스', '쿠팡', 'coupang',
  ]],
]

/** 정산서 분류 열 추론, 확실하지 않으면 빈 문자열 (명세 5.1) */
export function classifyCategory(vendor: string, transportFrom?: string | null, transportTo?: string | null): string {
  if ((transportFrom ?? '').trim() || (transportTo ?? '').trim()) return '교통비'
  const name = (vendor ?? '').trim().toLowerCase()
  if (!name) return ''
  const hit = KEYWORD_RULES.find(([, keywords]) => keywords.some((k) => name.includes(k)))
  return hit ? hit[0] : ''
}

/* eslint-disable no-control-regex */
const UNSAFE_CHARS = /[/\\:*?"<>|\x00-\x1f]/g
/* eslint-enable no-control-regex */
const PATH_TRAVERSAL = /\.\.[/\\]/g

/** 파일명에 쓸 사용자명 정리, 비면 예외 (명세 6.1) */
export function sanitizeUserName(name: string): string {
  const cleaned = (name ?? '').replace(PATH_TRAVERSAL, '').replace(UNSAFE_CHARS, '').trim()
  if (!cleaned) throw new Error('사용자명이 유효하지 않습니다')
  return cleaned
}

function yyyymmdd(useDate: string, today: Date): string {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})/.exec(useDate ?? '')
  if (m) return `${m[1]}${m[2]}${m[3]}`
  const y = today.getFullYear()
  const mo = String(today.getMonth() + 1).padStart(2, '0')
  const d = String(today.getDate()).padStart(2, '0')
  return `${y}${mo}${d}`
}

const compareStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** {YYYYMMDD}_{사용자}_{NN}.{ext} 이름을 입력 순서대로 돌려줌 (명세 6.1) */
export function generateRenamedFilenames(
  rows: { useDate: string; originalFilename: string; ext?: string }[],
  userName: string,
  today: Date = new Date(),
): string[] {
  const safeName = sanitizeUserName(userName)
  const keyed = rows.map((row, index) => ({ index, row, date: yyyymmdd(row.useDate, today) }))
  const sorted = [...keyed].sort(
    (a, b) => compareStr(a.date, b.date) || compareStr(a.row.originalFilename ?? '', b.row.originalFilename ?? ''),
  )
  const counters = new Map<string, number>()
  const result: string[] = new Array<string>(rows.length).fill('')
  for (const { index, row, date } of sorted) {
    const seq = (counters.get(date) ?? 0) + 1
    counters.set(date, seq)
    result[index] = `${date}_${safeName}_${String(seq).padStart(2, '0')}.${row.ext || 'png'}`
  }
  return result
}

/** 공급가액 = 총액 - 부가세 - 봉사료 */
export function supplyAmount(total: number, vat: number, serviceCharge: number): number {
  return Math.round(total - vat - serviceCharge)
}

/** 부가세 추정 = 총액 / 11 */
export function estimateVat(total: number): number {
  return Math.round(total / 11)
}

/** 법인으로 보는 저장값: 지금 값 '법인카드' 와 옮겨 온 옛 값 '법인' */
const CORP_CARD_VALUES: ReadonlySet<string> = new Set<string>([CORP, '법인'])

/** 카드 구분이 법인인지. 글자 포함이 아니라 같음으로 본다 ('비법인' 같은 값이 법인이 되지 않게). 서버와 화면이 함께 쓴다 */
export function isCorpCard(cardType: string | null | undefined): boolean {
  return CORP_CARD_VALUES.has((cardType ?? '').trim())
}

/** 고르기 칸이나 옛 값을 저장값 두 가지 중 하나로 */
export function toCardType(v: string | null | undefined): CardType {
  return isCorpCard(v) ? CORP : PERSONAL
}

/** 요청 카드 구분에서 파일 이름 표기를 뽑음 (명세 6.3) */
export function cardLabel(cardType: string): '법인' | '개인' {
  return isCorpCard(cardType) ? '법인' : '개인'
}

/** uuid4 앞 8자 (명세 6.3) */
export function newFileId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 8).toLowerCase()
}

/** 다운로드 이름 정산서_{user}_{label}_{id}.xlsx / .zip (명세 6.3) */
export function settlementFileNames(userName: string, label: '법인' | '개인', fileId: string): { excel: string; zip: string } {
  const base = `정산서_${userName}_${label}_${fileId}`
  return { excel: `${base}.xlsx`, zip: `${base}.zip` }
}

/** ZIP 안 월 폴더 'YYYY-MM/', 사용일시가 없으면 루트 (명세 6.3) */
export function monthFolder(useDate: string | null | undefined): string {
  // ZIP 안 경로가 되므로 'YYYY.MM.' 꼴일 때만 폴더를 만든다 ('../' 같은 값이 경로로 새지 않게)
  if (!useDate || !/^\d{4}\.\d{2}\./.test(useDate)) return ''
  const parts = useDate.split('.')
  return `${parts[0]}-${parts[1]}/`
}

/** 엑셀 A 열 표기 'YYYY-MM-DD HH:mm:ss', 형식이 다르면 원문 (명세 6.2) */
export function excelDateText(useDate: string): string {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})\.(\d{2}:\d{2}:\d{2})$/.exec(useDate ?? '')
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}` : useDate
}

/** 업로드 형식에서 저장 확장자를 정함 */
export function extForMime(mime: string): 'png' | 'jpg' | 'pdf' {
  const m = (mime ?? '').toLowerCase()
  if (m === 'application/pdf') return 'pdf'
  if (m === 'image/jpeg' || m === 'image/jpg') return 'jpg'
  return 'png'
}
