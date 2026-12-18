import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Document, Packer, Paragraph, Table, TableCell, TableRow, TextRun, HeadingLevel } from 'docx'
import { docxClauses, groupBlocks, isDocx, topBlocks } from './contract-docx-import.ts'
import { buildDraft } from './contract-from-file.ts'
import { checkTemplateKind, TEMPLATE_KINDS } from './contract-template.ts'
import { CrmError } from '../domain/errors.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CONTRACT_TEMPLATE_KIND, CONTRACT_TEMPLATE_KIND_KEYS } from '../../terms/contract-doc.ts'
import { sanitizeClauseHtml } from '../domain/contract-body.ts'

// 합성 견본 — 회사 실제 계약서 모양(굵은 제목, 원문자 항, 표, 날인부)을 지어서 만든다
async function sampleDocx(): Promise<Uint8Array> {
  const p = (text: string, bold = false) => new Paragraph({ children: [new TextRun({ text, bold })] })
  const doc = new Document({
    sections: [{
      children: [
        p('가나 용역 계약서', true),
        p('가나 주식회사(이하 「갑」)와 다라 주식회사(이하 「을」)는 다음과 같이 계약을 체결한다.'),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('제1장 총칙')] }),
        p('제1조 (목적)'),
        new Paragraph({ children: [new TextRun('이 계약은 '), new TextRun({ text: '용역', bold: true }), new TextRun(' 범위를 정한다.')] }),
        p('① 갑은 대가를 지급한다.'),
        p('② 을은 결과물을 낸다.'),
        new Table({ rows: [new TableRow({ children: [new TableCell({ children: [p('구분')] }), new TableCell({ children: [p('금액')] })] })] }),
        p('제2조 (기간) 계약기간은 1년으로 한다.'),
        p('이상과 같이 계약을 체결하고 기명날인한다.'),
        new Table({ rows: [new TableRow({ children: [new TableCell({ children: [p('갑')] }), new TableCell({ children: [p('을')] })] })] }),
      ],
    }],
  })
  return new Uint8Array(await Packer.toBuffer(doc))
}

test('docx 를 제N조 단위로 가르고 굵은 글 원문자 항 표가 HTML 에 남는다', async () => {
  const c = await docxClauses(await sampleDocx())
  assert.deepEqual(c.map((x) => x.title), ['', '제1장 총칙', '제1조 (목적)', '제2조 (기간)', ''])
  assert.match(c[0].html, /<strong>가나 용역 계약서<\/strong>/)
  const art1 = c[2].html
  assert.match(art1, /이 계약은 <strong>용역<\/strong> 범위를 정한다/)
  assert.match(art1, /<p>① 갑은 대가를 지급한다\.<\/p><p>② 을은/)
  assert.match(art1, /<table>[\s\S]*<td><p>구분<\/p><\/td>[\s\S]*<\/table>/)
  assert.equal(c[1].html, '<p></p>', '장 제목은 본문 없는 조항')
  assert.equal(c[3].html, '<p>계약기간은 1년으로 한다.</p>', '한 줄 조항은 제목과 본문을 가른다')
  assert.match(c[4].html, /^<p>이상과 같이/, '날인부는 마지막 조항에서 떨어진다')
  assert.match(c[4].html, /<table>/)
  assert.ok(c.every((x) => x.origin === 'template' && /^c\d+$/.test(x.id)))
  // 조항 허용 목록을 지난 모양이다 — 다시 정리해도 같다(보안 S4)
  for (const x of c) assert.equal(sanitizeClauseHtml(x.html), x.html)
})

test('표 안의 표도 짝을 맞춰 한 덩어리로 자른다', () => {
  const b = topBlocks('<table><tr><td><table><tr><td>안</td></tr></table></td></tr></table><p>다음</p>')
  assert.equal(b.length, 2)
  assert.match(b[0].html, /^<table>[\s\S]*<\/table><\/td><\/tr><\/table>$/)
  assert.equal(b[1].text, '다음')
})

test('docx 만 서식째 읽고, 읽은 조항이 있으면 글 경로 대신 그것을 쓴다', async () => {
  assert.equal(isDocx('ooxml', '계약서.docx'), true)
  assert.equal(isDocx('ooxml', '견적.xlsx'), false)
  assert.equal(isDocx('pdf', '계약서.docx'), false)
  const clauses = [{ id: 'c1', title: '제1조 (목적)', html: '<p><strong>굵게</strong></p>', origin: 'template' as const }]
  const d = await buildDraft({ fileName: '계약서.docx', text: '제1조 (목적)\n굵게', truncated: false, kind: 'ooxml', clauses }, async () => ({ suggestions: [], runId: null }))
  assert.match(d.clauses[0].html, /<strong>굵게<\/strong>/)
})

test('템플릿 종류는 용역 제휴 비밀유지 셋만 받는다', () => {
  assert.deepEqual([...TEMPLATE_KINDS], ['SERVICE', 'PARTNERSHIP', 'NDA'])
  assert.equal(checkTemplateKind('NDA'), 'NDA')
  assert.equal(checkTemplateKind(''), null)
  assert.equal(checkTemplateKind(null), null)
  assert.throws(() => checkTemplateKind('LEASE'), (e) => e instanceof CrmError && e.code === 'VALIDATION_FAILED')
})

test('화면 셋이 같은 종류 목록을 쓴다 — 파일로 만들기, 템플릿 고치기, 계약서 만들기', () => {
  const app = (p: string) => readFileSync(join(import.meta.dirname, '../../../app/(crm)/crm', p), 'utf8')
  assert.deepEqual(Object.keys(CONTRACT_TEMPLATE_KIND), [...CONTRACT_TEMPLATE_KIND_KEYS])
  assert.match(app('settings/ContractTemplateFromFile.tsx'), /form\.append\('kind', kind\)/)
  assert.match(app('settings/ContractTemplateFromFile.tsx'), /CONTRACT_TEMPLATE_KIND_KEYS\.map/)
  assert.match(app('settings/ContractTemplatesCard.tsx'), /kind: d\.kind \|\| null/)
  assert.match(app('settings/ContractTemplatesCard.tsx'), /CONTRACT_TEMPLATE_KIND_KEYS\.map/)
  assert.match(app('contracts/ContractCreateModal.tsx'), /\{templateLabel\(t\)\}/)
})
