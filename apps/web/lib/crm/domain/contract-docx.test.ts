import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inflateRawSync } from 'node:zlib'
import { Packer } from 'docx'
import { blockIndent, buildContractDocx, clauseBlocks, imageSize } from './contract-docx.ts'
import { PAGE } from './contract-layout.ts'
import { contractFonts } from '../../export/contract-font.ts'
import type { ContractPaperInput } from './contract-paper.ts'

const fv = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, value]) => [k, { value, source: 'manual' as const }]))

/** 1x1 PNG */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function input(over: Partial<ContractPaperInput> = {}): ContractPaperInput {
  return {
    contractNo: 'CT-7', title: '개발 용역 계약서', versionNo: 1,
    clauses: [
      { id: 'a', title: '제1장 총칙', html: '' },
      { id: 'b', title: '', html: '<p>갑: 고객사 (이하 갑)</p><p>을: 공급사 (이하 을)</p>' },
      { id: 'c', title: '제1조 (목적)', html: '<p>이 계약은 <strong>용역</strong>을 정합니다.</p><ol><li>하나</li><li>둘</li></ol><ul><li>가</li></ul>' },
    ],
    fieldValues: fv({
      'customer.name': '고객사', 'customer.bizNo': '111', 'customer.address': '서울', 'customer.ceo': '김갑',
      'supplier.name': '공급사', 'supplier.bizNo': '222', 'supplier.address': '부산', 'supplier.ceo': '이을',
      'contract.amount': '1000000', 'contract.start': '2026-01-01', 'contract.end': '2026-12-31', 'contract.date': '2026-12-18',
    }),
    signature: null, logo: PNG, draftDate: '2026-12-18', annexes: ['과업지시서'],
    ...over,
  }
}

function unzip(zip: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let p = zip.readUInt32LE(eocd + 16)
  const count = zip.readUInt16LE(eocd + 10)
  for (let i = 0; i < count; i += 1) {
    const method = zip.readUInt16LE(p + 10)
    const size = zip.readUInt32LE(p + 20)
    const nameLen = zip.readUInt16LE(p + 28)
    const extraLen = zip.readUInt16LE(p + 30)
    const commentLen = zip.readUInt16LE(p + 32)
    const local = zip.readUInt32LE(p + 42)
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const raw = zip.subarray(start, start + size)
    out.set(name, method === 0 ? raw : inflateRawSync(raw))
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

async function parts(over: Partial<ContractPaperInput> = {}, withFonts = true) {
  const fonts = withFonts ? await contractFonts('개발 용역 계약서 고객사 공급사') : undefined
  const z = unzip(Buffer.from(await Packer.toBuffer(buildContractDocx(input(over), fonts))))
  const text = (n: string): string => z.get(n)?.toString('utf8') ?? ''
  return { z, text }
}

const TW = 1440 / 25.4

test('쪽 크기와 여백은 PDF 와 같은 PAGE 값이다', async () => {
  const { text } = await parts()
  const doc = text('word/document.xml')
  assert.match(doc, new RegExp(`<w:pgSz w:w="${Math.round(PAGE.widthMm * TW)}" w:h="${Math.round(PAGE.heightMm * TW)}"`))
  assert.match(doc, new RegExp(`w:top="${Math.round(PAGE.marginTopMm * TW)}"`))
  assert.match(doc, new RegExp(`w:left="${Math.round(PAGE.marginLeftMm * TW)}"`))
})

test('PDF 와 같은 글꼴 조각 두 벌을 품는다', async () => {
  const { z, text } = await parts()
  const ft = text('word/fontTable.xml')
  assert.match(ft, /<w:font w:name="Pretendard">[\s\S]*?<w:embedRegular /)
  assert.match(ft, /<w:font w:name="Pretendard Bold">[\s\S]*?<w:embedRegular /)
  assert.equal([...z.keys()].filter((k) => k.startsWith('word/fonts/') && k.endsWith('.odttf')).length, 2)
  assert.match(text('word/styles.xml'), /w:eastAsia="Pretendard"/)
})

test('장 제목은 Heading1, 조 제목은 Heading2, 제목은 Title 스타일이다', async () => {
  const doc = (await parts()).text('word/document.xml')
  const styled = (style: string): string[] => [...doc.matchAll(new RegExp(`<w:p>(?:(?!</w:p>).)*?<w:pStyle w:val="${style}"/>(?:(?!</w:p>).)*?</w:p>`, 'gs'))]
    .map((m) => [...m[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(''))
  assert.deepEqual(styled('Title'), ['개발 용역 계약서'])
  assert.deepEqual(styled('Heading1'), ['제1장 총칙'])
  assert.deepEqual(styled('Heading2'), ['제1조 (목적)', '별첨'])
})

test('머리말은 로고 그림과 초안 표시 계약번호, 간인 틀이고 바닥글은 제목과 쪽 N / M 이다', async () => {
  const { z, text } = await parts()
  const head = text('word/header1.xml')
  assert.match(head, /<a:blip r:embed=/)
  assert.match(head, /초안 2026-12-18   CT-7/)
  assert.match(head, /<w:framePr [^>]*w:hAnchor="page"[^>]*w:vAnchor="page"/)
  assert.match(head, />간인</)
  assert.ok([...z.keys()].some((k) => k.startsWith('word/media/')))
  const foot = text('word/footer1.xml')
  assert.match(foot, />개발 용역 계약서</)
  assert.match(foot, /쪽 /)
  assert.match(foot, /PAGE/)
  assert.match(foot, /NUMPAGES/)
  assert.equal((head + foot).includes('·'), false)
})

test('체결 뒤에는 초안 표시가 빠진다', async () => {
  assert.equal((await parts({ draftDate: null }, false)).text('word/header1.xml').includes('초안'), false)
})

test('서명란은 본문 첫 문장의 갑 을 차례이고 직인 자리가 있다', async () => {
  const doc = (await parts()).text('word/document.xml')
  const texts = [...doc.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1])
  const i = texts.lastIndexOf('2026년 12월 18일')
  const after = texts.slice(i + 1)
  assert.deepEqual(after.filter((t) => t === '갑' || t === '을'), ['갑', '을'])
  assert.equal(after[after.indexOf('갑') + 1], '상호 고객사')
  assert.equal(after.filter((t) => t === '직인').length, 2)
})

test('조항의 굵은 글과 목록 표지가 남는다', () => {
  const b = clauseBlocks('<p>이 계약은 <strong>용역</strong>을 정합니다.</p><ol><li>하나</li><li>둘</li></ol><ul><li>가</li></ul>')
  assert.deepEqual(b.map((x) => (x.type === 'p' ? x.text : '')), ['이 계약은 용역을 정합니다.', '1. 하나', '2. 둘', '- 가'])
  const first = b[0]
  assert.ok(first.type === 'p' && first.runs.some((r) => r.bold && r.text === '용역'))
  assert.ok(b[1].type === 'p' && b[1].indent)
})

test('로고 픽셀 크기를 읽는다', () => {
  assert.deepEqual(imageSize(Buffer.from(PNG.split(',')[1], 'base64')), { width: 1, height: 1 })
  assert.equal(imageSize(Buffer.from('nope')), null)
})

test('항은 34pt 내어쓰기 17pt, 호는 56pt 내어쓰기 16pt 로 docx 문단에 든다 (P0190 I05a)', () => {
  assert.deepEqual(blockIndent('① 첫째 항', false), { left: 680, hanging: 340 })
  assert.deepEqual(blockIndent('1. 첫째 호', true), { left: 1120, hanging: 320 })
  assert.equal(blockIndent('그냥 문단', false), undefined)
})
