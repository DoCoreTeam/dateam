/**
 * 계약서 종이 모델 — PDF 와 docx 가 이 한 벌에서 그린다 (P0189 I01)
 *
 * **왜 한 벌인가 (사용자 지적 2026-12-18):** PDF 는 고딕 2쪽, docx 는 명조 3쪽으로 나왔다.
 * 두 렌더러가 각자 차례와 글꼴과 여백을 정하니 같은 계약서가 두 모양이었다.
 * 그래서 쪽 크기 여백 글 크기, 첫 쪽 차례, 당사자 차례, 서명란을 여기서 한 번 정하고
 * 렌더러는 그리기만 한다.
 *
 * 값은 원문 그대로 든다. escape 는 그리는 쪽이 자기 형식에 맞게 한다 (HTML, CSS 문자열, docx).
 */

import { stripTags, type Clause } from './contract-body.ts'
import type { FieldValues } from './contract-fields.ts'
import { CONTRACT_LAYOUT, CONTRACT_PAPER } from '../../terms/contract-doc.ts'
import { hangulAmount } from '../../terms/quote.ts'

/** 종이 규격. PDF 의 @page 와 docx 의 sectPr 가 같은 값을 읽는다 */
export const PAGE = {
  widthMm: 210,
  heightMm: 297,
  marginTopMm: 28,
  marginBottomMm: 24,
  marginLeftMm: 22,
  marginRightMm: 22,
  /** 머리말 바닥글이 종이 끝에서 떨어진 거리 */
  headerMm: 10,
  footerMm: 10,
  bodyPt: 10.5,
  /** 줄 간격 배수 */
  lineHeight: 1.6,
  titlePt: 18,
  chapterPt: 12.5,
  articlePt: 11,
  tablePt: 9.5,
  smallPt: 8.5,
  /** 머리말 로고 높이 */
  logoHeightMm: 9,
  /** 머리말 아래 본문과의 틈 */
  headerGapMm: 4,
  /** 당사자 표 칸 너비 (구분 상호 사업자등록번호 주소 대표자), 주소는 남는 폭 */
  partyColsMm: [12, 36, 30, 66, 22],
  /** 요약 표 머리 칸 너비 */
  summaryHeadMm: 28,
  /** 직인 간인 자리 한 변 */
  sealMm: 16,
  ganinMm: 14,
} as const

export type PartySide = 'customer' | 'supplier'

export interface ContractLayoutSignature {
  partyA: string
  partyB: string
  mark: 'seal' | 'sign' | 'either'
  showCeo: boolean
}

export interface ContractLayoutInput {
  contractNo: string
  title: string
  versionNo: number
  clauses: readonly Clause[]
  fieldValues: FieldValues
  signature: ContractLayoutSignature | null
  /** 시스템에 저장된 회사 로고 원본 (data:image/...), 없으면 빈 값 */
  logo?: string
  /** 작성 중이면 그 버전을 만든 날(YYYY-MM-DD), 체결 뒤에는 null */
  draftDate?: string | null
  /** 별첨 이름, 차례대로 */
  annexes?: readonly string[]
  /** 우리 회사 직인 원본 (data:image/...), 회사 설정 quote.supplier.seal. 없으면 빈 칸 상자 */
  seal?: string
  /** 우리가 선 칸, 직인이 그 칸 서명란에 찍힌다 */
  selfSide?: PartySide | null
}

export interface LayoutSigner {
  label: string
  side: PartySide
  name: string
  bizNo: string
  address: string
  ceo: string
  /** 이 칸에 찍을 직인 (우리 칸이고 설정에 직인이 있을 때만) */
  seal: string | null
}

export interface LayoutSection {
  /** 1 장, 2 조, 0 제목 없는 글 */
  level: 0 | 1 | 2
  title: string
  html: string
}

export interface ContractLayout {
  contractNo: string
  title: string
  header: { logo: string | null; contractNo: string; draft: string | null }
  footerTitle: string
  preamble: string
  partyTable: { head: string[]; rows: string[][] }
  summaryTable: string[][]
  sections: LayoutSection[]
  /** 서명란 뒤에 붙는 끝 조항 — 제목이 「붙임」 「별첨」 「부속서」 로 시작하는 마지막 묶음 (P0190 I05) */
  appendix: LayoutSection[]
  annexHead: string | null
  annexes: string[]
  closing: string
  date: string
  signers: LayoutSigner[]
  markLabel: string
  sealLabel: string
  ganinLabel: string
}

const DEFAULT_SIGNATURE: ContractLayoutSignature = { partyA: '갑', partyB: '을', mark: 'seal', showCeo: true }

const val = (v: FieldValues, key: string): string => (v[key]?.value ?? '').trim()

/** 받침이 있으면 앞 말, 없으면 뒤 말 (과/와, 은/는) */
export function josa(word: string, withFinal: string, withoutFinal: string): string {
  const last = word.trim().slice(-1)
  const code = last.charCodeAt(0) - 0xac00
  if (code < 0 || code > 11171) return withoutFinal
  return code % 28 === 0 ? withoutFinal : withFinal
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 본문이 누구를 갑이라 부르는가.
 *
 * 1 「갑: 이름」, 「이름(이하 갑)」, 「이름 [甲]」 처럼 이름 곁에 갑 표시가 있으면 그쪽이 갑이다
 * 2 없으면 본문에 먼저 나온 쪽이 갑이다 (「A(이하 갑)와 B(이하 을)는」 이 관례다)
 * 3 둘 다 못 찾으면 칸 체계의 약속(갑 = 고객)을 따른다
 */
export function firstParty(clauses: readonly Clause[], fv: FieldValues): PartySide {
  const text = clauses.map((c) => `${stripTags(c.title)} ${stripTags(c.html.replace(/<\/(p|li|tr|div)>/gi, '\n'))}`).join('\n')
  const names: Record<PartySide, string> = { customer: val(fv, 'customer.name'), supplier: val(fv, 'supplier.name') }
  const marked = (name: string): boolean => {
    if (!name) return false
    const n = escapeRe(name)
    return new RegExp(`[갑甲]\\s*[:：]\\s*${n}`).test(text)
      || new RegExp(`${n}[^갑을甲乙\\n]{0,6}?[(（]\\s*이하[^가-힣甲乙]{0,4}[갑甲]`).test(text)
      || new RegExp(`${n}[^갑을甲乙]{0,12}?[\\[(（]\\s*[갑甲]\\s*[\\])）]`).test(text)
  }
  const sides: PartySide[] = ['customer', 'supplier']
  const byMark = sides.filter((s) => marked(names[s]))
  if (byMark.length === 1) return byMark[0]
  const pos = (s: PartySide): number => (names[s] ? text.indexOf(names[s]) : -1)
  const c = pos('customer')
  const s = pos('supplier')
  if (c >= 0 && (s < 0 || c <= s)) return 'customer'
  if (s >= 0) return 'supplier'
  return 'customer'
}

const SEAL_IMAGE = /^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/=]+$/i

function signerOf(side: PartySide, label: string, input: ContractLayoutInput, showCeo: boolean): LayoutSigner {
  const fv = input.fieldValues
  const seal = input.selfSide === side && input.seal && SEAL_IMAGE.test(input.seal) ? input.seal : null
  return {
    label, side,
    name: val(fv, `${side}.name`),
    bizNo: val(fv, `${side}.bizNo`),
    address: val(fv, `${side}.address`),
    ceo: showCeo ? val(fv, `${side}.ceo`) : '',
    seal,
  }
}

/** 갑 을 차례의 두 당사자 */
export function orderedSigners(input: ContractLayoutInput): LayoutSigner[] {
  const sig = input.signature ?? DEFAULT_SIGNATURE
  const first = firstParty(input.clauses, input.fieldValues)
  const second: PartySide = first === 'customer' ? 'supplier' : 'customer'
  return [
    signerOf(first, sig.partyA, input, sig.showCeo),
    signerOf(second, sig.partyB, input, sig.showCeo),
  ]
}

/** 「협의 후 기재」 인가 — 빈칸이 아니라 상대 회신을 기다리는 칸이다 */
export const isPending = (value: string): boolean => value.trim() === CONTRACT_LAYOUT.pending

/** 계약금액 값 — 계약 칸이 먼저, 없으면 견적 합계 */
export function amountValue(fv: FieldValues): { value: string; vat: string } {
  const own = val(fv, 'contract.amount')
  if (own) return { value: own, vat: val(fv, 'contract.vat') }
  const quote = val(fv, 'quote.total')
  return { value: quote, vat: quote ? (val(fv, 'contract.vat') || CONTRACT_LAYOUT.vatIncluded) : '' }
}

/** 「금 일억원정(₩100,000,000) 부가세 포함」 */
export function amountText(fv: FieldValues): string {
  const { value, vat } = amountValue(fv)
  if (!value || isPending(value)) return value
  const foreign = /[$€£¥]|USD|EUR|JPY/i.test(value)
  const digits = value.replace(/[^\d]/g, '')
  const base = !foreign && digits !== '' && !/[.]\d/.test(value)
    ? `${hangulAmount(digits, 'KRW')}(₩${BigInt(digits).toLocaleString('en-US')})`
    : value
  return vat ? `${base} ${vat}` : base
}

/** YYYY-MM-DD 를 「2026년 12월 18일」 로, 못 읽으면 그대로 */
export function koreanDate(value: string): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(value.trim())
  if (!m) return value.trim()
  return `${m[1]}년 ${Number(m[2])}월 ${Number(m[3])}일`
}

function periodText(fv: FieldValues): string {
  const start = val(fv, 'contract.start') || val(fv, 'quote.start')
  const end = val(fv, 'contract.end') || val(fv, 'quote.end')
  if (isPending(start) || isPending(end)) return CONTRACT_LAYOUT.pending
  if (!start && !end) return ''
  return CONTRACT_LAYOUT.period(koreanDate(start), koreanDate(end))
}

/** 「개발용역_계약서(공급사 개발 납품형)」 → 「개발용역」, 서두의 ○○ 자리 */
export function contractSubject(title: string): string {
  return title
    .replace(/[(（][^()（）]*[)）]\s*$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s*(계약서|계약)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const APPENDIX_TITLE = /^(붙임|별첨|부속서)/

/** 끝에서부터 붙임 조항을 떼어 낸다 — 맺음 문장과 서명란이 그 앞에 서야 붙임 목록의 한 줄처럼 안 읽힌다 */
export function splitAppendix(sections: readonly LayoutSection[]): { body: LayoutSection[]; appendix: LayoutSection[] } {
  let i = sections.length
  while (i > 0 && APPENDIX_TITLE.test(sections[i - 1].title.replace(/\s+/g, ''))) i--
  return { body: sections.slice(0, i), appendix: sections.slice(i) }
}

/**
 * 항과 호의 들여쓰기 (P0190 I05a) — 사용자 지시 2026-12-19 8번.
 * 양식의 style class 는 저장 거름망이 지우므로 문단 첫 글자로 가른다.
 * 항은 동그라미 숫자로, 호는 「1. 」 꼴로 시작한다. 내어쓰기라 둘째 줄이 글자 자리에 맞춰 이어진다
 */
export const OUTLINE_INDENT = {
  hang: { leftPt: 34, firstLinePt: -17 },
  ho: { leftPt: 56, firstLinePt: -16 },
} as const
export type OutlineLevel = keyof typeof OUTLINE_INDENT

/** \s 가 nbsp 와 전각 공백도 잡는다 */
export function outlineLevel(text: string): OutlineLevel | null {
  const t = text.replace(/^\s+/, '')
  if (/^[①-⑳㉑-㉟㊱-㊿]/.test(t)) return 'hang'
  if (/^\d{1,2}\.\s/.test(t)) return 'ho'
  return null
}

/** 조항 제목으로 장 조를 가른다 */
export function sectionLevel(title: string): 0 | 1 | 2 {
  const t = title.replace(/\s+/g, '')
  if (t === '') return 0
  if (/^제\d+장/.test(t)) return 1
  return 2
}

/** 내보내기 전에 채워야 하는 일곱 칸 (당사자 넷은 갑 을 각각) — 빠진 칸 이름 목록 */
export function missingFields(input: ContractLayoutInput): string[] {
  const fv = input.fieldValues
  const out: string[] = []
  const blank = (v: string): boolean => v.trim() === ''
  for (const s of orderedSigners({ ...input, signature: { ...(input.signature ?? DEFAULT_SIGNATURE), showCeo: true } })) {
    const cols: [string, string][] = [
      [CONTRACT_LAYOUT.colName, s.name], [CONTRACT_LAYOUT.colBizNo, s.bizNo],
      [CONTRACT_LAYOUT.colAddress, s.address], [CONTRACT_LAYOUT.colCeo, s.ceo],
    ]
    for (const [label, v] of cols) if (blank(v)) out.push(`${s.label} ${label}`)
  }
  if (blank(amountValue(fv).value)) out.push(CONTRACT_LAYOUT.amount)
  const start = val(fv, 'contract.start') || val(fv, 'quote.start')
  const end = val(fv, 'contract.end') || val(fv, 'quote.end')
  if (blank(start) || blank(end)) out.push(CONTRACT_LAYOUT.period_)
  if (blank(val(fv, 'contract.date'))) out.push(CONTRACT_LAYOUT.signedOn)
  return out
}

/** 종이 모델 한 벌 */
export function buildContractLayout(input: ContractLayoutInput): ContractLayout {
  const fv = input.fieldValues
  const sig = input.signature ?? DEFAULT_SIGNATURE
  const signers = orderedSigners(input)
  const [a, b] = signers
  const logo = input.logo && /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(input.logo) ? input.logo : null
  const annexes = (input.annexes ?? []).map((n, i) => CONTRACT_LAYOUT.annexLine(i + 1, n))
  const dateRaw = val(fv, 'contract.date')
  return {
    contractNo: input.contractNo,
    title: input.title,
    header: {
      logo,
      contractNo: input.contractNo,
      draft: input.draftDate ? CONTRACT_LAYOUT.draft(input.draftDate) : null,
    },
    footerTitle: input.title,
    preamble: CONTRACT_LAYOUT.preamble(a.label, josa(a.label, '과', '와'), b.label, josa(b.label, '은', '는'), contractSubject(input.title)),
    partyTable: {
      head: [CONTRACT_LAYOUT.colRole, CONTRACT_LAYOUT.colName, CONTRACT_LAYOUT.colBizNo, CONTRACT_LAYOUT.colAddress, CONTRACT_LAYOUT.colCeo],
      rows: signers.map((s) => [s.label, s.name, s.bizNo, s.address, val(fv, `${s.side}.ceo`)]),
    },
    summaryTable: [
      [CONTRACT_LAYOUT.contractName, input.title],
      [CONTRACT_LAYOUT.amount, amountText(fv)],
      [CONTRACT_LAYOUT.period_, periodText(fv)],
    ],
    ...(() => {
      const { body, appendix } = splitAppendix(input.clauses.map((c) => {
        const title = stripTags(c.title).trim()
        return { level: sectionLevel(title), title, html: c.html }
      }))
      return { sections: body, appendix }
    })(),
    annexHead: annexes.length > 0 ? CONTRACT_LAYOUT.annexHead : null,
    annexes,
    closing: CONTRACT_LAYOUT.closing(a.label, josa(a.label, '과', '와'), b.label, josa(b.label, '이', '가')),
    date: dateRaw ? (isPending(dateRaw) ? dateRaw : koreanDate(dateRaw)) : CONTRACT_PAPER.dateBlank,
    signers,
    markLabel: CONTRACT_PAPER.mark[sig.mark],
    sealLabel: CONTRACT_LAYOUT.seal,
    ganinLabel: CONTRACT_LAYOUT.ganin,
  }
}

/** 바닥글 쪽 표시 — 렌더러가 N 과 M 을 자기 방식(CSS 카운터, Word 필드)으로 채운다 */
export const PAGE_WORD = CONTRACT_LAYOUT.pageWord
