/**
 * 계약서 종이 — 화면 미리보기, PDF, docx 가 같은 재료로 그린다 (P0132 I12, P0189 I02)
 *
 * **재료는 한 벌이다.** 차례와 쪽 규격은 contract-layout.ts 의 모델이 정하고
 * 여기서는 그 모델을 HTML 로 그린다. 머리말(로고 계약번호 초안), 바닥글(제목 쪽 N / M),
 * 간인 자리는 CSS 쪽 여백 상자(@page margin box)로 그려 쪽마다 같은 자리에 선다.
 *
 * **조항 HTML 은 한 번 더 정리기를 지난다.** 저장 전에 이미 정리했지만, 굽는 자리는 그 사실을
 * 믿지 않는다 — 헤드리스 브라우저가 그리는 글에 스크립트가 끼면 서버에서 돈다(보안 S4).
 * 칸 값은 fillHtml 이 escape 해서 넣었고, 머리글과 서명란의 값은 여기서 escape 한다.
 * 쪽 여백 상자의 글은 CSS 문자열이라 cssString 으로 따로 막는다.
 */

import { AlignmentType, Document, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx'
import { sanitizeClauseHtml, stripTags } from './contract-body.ts'
import { escapeHtml, type FieldValues } from './contract-fields.ts'
import { CONTRACT_LAYOUT, CONTRACT_PAPER } from '../../terms/contract-doc.ts'
import { EXPORT_FONT_STACK } from '../../export/font-subset.ts'
import {
  PAGE, PAGE_WORD, buildContractLayout, type ContractLayout, type ContractLayoutInput, type ContractLayoutSignature,
} from './contract-layout.ts'

export type ContractPaperSignature = ContractLayoutSignature
export type ContractPaperInput = ContractLayoutInput

const DEFAULT_SIGNATURE: ContractPaperSignature = { partyA: '갑', partyB: '을', mark: 'seal', showCeo: true }

interface Party {
  label: string
  name: string
  address: string
  ceo: string
}

const value = (v: FieldValues, key: string): string => v[key]?.value ?? ''

/** 서명란 양측 — 우리(공급자)가 앞, 고객이 뒤 (옛 docx 가 쓴다, I03 에서 모델로 바뀐다) */
export function signatureParties(input: ContractPaperInput): Party[] {
  const sig = input.signature ?? DEFAULT_SIGNATURE
  const v = input.fieldValues
  return [
    { label: sig.partyA, name: value(v, 'supplier.name'), address: value(v, 'supplier.address'), ceo: sig.showCeo ? value(v, 'supplier.ceo') : '' },
    { label: sig.partyB, name: value(v, 'customer.name'), address: value(v, 'customer.address'), ceo: sig.showCeo ? value(v, 'customer.ceo') : '' },
  ]
}

export const markLabel = (input: ContractPaperInput): string =>
  CONTRACT_PAPER.mark[(input.signature ?? DEFAULT_SIGNATURE).mark]

/** 문서 꼬리 — 서명본을 어느 버전과 맞춰 볼지 종이에 남긴다 */
export const paperFooter = (input: ContractPaperInput): string =>
  CONTRACT_PAPER.footer(input.contractNo, input.versionNo)

// ------------------------------------------------------------
// HTML — 화면 미리보기와 PDF
// ------------------------------------------------------------

/** 품을 글꼴 — base64 TTF 두 벌 (lib/export/contract-font.ts) */
export interface PaperFonts {
  family: string
  regular: string
  bold: string
}

/** CSS 문자열 값 — 따옴표 역슬래시 줄바꿈 꺾쇠를 막는다(</style> 로 못 빠져나가게) */
export function cssString(s: string): string {
  const body = s.replace(/[\\"]/g, (c) => `\\${c}`).replace(/[\r\n]+/g, ' ').replace(/</g, '\\3c ').replace(/>/g, '\\3e ')
  return `"${body}"`
}

const tableHtml = (cls: string, head: string[] | null, rows: string[][], colsMm?: readonly number[]): string => {
  const cols = colsMm ? `<colgroup>${colsMm.map((w) => `<col style="width:${w}mm">`).join('')}</colgroup>` : ''
  const th = head ? `<thead><tr>${head.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>` : ''
  const tr = rows.map((r) => `<tr>${r.map((c, i) => (head === null && i === 0 ? `<th>${escapeHtml(c)}</th>` : `<td>${escapeHtml(c)}</td>`)).join('')}</tr>`).join('')
  return `<table class="${cls}">${cols}${th}<tbody>${tr}</tbody></table>`
}

function sectionsHtml(l: ContractLayout): string {
  return l.sections.map((s) => {
    const h = s.level === 1 ? `<h2 class="chapter">${escapeHtml(s.title)}</h2>`
      : s.level === 2 ? `<h3 class="article">${escapeHtml(s.title)}</h3>` : ''
    return `<section class="clause">${h}${sanitizeClauseHtml(s.html)}</section>`
  }).join('')
}

function signersHtml(l: ContractLayout): string {
  const cells = l.signers.map((s) => `<td class="signer">`
    + `<p class="role">${escapeHtml(s.label)}</p>`
    + `<p>${CONTRACT_LAYOUT.colName} ${escapeHtml(s.name)}</p>`
    + `<p>${CONTRACT_LAYOUT.colAddress} ${escapeHtml(s.address)}</p>`
    + `<p>${CONTRACT_LAYOUT.colCeo} ${escapeHtml(s.ceo)} ${escapeHtml(l.markLabel)}</p>`
    + `</td><td class="seal"><span>${escapeHtml(l.sealLabel)}</span></td>`).join('')
  return `<table class="signers"><tbody><tr>${cells}</tr></tbody></table>`
}

/** 종이 안쪽. 화면 미리보기가 이 HTML 을 그대로 그리고 PDF 는 이것을 문서로 감싼다 */
export function contractPaperInnerHtml(input: ContractPaperInput): string {
  const l = buildContractLayout(input)
  const logo = l.header.logo ? `<img class="logo" src="${l.header.logo}" alt="">` : '<span></span>'
  const draft = l.header.draft ? `<span class="draft">${escapeHtml(l.header.draft)}</span>` : ''
  const annex = l.annexHead
    ? `<section class="annex"><h3 class="article">${escapeHtml(l.annexHead)}</h3>${l.annexes.map((a) => `<p>${escapeHtml(a)}</p>`).join('')}</section>`
    : ''
  return `<article class="contract-paper">`
    + `<div class="paper-head">${logo}<span class="head-right">${draft}<span>${escapeHtml(l.header.contractNo)}</span></span></div>`
    + `<p class="no">${escapeHtml(l.contractNo)}</p>`
    + `<h1>${escapeHtml(l.title)}</h1>`
    + `<p class="preamble">${escapeHtml(l.preamble)}</p>`
    + tableHtml('parties', l.partyTable.head, l.partyTable.rows, PAGE.partyColsMm)
    + tableHtml('summary', null, l.summaryTable)
    + sectionsHtml(l)
    + annex
    + `<div class="sign-block"><p class="closing">${escapeHtml(l.closing)}</p>`
    + `<p class="date">${escapeHtml(l.date)}</p>${signersHtml(l)}</div>`
    + `<p class="paper-foot">${escapeHtml(paperFooter(input))}</p>`
    + `</article>`
}

const pt = (n: number): string => `${n}pt`
const mm = (n: number): string => `${n}mm`

/**
 * 종이 꾸밈 — 화면과 PDF 가 같은 규칙을 쓴다. 크기는 전부 PAGE 에서 온다 (docx 와 같은 값).
 *
 * 글꼴 이름은 EXPORT_FONT_STACK 을 뒤받침으로 둔다. 굽는 자리가 얹는 한글 자형은 그 이름으로만 등록되므로,
 * 다른 이름만 적으면 자형은 실리는데 한 글자도 안 쓰여 빈칸이 된다.
 */
export function contractPaperCss(family?: string): string {
  const font = family ? `'${family.replace(/[^A-Za-z0-9 ]/g, '')}', ${EXPORT_FONT_STACK}` : EXPORT_FONT_STACK
  return `
.contract-paper { font-family: ${font}; color: #111; font-size: ${pt(PAGE.bodyPt)}; line-height: ${PAGE.lineHeight}; word-break: keep-all; }
.contract-paper .paper-head { display: flex; justify-content: space-between; align-items: flex-end; font-size: ${pt(PAGE.smallPt)}; color: #444; margin-bottom: 4mm; }
.contract-paper .paper-head .logo { height: ${mm(PAGE.logoHeightMm)}; width: auto; }
.contract-paper .paper-head .draft { margin-right: 3mm; font-weight: 700; }
.contract-paper .no { margin: 0 0 2mm; font-size: ${pt(PAGE.smallPt)}; color: #444; }
.contract-paper h1 { font-size: ${pt(PAGE.titlePt)}; text-align: center; margin: 0 0 6mm; }
.contract-paper .preamble { margin: 0 0 4mm; }
.contract-paper p { margin: 0 0 1.5mm; }
.contract-paper table { width: 100%; table-layout: fixed; border-collapse: collapse; margin: 0 0 4mm; font-size: ${pt(PAGE.tablePt)}; }
.contract-paper th, .contract-paper td { border: 0.75pt solid #666; padding: 1.2mm 2mm; text-align: left; vertical-align: top; }
.contract-paper thead th, .contract-paper .summary th { background: #f2f2f2; font-weight: 700; }
.contract-paper .summary th { width: ${mm(PAGE.summaryHeadMm)}; }
.contract-paper h2.chapter { font-size: ${pt(PAGE.chapterPt)}; margin: 5mm 0 2mm; }
.contract-paper h3.article { font-size: ${pt(PAGE.articlePt)}; margin: 4mm 0 1.5mm; break-after: avoid; }
.contract-paper .field-empty { color: #b42318; }
.contract-paper .sign-block { break-inside: avoid; margin-top: 6mm; }
.contract-paper .date { text-align: center; margin: 6mm 0; font-weight: 700; }
.contract-paper table.signers, .contract-paper table.signers td { border: 0; }
.contract-paper table.signers { font-size: ${pt(PAGE.bodyPt)}; }
.contract-paper td.signer { width: 33%; padding: 0 2mm 0 0; }
.contract-paper td.signer .role { font-weight: 700; }
.contract-paper td.seal { width: 17%; vertical-align: middle; }
.contract-paper td.seal span { display: inline-block; width: ${mm(PAGE.sealMm)}; height: ${mm(PAGE.sealMm)}; line-height: ${mm(PAGE.sealMm)}; text-align: center; border: 0.75pt dashed #999; color: #999; font-size: ${pt(PAGE.smallPt)}; }
.contract-paper .paper-foot { margin-top: 6mm; color: #777; font-size: ${pt(PAGE.smallPt)}; text-align: right; }
`
}

/** 화면 미리보기가 쓰는 꾸밈 (글꼴을 품지 않는다) */
export const CONTRACT_PAPER_CSS = contractPaperCss()

/** 쪽마다 서는 머리말 바닥글 간인 — 인쇄할 때만 */
function pageCss(l: ContractLayout, font: string): string {
  const small = `font-family: ${font}; font-size: ${pt(PAGE.smallPt)}; color: #444;`
  const logo = l.header.logo
    ? `@top-left { content: ""; background: url("${l.header.logo}") left 0 bottom ${mm(PAGE.headerGapMm)} / auto ${mm(PAGE.logoHeightMm)} no-repeat; width: 90mm; }`
    : ''
  const right = l.header.draft ? `${l.header.draft}   ${l.header.contractNo}` : l.header.contractNo
  return `
@page {
  size: ${mm(PAGE.widthMm)} ${mm(PAGE.heightMm)};
  margin: ${mm(PAGE.marginTopMm)} ${mm(PAGE.marginRightMm)} ${mm(PAGE.marginBottomMm)} ${mm(PAGE.marginLeftMm)};
  ${logo}
  @top-right { content: ${cssString(right)}; ${small} vertical-align: bottom; padding-bottom: ${mm(PAGE.headerGapMm)}; white-space: pre; }
  @bottom-left { content: ${cssString(l.footerTitle)}; ${small} }
  @bottom-right { content: ${cssString(PAGE_WORD + ' ')} counter(page) " / " counter(pages); ${small} }
  @right-middle { content: ${cssString(l.ganinLabel)}; ${small} color: #999; text-align: center; vertical-align: middle; width: ${mm(PAGE.ganinMm)}; height: ${mm(PAGE.ganinMm)}; margin-left: 4mm; border: 0.75pt dashed #999; }
}
@media print {
  .contract-paper .paper-head, .contract-paper .paper-foot { display: none; }
}`
}

/** PDF 로 굽는 문서 전체. fonts 를 주면 그 TTF 를 품고 그 글꼴로 그린다 (docx 와 같은 파일) */
export function contractPaperHtml(input: ContractPaperInput, fonts?: PaperFonts): string {
  const l = buildContractLayout(input)
  const family = fonts?.family
  const font = family ? `'${family.replace(/[^A-Za-z0-9 ]/g, '')}', ${EXPORT_FONT_STACK}` : EXPORT_FONT_STACK
  const faces = fonts
    ? `@font-face { font-family: '${family}'; font-weight: 400; src: url(data:font/ttf;base64,${fonts.regular}) format('truetype'); }`
      + `@font-face { font-family: '${family}'; font-weight: 700; src: url(data:font/ttf;base64,${fonts.bold}) format('truetype'); }`
    : ''
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title>`
    + `<style>${faces} body { margin: 0; } ${contractPaperCss(family)} ${pageCss(l, font)}</style></head>`
    + `<body>${contractPaperInnerHtml(input)}</body></html>`
}

// ------------------------------------------------------------
// docx — 조항 글이 종이와 같아야 한다
// ------------------------------------------------------------

const ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' }
const decode = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (m) => ENTITY[m] ?? m).replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))

export type DocxBlock =
  | { type: 'p'; text: string }
  | { type: 'table'; rows: string[][] }

/**
 * 정리된 조항 HTML 을 문단과 표로 편다.
 *
 * 표를 글로 뭉개지 않는다 — 품목표가 한 줄로 이어 붙으면 금액이 어느 품목 것인지 모른다.
 */
export function clauseBlocks(html: string): DocxBlock[] {
  const clean = sanitizeClauseHtml(html)
  const out: DocxBlock[] = []
  const parts = clean.split(/(<table[\s\S]*?<\/table>)/i)
  for (const part of parts) {
    if (/^<table/i.test(part)) {
      const rows = [...part.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
        [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => decode(stripTags(c[1])).trim()))
      if (rows.length > 0) out.push({ type: 'table', rows })
      continue
    }
    const text = part
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/(p|li|h3|h4|blockquote)>/gi, '\n')
      .replace(/<li[^>]*>/gi, '- ')
      .replace(/<[^>]+>/g, '')
    for (const line of decode(text).split('\n')) {
      const t = line.trim()
      if (t) out.push({ type: 'p', text: t })
    }
  }
  return out
}

function docxTable(rows: string[][]): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map((r) => new TableRow({
      children: r.map((cell) => new TableCell({ children: [new Paragraph({ children: [new TextRun(cell)] })] })),
    })),
  })
}

export function buildContractDocx(input: ContractPaperInput): Document {
  const children: (Paragraph | Table)[] = [
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: input.title, bold: true, size: 40 })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: input.contractNo, color: '555555', size: 18 })] }),
    new Paragraph({ text: '' }),
  ]
  for (const cl of input.clauses) {
    children.push(new Paragraph({ children: [new TextRun({ text: decode(stripTags(cl.title)), bold: true })] }))
    for (const b of clauseBlocks(cl.html)) {
      children.push(b.type === 'table' ? docxTable(b.rows) : new Paragraph({ children: [new TextRun(b.text)] }))
    }
    children.push(new Paragraph({ text: '' }))
  }
  const date = value(input.fieldValues, 'contract.date') || CONTRACT_PAPER.dateBlank
  children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun(date)] }))
  children.push(new Paragraph({ text: '' }))
  for (const p of signatureParties(input)) {
    children.push(new Paragraph({ children: [new TextRun({ text: p.label, bold: true })] }))
    children.push(new Paragraph({ children: [new TextRun(`${CONTRACT_PAPER.name} ${p.name}`)] }))
    children.push(new Paragraph({ children: [new TextRun(`${CONTRACT_PAPER.address} ${p.address}`)] }))
    children.push(new Paragraph({ children: [new TextRun(`${CONTRACT_PAPER.ceo} ${p.ceo} ${markLabel(input)}`.replace(/\s+/g, ' '))] }))
    children.push(new Paragraph({ text: '' }))
  }
  children.push(new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: paperFooter(input), color: '777777', size: 16 })] }))
  return new Document({ sections: [{ children }] })
}

/** 내려받는 파일 이름 — 사람이 읽는 이름. 경로 문자는 뺀다 */
export function contractFileName(input: Pick<ContractPaperInput, 'contractNo' | 'versionNo'>, ext: 'pdf' | 'docx'): string {
  const safe = input.contractNo.replace(/[\\/:*?"<>|\s]+/g, '_')
  return `${safe}_${CONTRACT_PAPER.fileWord}_${CONTRACT_PAPER.fileVersion(input.versionNo)}.${ext}`
}
