/**
 * 계약 문장을 「~합니다」 꼴로 바꾼다 (P0189 I08b)
 *
 * 템플릿과 계약서 본문은 「~한다」 꼴로 들어온 양식이 많다. 사람이 조항마다 고치면 빠뜨리는 줄이 생기니
 * 문장 끝 서술어 하나만 규칙으로 바꾼다. 고치기 화면의 단추와 서버(CLI)가 이 함수 한 벌을 쓴다.
 *
 * **문장 끝만 본다.** 마침표 닫는 괄호 닫는 따옴표 앞, 또는 글 조각 끝에 붙은 「다」만 바꾼다 —
 * 문장 안의 「한다고」 「된다면」은 그대로다. 이미 「니다」로 끝난 문장도 그대로다.
 * HTML 태그 안(속성)은 건드리지 않는다.
 */

const HANGUL_BASE = 0xac00
const HANGUL_LAST = 0xd7a3
const JONG_COUNT = 28
const JONG_N = 4
const JONG_L = 8
const JONG_B = 17

const isSyllable = (ch: string): boolean => {
  const c = ch.charCodeAt(0)
  return c >= HANGUL_BASE && c <= HANGUL_LAST
}
const jongOf = (ch: string): number => (ch.charCodeAt(0) - HANGUL_BASE) % JONG_COUNT
const withJong = (ch: string, jong: number): string =>
  String.fromCharCode(ch.charCodeAt(0) - jongOf(ch) + jong)

/** 「다」 앞 두 글자로 높임 꼴을 만든다. 못 바꾸면 null */
function politeEnding(prev: string, stem: string): string | null {
  if (stem === '니') return null
  // 받는다 않는다 → 받습니다 않습니다
  if (stem === '는' && prev && isSyllable(prev) && jongOf(prev) !== 0) return `${prev}습니다`
  const jong = jongOf(stem)
  // 한다 된다 진다 따른다, 이다 아니다 크다, 길다 → 합니다 됩니다 집니다 따릅니다 입니다 아닙니다 큽니다 깁니다
  if (jong === 0 || jong === JONG_N || jong === JONG_L) return `${prev}${withJong(stem, JONG_B)}니다`
  // 있다 없다 같다 하였다 → 있습니다 없습니다 같습니다 하였습니다
  return `${prev}${stem}습니다`
}

const ENDING = /([가-힣]?)([가-힣])다(?=\s*(?:[.)」』"'”’]|$))/g

function politeText(text: string): string {
  return text.replace(ENDING, (whole, prev: string, stem: string) => politeEnding(prev, stem) ?? whole)
}

/** HTML 의 글 조각마다 문장 끝을 바꾼다 */
export function toPoliteHtml(html: string): string {
  return html.split(/(<[^>]*>)/).map((part) => (part.startsWith('<') ? part : politeText(part))).join('')
}

export interface PoliteClause { title: string; html: string }

/** 조항 목록 — 제목은 「제1조 (목적)」 꼴이라 그대로 두고 본문만 바꾼다 */
export function toPoliteClauses<T extends PoliteClause>(clauses: readonly T[]): T[] {
  return clauses.map((c) => ({ ...c, html: toPoliteHtml(c.html) }))
}
