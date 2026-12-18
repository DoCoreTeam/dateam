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

import { sanitizeClauseHtml } from './contract-body.ts'
import { escapeHtml } from './contract-fields.ts'
import { CONTRACT_LAYOUT, CONTRACT_PAPER } from '../../terms/contract-doc.ts'
import { EXPORT_FONT_STACK } from '../../export/font-subset.ts'
import {
  OUTLINE_INDENT, PAGE, PAGE_WORD, buildContractLayout, outlineLevel, type ContractLayout, type ContractLayoutInput, type ContractLayoutSignature,
} from './contract-layout.ts'

export type ContractPaperSignature = ContractLayoutSignature
export type ContractPaperInput = ContractLayoutInput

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

/** 항 호 문단에 들여쓰기 class 를 단다 — 거름망을 지난 뒤라 class 는 여기서만 붙는다 (P0190 I05a) */
export function outlineClasses(html: string): string {
  return html.replace(/<p>([\s\S]*?)<\/p>/g, (all, inner: string) => {
    const level = outlineLevel(inner.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' '))
    return level ? `<p class="${level}">${inner}</p>` : all
  })
}

function sectionsHtml(sections: ContractLayout['sections']): string {
  return sections.map((s) => {
    const h = s.level === 1 ? `<h2 class="chapter">${escapeHtml(s.title)}</h2>`
      : s.level === 2 ? `<h3 class="article">${escapeHtml(s.title)}</h3>` : ''
    return `<section class="clause">${h}${outlineClasses(sanitizeClauseHtml(s.html))}</section>`
  }).join('')
}

function signersHtml(l: ContractLayout): string {
  const cells = l.signers.map((s) => `<td class="signer">`
    + `<p class="role">${escapeHtml(s.label)}</p>`
    + `<p>${CONTRACT_LAYOUT.colName} ${escapeHtml(s.name)}</p>`
    + `<p>${CONTRACT_LAYOUT.colAddress} ${escapeHtml(s.address)}</p>`
    + `<p>${CONTRACT_LAYOUT.colCeo} ${escapeHtml(s.ceo)} ${escapeHtml(l.markLabel)}</p>`
    + `</td><td class="seal">${s.seal ? `<img class="seal-img" src="${s.seal}" alt="">` : `<span>${escapeHtml(l.sealLabel)}</span>`}</td>`).join('')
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
    + sectionsHtml(l.sections)
    + annex
    + `<div class="sign-block"><p class="closing">${escapeHtml(l.closing)}</p>`
    + `<p class="date">${escapeHtml(l.date)}</p>${signersHtml(l)}</div>`
    + (l.appendix.length ? `<div class="appendix">${sectionsHtml(l.appendix)}</div>` : '')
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
.contract-paper { font-family: ${font}; color: #111; font-size: ${pt(PAGE.bodyPt)}; line-height: ${PAGE.lineHeight}; word-break: normal; line-break: auto; }
.contract-paper .paper-head { display: flex; justify-content: space-between; align-items: flex-end; font-size: ${pt(PAGE.smallPt)}; color: #444; margin-bottom: 4mm; }
.contract-paper .paper-head .logo { height: ${mm(PAGE.logoHeightMm)}; width: auto; }
.contract-paper .paper-head .draft { margin-right: 3mm; font-weight: 700; }
.contract-paper .no { margin: 0 0 2mm; font-size: ${pt(PAGE.smallPt)}; color: #444; }
.contract-paper h1 { font-size: ${pt(PAGE.titlePt)}; text-align: center; margin: 0 0 6mm; }
.contract-paper .preamble { margin: 0 0 4mm; }
.contract-paper p { margin: 0 0 1.5mm; }
.contract-paper p.hang { padding-left: ${pt(OUTLINE_INDENT.hang.leftPt)}; text-indent: ${pt(OUTLINE_INDENT.hang.firstLinePt)}; }
.contract-paper p.ho { padding-left: ${pt(OUTLINE_INDENT.ho.leftPt)}; text-indent: ${pt(OUTLINE_INDENT.ho.firstLinePt)}; }
.contract-paper table { width: 100%; table-layout: fixed; border-collapse: collapse; margin: 0 0 4mm; font-size: ${pt(PAGE.tablePt)}; }
.contract-paper th, .contract-paper td { border: 0.75pt solid #666; padding: 1.2mm 2mm; text-align: left; vertical-align: top; }
.contract-paper thead th, .contract-paper .summary th { background: #f2f2f2; font-weight: 700; }
.contract-paper .summary th { width: ${mm(PAGE.summaryHeadMm)}; }
.contract-paper h2.chapter { font-size: ${pt(PAGE.chapterPt)}; margin: 5mm 0 2mm; }
.contract-paper h3.article { font-size: ${pt(PAGE.articlePt)}; margin: 4mm 0 1.5mm; break-after: avoid; }
.contract-paper .field-empty { color: #b42318; }
.contract-paper .appendix { break-before: page; }
.contract-paper .sign-block { break-inside: avoid; margin-top: 6mm; }
.contract-paper .date { text-align: center; margin: 6mm 0; font-weight: 700; }
.contract-paper table.signers, .contract-paper table.signers td { border: 0; }
.contract-paper table.signers { font-size: ${pt(PAGE.bodyPt)}; }
.contract-paper td.signer { width: 33%; padding: 0 2mm 0 0; }
.contract-paper td.signer .role { font-weight: 700; }
.contract-paper td.seal { width: 17%; vertical-align: middle; }
.contract-paper td.seal .seal-img { width: ${mm(PAGE.sealMm)}; height: ${mm(PAGE.sealMm)}; object-fit: contain; }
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
// docx — 같은 모델을 contract-docx.ts 가 그린다
// ------------------------------------------------------------

export { buildContractDocx, clauseBlocks, type DocxBlock, type DocxFonts } from './contract-docx.ts'

/** 내려받는 파일 이름 — 사람이 읽는 이름. 경로 문자는 뺀다 */
export function contractFileName(input: Pick<ContractPaperInput, 'contractNo' | 'versionNo'>, ext: 'pdf' | 'docx'): string {
  const safe = input.contractNo.replace(/[\\/:*?"<>|\s]+/g, '_')
  return `${safe}_${CONTRACT_PAPER.fileWord}_${CONTRACT_PAPER.fileVersion(input.versionNo)}.${ext}`
}
