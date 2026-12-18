import { test } from 'node:test'
import assert from 'node:assert/strict'
import { annexNames, assertExportable, exportContract, fillPartyValues, loadContractPaper } from './contract-export.ts'
import { CrmError } from '../domain/errors.ts'
import { CONTRACT_LAYOUT } from '../../terms/contract-doc.ts'
import type { FieldValues } from '../domain/contract-fields.ts'

const fv = (o: Record<string, string>): FieldValues =>
  Object.fromEntries(Object.entries(o).map(([k, value]) => [k, { value, source: 'manual' as const }]))

const SELF = { name: '데이터얼라이언스', bizNo: '415-81-56947', address: '부산 남구', ceo: '이광범' }

test('우리 칸은 설정에서, 상대 칸은 당사자 스냅샷에서 빈 곳만 채운다', () => {
  const out = fillPartyValues(
    fv({ 'customer.name': '데이터얼라이언스 주식회사', 'supplier.address': '경기 광명' }),
    [
      { role: 'CUSTOMER', isSelf: true, snapshot: { name: '데이터얼라이언스 주식회사' } },
      { role: 'SUPPLIER', isSelf: false, snapshot: { name: '우연컴퍼니', bizNo: '123-45-67890', address: '옛 주소', ceo: '서명균' } },
    ],
    SELF,
  )
  assert.equal(out['customer.name'].value, '데이터얼라이언스 주식회사', '계약서에 적은 값이 이긴다')
  assert.equal(out['customer.bizNo'].value, '415-81-56947')
  assert.equal(out['customer.address'].value, '부산 남구')
  assert.equal(out['customer.ceo'].value, '이광범')
  assert.equal(out['supplier.bizNo'].value, '123-45-67890')
  assert.equal(out['supplier.address'].value, '경기 광명', '계약서에 적은 값이 이긴다')
  assert.equal(out['supplier.ceo'].value, '서명균')
})

test('공급 관계가 아니면 우리가 고객 칸이다', () => {
  const out = fillPartyValues(fv({}), [
    { role: 'PARTNER', isSelf: true, snapshot: {} },
    { role: 'PARTNER', isSelf: false, snapshot: { name: '제휴사', ceo: '박병' } },
  ], SELF)
  assert.equal(out['customer.name'].value, '데이터얼라이언스')
  assert.equal(out['supplier.name'].value, '제휴사')
})

const FULL = {
  'customer.name': 'A', 'customer.bizNo': '1', 'customer.address': 'a', 'customer.ceo': 'x',
  'supplier.name': 'B', 'supplier.bizNo': '2', 'supplier.address': 'b', 'supplier.ceo': 'y',
  'contract.amount': '1000', 'contract.start': '2026-01-01', 'contract.end': '2026-12-31', 'contract.date': '2026-12-18',
}

test('빈칸이 있으면 파일 내보내기를 막고 빠진 칸을 말한다', () => {
  const paper = { contractNo: 'C', title: 'T', versionNo: 1, clauses: [], fieldValues: fv({ ...FULL, 'supplier.bizNo': '', 'contract.date': '' }), signature: null }
  assert.throws(() => assertExportable(paper), (e) => {
    assert.ok(e instanceof CrmError)
    assert.equal(e.code, 'VALIDATION_FAILED')
    assert.equal(e.status, 400)
    assert.deepEqual(e.details.missing, ['을 사업자등록번호', '체결일'])
    assert.match(e.message, /을 사업자등록번호, 체결일/)
    return true
  })
  assertExportable({ ...paper, fieldValues: fv({ ...FULL, 'supplier.bizNo': CONTRACT_LAYOUT.pending, 'contract.date': CONTRACT_LAYOUT.pending }) })
})

function fakeDb(status: string, values: Record<string, string>) {
  return {
    crmContract: {
      findFirst: async () => ({ id: 'k1', contractNo: 'CT-1', title: '용역 계약서', currentVersionNo: 1, totalMinor: null, status, quoteId: 'q1' }),
    },
    crmAttachment: {
      findMany: async () => [
        { id: 'a2', fileName: '서명본.pdf', kind: 'CONTRACT', createdAt: new Date('2026-12-03') },
        { id: 'a1', fileName: '과업지시서.docx', kind: 'OTHER', createdAt: new Date('2026-12-01') },
      ],
    },
    crmContractVersion: {
      findFirst: async () => ({
        versionNo: 1, kind: 'GENERATED', body: [{ id: 'c1', title: '제1조 (목적)', html: '<p>목적</p>' }],
        fieldValues: fv(values), quoteSnapshot: null, signatureSnapshot: null, createdAt: new Date('2026-12-17T16:30:00Z'),
      }),
    },
    crmContractParty: {
      findMany: async () => [
        { id: 'p1', role: 'SUPPLIER', isSelf: true, position: 0, companyId: null, snapshot: { name: 'B' } },
        { id: 'p2', role: 'CUSTOMER', isSelf: false, position: 1, companyId: null, snapshot: { name: 'A', bizNo: '9', address: 'z', ceo: 'q' } },
      ],
    },
    crmAppSetting: {
      findMany: async ({ where }: { where: { key: { in: string[] } } }) => [
        { scope: 'WORKSPACE', key: 'quote.supplier.logo', valueJson: 'data:image/png;base64,iVBORw0KGgo=' },
        { scope: 'WORKSPACE', key: 'quote.supplier.bizNo', valueJson: '415' },
        { scope: 'WORKSPACE', key: 'quote.supplier.address', valueJson: '부산' },
        { scope: 'WORKSPACE', key: 'quote.supplier.ceo', valueJson: '이광범' },
      ].filter((r) => where.key.in.includes(r.key)),
    },
  }
}

test('재료: 로고 원본, 회사 정보, 작성 중이면 그 버전을 만든 날(한국 날짜)이 초안이다', async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const p = await loadContractPaper(fakeDb('DRAFT', {}) as any, 'k1', null)
  assert.equal(p.logo, 'data:image/png;base64,iVBORw0KGgo=')
  assert.equal(p.draftDate, '2026-12-18')
  assert.equal(p.fieldValues['supplier.bizNo'].value, '415')
  assert.equal(p.fieldValues['supplier.address'].value, '부산')
  assert.equal(p.fieldValues['customer.bizNo'].value, '9')
  assert.deepEqual(p.annexes, ['과업지시서', '견적서'])
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const done = await loadContractPaper(fakeDb('CONCLUDED', {}) as any, 'k1', null)
  assert.equal(done.draftDate, null)
})

test('미리보기는 막지 않고 파일은 빈칸에서 막힌다', async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = fakeDb('DRAFT', {}) as any
  const html = await exportContract(db, 'k1', { format: 'html', versionNo: null })
  assert.equal(typeof html.body, 'string')
  await assert.rejects(exportContract(db, 'k1', { format: 'docx', versionNo: null }), (e) => e instanceof CrmError && e.status === 400)
})

test('빈칸이 없으면 docx 가 나온다', async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = fakeDb('DRAFT', { 'contract.amount': '1000', 'contract.start': '2026-01-01', 'contract.end': '2026-12-31', 'contract.date': '2026-12-18' }) as any
  const f = await exportContract(db, 'k1', { format: 'docx', versionNo: null })
  assert.ok(f.body instanceof Uint8Array && f.body.length > 1000)
  assert.match(f.fileName, /\.docx$/)
})

test('별첨은 올린 차례이고 서명본은 빼고 연결된 견적은 끝에 견적서다', () => {
  const at = (d: string) => new Date(d)
  assert.deepEqual(annexNames([
    { fileName: '보안서약서.pdf', kind: 'OTHER', createdAt: at('2026-12-05') },
    { fileName: '과업지시서.hwpx', kind: 'OTHER', createdAt: at('2026-12-01') },
    { fileName: '서명본.pdf', kind: 'CONTRACT', createdAt: at('2026-12-02') },
  ], true), ['과업지시서', '보안서약서', '견적서'])
  assert.deepEqual(annexNames([], false), [])
})
