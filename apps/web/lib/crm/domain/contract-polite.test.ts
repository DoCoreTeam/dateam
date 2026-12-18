import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toPoliteHtml, toPoliteClauses } from './contract-polite.ts'
import { sanitizeClauseHtml } from './contract-body.ts'

test('문장 끝 서술어를 「~합니다」 꼴로 바꾼다', () => {
  const cases: [string, string][] = [
    ['대가를 지급한다.', '대가를 지급합니다.'],
    ['효력이 생긴다.', '효력이 생깁니다.'],
    ['갑의 승인을 받는다.', '갑의 승인을 받습니다.'],
    ['권리가 있다.', '권리가 있습니다.'],
    ['책임이 없다.', '책임이 없습니다.'],
    ['용역의 범위는 다음과 같다.', '용역의 범위는 다음과 같습니다.'],
    ['계약은 해지된다.', '계약은 해지됩니다.'],
    ['갑의 지시에 따른다.', '갑의 지시에 따릅니다.'],
    ['제3자에게 넘기지 아니한다.', '제3자에게 넘기지 아니합니다.'],
    ['이 계약의 일부이다.', '이 계약의 일부입니다.'],
    ['의무를 지지 않는다.', '의무를 지지 않습니다.'],
    ['쌍방이 합의하였다.', '쌍방이 합의하였습니다.'],
    ['(이하 "갑"이라 한다)', '(이하 "갑"이라 합니다)'],
    ['기간은 1년으로 한다', '기간은 1년으로 합니다'],
  ]
  for (const [from, to] of cases) assert.equal(toPoliteHtml(`<p>${from}</p>`), `<p>${to}</p>`, from)
})

test('문장 안 꼴과 이미 높인 문장과 태그 속성은 그대로다', () => {
  const keep = '<p>지급한다고 본다면 이 조를 따릅니다. 다음 각 호와 같습니다.</p><table><tr><td data-x="한다.">구분</td></tr></table>'
  assert.equal(toPoliteHtml(keep), keep)
  assert.equal(toPoliteHtml(toPoliteHtml('<p>지급한다.</p>')), '<p>지급합니다.</p>', '두 번 돌려도 같다')
})

test('조항 제목은 두고 본문만 바꾸고, 바뀐 HTML 은 조항 허용 목록을 지난다', () => {
  const [c] = toPoliteClauses([{ id: 'c1', title: '제1조 (목적)', html: '<p><strong>목적</strong>을 정한다.</p><ol><li>갑은 지급한다.</li></ol>', origin: 'template' }])
  assert.equal(c.title, '제1조 (목적)')
  assert.equal(c.html, '<p><strong>목적</strong>을 정합니다.</p><ol><li>갑은 지급합니다.</li></ol>')
  assert.equal(sanitizeClauseHtml(c.html), c.html)
})

test('계약서 저장과 템플릿 고치기가 polite 를 받아 같은 함수로 바꾼다, 화면 단추도 같은 함수다', async () => {
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const src = (p: string) => readFileSync(join(import.meta.dirname, '../../..', p), 'utf8')
  assert.match(src('lib/crm/services/contract.ts'), /input\.polite === true \? toPoliteClauses\(nextBody \?\? cur\.body\)/)
  assert.match(src('lib/crm/services/contract-template.ts'), /input\.polite === true\) data\.draftBody = toPoliteClauses\(/)
  assert.match(src('app/(crm)/crm/contracts/[id]/ContractEditModal.tsx'), /toPoliteClauses\(cs\)/)
  assert.match(src('app/(crm)/crm/settings/ContractTemplatesCard.tsx'), /toPoliteClauses\(draft\.clauses\)/)
})
