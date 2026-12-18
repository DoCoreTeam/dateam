/**
 * 계약서 내보내기 — 버전 하나를 PDF, Word, 미리보기 HTML 로 (P0132 I12, P0189 I04)
 *
 * **버전을 고른다.** 번호를 안 주면 지금 버전이다. 보낸 버전과 지금 버전이 다를 수 있으므로
 * 「보낸 그 종이」를 다시 받으려면 번호로 굽는다. 버전은 한 번 쓰면 안 바뀌니 같은 번호는 같은 종이다.
 *
 * **재료는 한 자리에서 모은다.** 우리 회사 상호 사업자등록번호 주소 대표자와 로고는 설정에서,
 * 상대 회사는 당사자 스냅샷에서 빈 칸만 채운다 (계약서에 적은 값이 이긴다).
 * 작성 중이면 머리말에 초안과 그 버전을 만든 날을 싣고, 체결하면 빠진다.
 *
 * **파일은 빈칸이 있으면 안 나간다.** 당사자 넷(갑 을 각각), 계약금액, 계약기간, 체결일 가운데
 * 빈 칸이 있으면 막고 빠진 칸을 말한다. 상대 회신을 기다리는 칸은 「협의 후 기재」로 채우면 나간다.
 * 미리보기(html)는 막지 않는다, 빈칸을 보고 채우는 화면이기 때문이다.
 *
 * **굽는 일은 render-document 한 자리를 지난다.** 서버 크로미움에는 한글 자형이 없어서,
 * 크로미움을 따로 부르면 계약서만 빈칸으로 나간다(headless-font 가드가 막는다).
 * 그 모듈은 server-only 라 여기서는 필요할 때만 읽는다 — 이 파일이 시험에서 열리게.
 */

import { Packer } from 'docx'
import type { CrmDb } from '../db/client.ts'
import { CrmError } from '../domain/errors.ts'
import { contractFileName, contractPaperHtml, type ContractPaperInput } from '../domain/contract-paper.ts'
import { buildContractDocx } from '../domain/contract-docx.ts'
import { missingFields } from '../domain/contract-layout.ts'
import { blankLabel, unfilledBlanks, type FieldValues } from '../domain/contract-fields.ts'
import { findContract, getContractVersion, renderClauses } from './contract.ts'
import { listParties } from './contract-party.ts'
import { listAttachments } from './attachment.ts'
import { readQuoteImages, readQuoteSupplier } from './setting.ts'
import { CONTRACT_LAYOUT, CONTRACT_MSG, CONTRACT_PAPER } from '../../terms/contract-doc.ts'
import { kstDateKey } from '../../datetime/kst.ts'

export const CONTRACT_EXPORT_FORMATS = ['pdf', 'docx', 'html'] as const
export type ContractExportFormat = (typeof CONTRACT_EXPORT_FORMATS)[number]

const CONTENT_TYPE: Record<ContractExportFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  html: 'text/html; charset=utf-8',
}

export function parseExportFormat(raw: string | null): ContractExportFormat {
  const f = CONTRACT_EXPORT_FORMATS.find((x) => x === raw)
  if (!f) throw new CrmError('VALIDATION_FAILED', CONTRACT_PAPER.badFormat, { field: 'format' })
  return f
}

/** 빈 값은 지금 버전(null). 숫자가 아니면 막는다 — 조용히 지금 버전으로 굽으면 다른 종이가 나간다 */
export function parseVersionNo(raw: string | null): number | null {
  if (raw === null || raw === '') return null
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) throw new CrmError('VALIDATION_FAILED', CONTRACT_MSG.badVersionNo, { field: 'version' })
  return n
}

const PARTY_KEYS = ['name', 'bizNo', 'address', 'ceo'] as const
type PartyKey = (typeof PARTY_KEYS)[number]
type Side = 'supplier' | 'customer'

export interface ExportParty {
  role: string
  isSelf: boolean
  snapshot: Partial<Record<PartyKey, string>>
}

/**
 * 당사자 칸의 빈 곳을 회사 정보로 채운다 — 계약서에 적은 값은 그대로 둔다.
 *
 * 어느 칸이 우리인가는 autoValuesFromParties 와 같은 약속을 따른다:
 * 공급 관계면 역할(공급자 고객)대로, 아니면 우리가 고객 칸이고 첫 상대가 공급자 칸이다.
 */
export function fillPartyValues(fv: FieldValues, parties: readonly ExportParty[], self: Partial<Record<PartyKey, string>>): FieldValues {
  const supplying = parties.some((p) => p.role === 'SUPPLIER' || p.role === 'CUSTOMER')
  const sideOf = (p: ExportParty): Side | null => {
    if (supplying) return p.role === 'SUPPLIER' ? 'supplier' : p.role === 'CUSTOMER' ? 'customer' : null
    return p.isSelf ? 'customer' : 'supplier'
  }
  const source: Partial<Record<Side, Partial<Record<PartyKey, string>>>> = {}
  for (const p of parties) {
    const side = sideOf(p)
    if (!side || source[side]) continue
    source[side] = p.isSelf ? { ...p.snapshot, ...pickFilled(self) } : p.snapshot
  }
  const out: FieldValues = { ...fv }
  for (const side of ['supplier', 'customer'] as const) {
    for (const k of PARTY_KEYS) {
      const key = `${side}.${k}`
      const have = (out[key]?.value ?? '').trim()
      const fill = (source[side]?.[k] ?? '').trim()
      if (!have && fill) out[key] = { value: fill, source: 'auto' }
    }
  }
  return out
}

/** 우리가 선 칸 — fillPartyValues 와 같은 약속, 우리 당사자가 없으면 null */
export function selfSideOf(parties: readonly ExportParty[]): Side | null {
  const self = parties.find((p) => p.isSelf)
  if (!self) return null
  const supplying = parties.some((p) => p.role === 'SUPPLIER' || p.role === 'CUSTOMER')
  if (!supplying) return 'customer'
  return self.role === 'SUPPLIER' ? 'supplier' : self.role === 'CUSTOMER' ? 'customer' : null
}

const pickFilled = (o: Partial<Record<PartyKey, string>>): Partial<Record<PartyKey, string>> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'string' && v.trim() !== '')) as Partial<Record<PartyKey, string>>

const snapshotOf = (raw: unknown): Partial<Record<PartyKey, string>> => {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return Object.fromEntries(PARTY_KEYS.map((k) => [k, typeof o[k] === 'string' ? (o[k] as string) : ''])) as Partial<Record<PartyKey, string>>
}

export interface AnnexFile {
  fileName: string
  kind: string
  createdAt: Date
}

/**
 * 별첨 이름 — 계약에 올린 파일을 올린 차례대로, 견적으로 만든 계약이면 끝에 견적서.
 * 서명본(종류 계약서)은 별첨이 아니라 이 종이 자체라 안 센다.
 */
export function annexNames(files: readonly AnnexFile[], hasQuote: boolean): string[] {
  const names = [...files]
    .filter((f) => f.kind !== 'CONTRACT')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((f) => f.fileName.replace(/\.[A-Za-z0-9]{1,5}$/, '').trim())
    .filter((n) => n !== '')
  return hasQuote ? [...names, CONTRACT_LAYOUT.annexQuote] : names
}

/** 굽는 재료 — 화면 미리보기와 파일이 이 하나를 쓴다 */
export async function loadContractPaper(db: CrmDb, contractId: string, versionNo: number | null): Promise<ContractPaperInput> {
  const contract = await findContract(db, contractId)
  const v = await getContractVersion(db, contractId, versionNo ?? contract.currentVersionNo)
  const [parties, supplier, images, files] = await Promise.all([
    listParties(db, contractId), readQuoteSupplier(db), readQuoteImages(db), listAttachments(db, 'CONTRACT', contractId),
  ])
  const exportParties = parties.map((p) => ({ role: p.role, isSelf: p.isSelf, snapshot: snapshotOf(p.snapshot) }))
  const fieldValues = fillPartyValues(
    v.fieldValues,
    exportParties,
    { name: supplier.name, bizNo: supplier.bizNo, address: supplier.address, ceo: supplier.ceo },
  )
  return {
    contractNo: contract.contractNo,
    title: contract.title,
    versionNo: v.versionNo,
    clauses: renderClauses(v.body, fieldValues, v.quoteSnapshot),
    fieldValues,
    signature: v.signatureSnapshot
      ? { partyA: v.signatureSnapshot.partyA, partyB: v.signatureSnapshot.partyB, mark: v.signatureSnapshot.mark, showCeo: v.signatureSnapshot.showCeo }
      : null,
    logo: images.logo,
    seal: images.seal,
    selfSide: selfSideOf(exportParties),
    draftDate: contract.status === 'DRAFT' ? kstDateKey(v.createdAt.toISOString()) : null,
    annexes: annexNames(files, contract.quoteId !== null),
  }
}

/** 파일로 내보내기 전에 빈칸을 막는다 */
export function assertExportable(paper: ContractPaperInput): void {
  // 정해진 칸에 더해 본문 대괄호 칸(I08a)도 센다 — 「[갑배분율]」이 그대로 종이에 남지 않게
  const blanks = unfilledBlanks(paper.clauses.map((c) => c.html).join('')).map(blankLabel)
  const missing = [...missingFields(paper), ...blanks]
  if (missing.length > 0) {
    throw new CrmError('VALIDATION_FAILED', CONTRACT_LAYOUT.missing(missing.join(', ')), { field: 'fieldValues', missing })
  }
}

export interface ContractFile {
  body: Uint8Array | string
  contentType: string
  fileName: string
  versionNo: number
}

/** 종이에 쓰인 글자 — 글꼴 조각을 이것만큼 자른다 */
const paperText = (paper: ContractPaperInput): string => contractPaperHtml(paper).replace(/<[^>]+>/g, '')

export async function exportContract(
  db: CrmDb, contractId: string, opts: { format: ContractExportFormat; versionNo: number | null },
): Promise<ContractFile> {
  const paper = await loadContractPaper(db, contractId, opts.versionNo)
  const base = { contentType: CONTENT_TYPE[opts.format], versionNo: paper.versionNo }
  if (opts.format === 'html') {
    return { ...base, body: contractPaperHtml(paper), fileName: contractFileName(paper, 'pdf').replace(/\.pdf$/, '.html') }
  }
  assertExportable(paper)
  const { contractFonts } = await import('../../export/contract-font.ts')
  const fonts = await contractFonts(paperText(paper))
  if (opts.format === 'docx') {
    const buf = await Packer.toBuffer(buildContractDocx(paper, fonts))
    return { ...base, body: new Uint8Array(buf), fileName: contractFileName(paper, 'docx') }
  }
  const { renderDocument } = await import('../../export/render-document.ts')
  const html = contractPaperHtml(paper, { family: fonts.family, regular: fonts.regular.toString('base64'), bold: fonts.bold.toString('base64') })
  const bytes = await renderDocument({ html, format: 'pdf', route: 'crm/contracts/export', cssPage: true })
  return { ...base, body: bytes, fileName: contractFileName(paper, 'pdf') }
}
