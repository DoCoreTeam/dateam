/**
 * docx 계약서를 조문과 서식째 조항으로 (P0189 I07)
 *
 * **글만 뽑으면 서식이 사라진다.** 지금까지는 파일을 글자로 읽어 줄마다 문단을 만들었다.
 * 굵은 글, 표, 번호 목록이 다 평문이 되어 회사가 실제로 쓰던 양식과 달라졌다.
 * docx 는 mammoth 로 HTML 을 얻고, 위층 덩어리(문단 표 목록)를 차례로 훑어 「제N조」 문단에서 조항을 끊는다.
 * 조항 나누기 규칙(제목 가르기, 날인부 떼기)은 글 경로(contract-from-file.ts)와 같은 것을 쓴다.
 *
 * 나온 HTML 은 조항 허용 목록(sanitizeClauseHtml)을 지난다 — 그림 링크 스크립트는 남지 않는다(보안 S4).
 */

import mammoth from 'mammoth'
import { MAX_CLAUSES, sanitizeClauseHtml, stripTags, type Clause } from '../domain/contract-body.ts'
import { escapeHtml } from '../domain/contract-fields.ts'
import { CLAUSE_HEAD, SIGN_START, splitHead } from './contract-from-file.ts'

/** 장 머리 — 「제1장 총칙」 은 본문 없는 장 제목 조항이 된다 */
const CHAPTER_HEAD = /^\s*제\s*\d+\s*장/
const BLOCK_TAGS = ['p', 'table', 'ol', 'ul', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote']

interface Block { html: string; text: string }

/** mammoth HTML 의 위층 덩어리 — 같은 이름 태그가 안에 또 있어도(표 안 표) 짝을 맞춰 자른다 */
export function topBlocks(html: string): Block[] {
  const out: Block[] = []
  const open = new RegExp(`<(${BLOCK_TAGS.join('|')})(?=[\\s>])[^>]*>`, 'gi')
  let m: RegExpExecArray | null
  while ((m = open.exec(html)) !== null) {
    const tag = m[1].toLowerCase()
    const end = closingOf(html, tag, m.index + m[0].length)
    const piece = html.slice(m.index, end)
    out.push({ html: piece, text: stripTags(piece).replace(/\s+/g, ' ').trim() })
    open.lastIndex = end
  }
  return out
}

function closingOf(html: string, tag: string, from: number): number {
  const re = new RegExp(`<(/?)${tag}(?=[\\s>])[^>]*>`, 'gi')
  re.lastIndex = from
  let depth = 1
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    depth += m[1] ? -1 : 1
    if (depth === 0) return m.index + m[0].length
  }
  return html.length
}

interface Group { title: string; blocks: string[] }

/** 덩어리를 조항으로 묶는다 — 제N조 문단이 새 조항, 그 앞 글은 제목 없는 조항 */
export function groupBlocks(blocks: readonly Block[]): Group[] {
  const groups: Group[] = []
  let cur: Group = { title: '', blocks: [] }
  const push = (): void => { if (cur.title || cur.blocks.length > 0) groups.push(cur) }
  for (const b of blocks) {
    if (b.text === '') continue
    const isPara = /^<(p|h\d)[\s>]/i.test(b.html)
    if (isPara && CHAPTER_HEAD.test(b.text) && !CLAUSE_HEAD.test(b.text)) {
      push()
      groups.push({ title: b.text, blocks: [] })
      cur = { title: '', blocks: [] }
    } else if (isPara && CLAUSE_HEAD.test(b.text)) {
      push()
      const { title, rest } = splitHead(b.text)
      cur = { title, blocks: rest ? [`<p>${escapeHtml(rest)}</p>`] : [] }
    } else {
      cur.blocks.push(b.html)
    }
  }
  push()
  splitSignature(groups)
  return groups
}

/** 날인부를 마지막 조항에서 뗀다 — 글 경로와 같은 규칙, 마지막 제N조 안에서만 찾는다 */
function splitSignature(groups: Group[]): void {
  const last = groups[groups.length - 1]
  if (!last || !CLAUSE_HEAD.test(last.title)) return
  const at = last.blocks.findIndex((h) => SIGN_START.test(stripTags(h).replace(/\s+/g, '')))
  if (at < 0) return
  groups.push({ title: '', blocks: last.blocks.slice(at) })
  last.blocks = last.blocks.slice(0, at)
}

function toClauses(groups: readonly Group[]): Clause[] {
  const capped = groups.length > MAX_CLAUSES
    ? [...groups.slice(0, MAX_CLAUSES - 1), {
        title: groups[MAX_CLAUSES - 1].title,
        blocks: groups.slice(MAX_CLAUSES - 1).flatMap((g, i) => (i === 0 || !g.title ? g.blocks : [`<p>${escapeHtml(g.title)}</p>`, ...g.blocks])),
      }]
    : groups
  return capped.map((g, i) => ({
    id: `c${i + 1}`,
    title: g.title,
    html: sanitizeClauseHtml(g.blocks.join('')) || '<p></p>',
    origin: 'template' as const,
  }))
}

/** docx 바이트 → 조항. 그림은 버린다(계약서 본문 그림은 로고 도장 같은 것이라 양식이 아니다) */
export async function docxClauses(bytes: Uint8Array): Promise<Clause[]> {
  const { value } = await mammoth.convertToHtml(
    { buffer: Buffer.from(bytes) },
    { convertImage: mammoth.images.imgElement(async () => ({ src: '' })), ignoreEmptyParagraphs: true },
  )
  return toClauses(groupBlocks(topBlocks(value)))
}

/** 이 파일을 서식째 읽을 수 있나 — docx 만, 판정한 종류와 확장자로 */
export const isDocx = (kind: string, fileName: string): boolean => kind === 'ooxml' && /\.docx$/i.test(fileName)
