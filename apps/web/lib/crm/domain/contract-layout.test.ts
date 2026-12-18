import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  amountText, buildContractLayout, contractSubject, firstParty, outlineLevel, OUTLINE_INDENT, josa, koreanDate, missingFields, sectionLevel, splitAppendix, type ContractLayoutInput,
} from './contract-layout.ts'
import { CONTRACT_LAYOUT } from '../../terms/contract-doc.ts'
import type { FieldValues } from './contract-fields.ts'

const fv = (o: Record<string, string>): FieldValues =>
  Object.fromEntries(Object.entries(o).map(([k, value]) => [k, { value, source: 'manual' as const }]))

const FULL = {
  'customer.name': '데이터얼라이언스 주식회사', 'customer.bizNo': '415-81-56947', 'customer.address': '부산 남구', 'customer.ceo': '이광범',
  'supplier.name': '우연컴퍼니', 'supplier.bizNo': '123-45-67890', 'supplier.address': '경기 광명', 'supplier.ceo': '서명균',
  'contract.amount': '100,000,000원', 'contract.vat': CONTRACT_LAYOUT.vatExcluded,
  'contract.start': '2026-01-01', 'contract.end': '2026-12-31', 'contract.date': '2026-12-18',
}

const input = (clauses: { title: string; html: string }[], values: Record<string, string>): ContractLayoutInput => ({
  contractNo: 'CT-1', title: '개발 용역 계약서', versionNo: 1,
  clauses: clauses.map((c, i) => ({ id: String(i), ...c })), fieldValues: fv(values), signature: null,
})

test('고객을 갑이라 부른 본문은 고객이 서명란 앞이다', () => {
  const i = input([{ title: '', html: '<p>갑: 데이터얼라이언스 주식회사 (이하 갑)</p><p>을: 우연컴퍼니 (이하 을)</p>' }], FULL)
  assert.equal(firstParty(i.clauses, i.fieldValues), 'customer')
  const l = buildContractLayout(i)
  assert.deepEqual(l.signers.map((s) => [s.label, s.name]), [['갑', '데이터얼라이언스 주식회사'], ['을', '우연컴퍼니']])
})

test('공급자를 甲 이라 부른 본문은 공급자가 서명란 앞이다', () => {
  const i = input([{ title: '', html: '<p>업 체 명 우연컴퍼니</p><p>회 사</p><p>[甲]</p><p>성 명 데이터얼라이언스 주식회사</p><p>[乙]</p>' }], FULL)
  assert.equal(firstParty(i.clauses, i.fieldValues), 'supplier')
  assert.equal(buildContractLayout(i).signers[0].name, '우연컴퍼니')
})

test('이하 갑 표시가 뒤 당사자에 붙어 있으면 그쪽이 갑이다', () => {
  const i = input([{ title: '제1조 (목적)', html: '<p>우연컴퍼니(이하 을)와 데이터얼라이언스 주식회사(이하 갑)는</p>' }], FULL)
  assert.equal(firstParty(i.clauses, i.fieldValues), 'customer')
})

test('첫 쪽 차례는 전문 당사자 표 요약 표이다', () => {
  const l = buildContractLayout(input([{ title: '제1조 (목적)', html: '<p>목적</p>' }], FULL))
  assert.deepEqual(l.partyTable.head, ['구분', '상호', '사업자등록번호', '주소', '대표자'])
  assert.equal(l.partyTable.rows.length, 2)
  assert.deepEqual(l.summaryTable.map((r) => r[0]), ['계약명', '계약금액', '계약기간'])
  assert.equal(l.preamble, '갑과 을은 개발 용역에 관하여 다음과 같이 계약을 체결합니다.')
  assert.equal(l.date, '2026년 12월 18일')
})

test('금액은 한글과 숫자를 같이 쓰고 부가세를 붙인다', () => {
  assert.equal(amountText(fv({ 'contract.amount': '100000000', 'contract.vat': '부가세 별도' })), '금 일억원정(₩100,000,000) 부가세 별도')
  assert.equal(amountText(fv({ 'quote.total': '₩11,000,000' })), '금 일천일백만원정(₩11,000,000) 부가세 포함')
  assert.equal(amountText(fv({ 'contract.amount': CONTRACT_LAYOUT.pending })), CONTRACT_LAYOUT.pending)
  assert.equal(amountText(fv({ 'contract.amount': 'USD 1,000' })), 'USD 1,000')
})

test('빈칸 검사는 일곱 칸을 세고 협의 후 기재는 찬 칸이다', () => {
  assert.deepEqual(missingFields(input([], FULL)), [])
  const holes = missingFields(input([], { ...FULL, 'supplier.bizNo': '', 'contract.date': '', 'contract.amount': '' }))
  assert.deepEqual(holes, ['을 사업자등록번호', '계약금액', '체결일'])
  const pending = missingFields(input([], { ...FULL, 'supplier.bizNo': CONTRACT_LAYOUT.pending, 'contract.date': CONTRACT_LAYOUT.pending }))
  assert.deepEqual(pending, [])
  assert.equal(missingFields(input([], { ...FULL, 'contract.end': '' })).join(), '계약기간')
})

test('장 조 제목을 가른다', () => {
  assert.equal(sectionLevel('제 2 장 총칙'), 1)
  assert.equal(sectionLevel('제3조 (계약 기간)'), 2)
  assert.equal(sectionLevel(''), 0)
})

test('조사와 날짜', () => {
  assert.equal(josa('갑', '과', '와'), '과')
  assert.equal(josa('을', '이', '가'), '이')
  assert.equal(josa('주식회사', '과', '와'), '와')
  assert.equal(koreanDate('2026-03-05'), '2026년 3월 5일')
})

test('초안 표시와 별첨 목록, 로고는 그림 data URL 만', () => {
  const base = input([], FULL)
  const l = buildContractLayout({ ...base, draftDate: '2026-12-18', annexes: ['과업지시서', '견적서'], logo: 'data:image/png;base64,AAA' })
  assert.equal(l.header.draft, '초안 2026-12-18')
  assert.deepEqual(l.annexes, ['별첨 1. 과업지시서', '별첨 2. 견적서'])
  assert.equal(l.header.logo, 'data:image/png;base64,AAA')
  assert.equal(buildContractLayout({ ...base, logo: 'javascript:alert(1)' }).header.logo, null)
  assert.equal(buildContractLayout(base).header.draft, null)
})

test('시스템이 만드는 문장은 합니다 꼴이고 가운뎃점이 없다', () => {
  const l = buildContractLayout({ ...input([], FULL), annexes: ['a'], draftDate: '2026-12-18' })
  const all = [l.preamble, l.closing, l.annexHead, ...l.annexes, l.header.draft, CONTRACT_LAYOUT.missing('x')].join('\n')
  assert.equal((all.match(/한다\./g) ?? []).length, 0)
  assert.equal(all.includes('·'), false)
  assert.match(l.closing, /보관합니다\.$/)
})


test('서두는 「갑과 을은 ○○에 관하여」 꼴이고 이름과 제목을 되풀이하지 않는다 (P0190 I05)', () => {
  assert.equal(contractSubject('개발용역_계약서(공급사 개발 납품형)'), '개발용역')
  assert.equal(contractSubject('제휴사업_수익배분_계약서'), '제휴사업 수익배분')
  assert.equal(contractSubject('계약서'), '')
  const none = buildContractLayout({ ...input([], FULL), title: '계약서' })
  assert.equal(none.preamble, '갑과 을은 다음과 같이 계약을 체결합니다.')
})

test('끝 조항이 붙임이면 서명란 뒤로 뺀다 (P0190 I05)', () => {
  const l = buildContractLayout(input([
    { title: '제1조 (목적)', html: '<p>목적</p>' },
    { title: '붙임 1. 과업 범위', html: '<p>1. 일정</p>' },
    { title: '붙임 2. 일정과 제출물', html: '<p>2. 제출물</p>' },
  ], FULL))
  assert.deepEqual(l.sections.map((s) => s.title), ['제1조 (목적)'])
  assert.deepEqual(l.appendix.map((s) => s.title), ['붙임 1. 과업 범위', '붙임 2. 일정과 제출물'])
  assert.deepEqual(splitAppendix([{ level: 2, title: '붙임', html: '' }, { level: 2, title: '제9조 (기타)', html: '' }]).appendix, [])
})

test('직인은 우리 칸에만, 그림 data URL 만 찍는다 (P0190 I02)', () => {
  const base = input([], FULL)
  const l = buildContractLayout({ ...base, seal: 'data:image/png;base64,AAA', selfSide: 'supplier' })
  assert.deepEqual(l.signers.map((s) => [s.side, s.seal]), [['customer', null], ['supplier', 'data:image/png;base64,AAA']])
  assert.equal(buildContractLayout({ ...base, seal: 'javascript:x', selfSide: 'supplier' }).signers.every((s) => s.seal === null), true)
})

test('항은 동그라미 숫자, 호는 「1. 」 꼴로 가른다 (P0190 I05a)', () => {
  assert.equal(outlineLevel('① 을은 납품합니다.'), 'hang')
  assert.equal(outlineLevel('\xa0⑫ 열두째'), 'hang')
  assert.equal(outlineLevel('1. 과업 범위'), 'ho')
  assert.equal(outlineLevel('12. 열두째 호'), 'ho')
  assert.equal(outlineLevel('2026. 12. 19 에'), null)
  assert.equal(outlineLevel('제1조 목적'), null)
  assert.deepEqual(OUTLINE_INDENT, { hang: { leftPt: 34, firstLinePt: -17 }, ho: { leftPt: 56, firstLinePt: -16 } })
})
