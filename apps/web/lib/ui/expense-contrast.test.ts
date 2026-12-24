// lib/ui/expense-contrast.test.ts — 영수증 정산 화면의 상태 색 대비
//
// globals.css 의 --danger-fg 같은 *-fg 는 진한 배경(--danger) 위 글자색이라 흰색이다
// 연한 배경(--danger-bg) 위에 *-fg 를 쓰면 흰 바탕에 흰 글자가 되어 안 보인다
// 실측 2026-12-23 운영: 처리 실패 배너 글자가 안 보였다 (P0192 I01)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..', '..', 'components', 'expense')

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return []
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return cssFiles(p)
    return p.endsWith('.css') ? [p] : []
  })
}

/** 규칙 하나 안에 연한 배경과 흰 글자가 같이 있는 자리 */
export function lightBgWithFg(css: string): string[] {
  const hits: string[] = []
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = m[2]
    const hasLightBg = /background(-color)?:\s*var\(--[a-z]+-bg\)/.test(body)
    const fg = /(^|;|\s)color:\s*var\(--(danger|warning|success|info)-fg\)/.test(body)
    if (hasLightBg && fg) hits.push(m[1].trim())
  }
  return hits
}

test('연한 상태 배경 위에 흰 글자색(*-fg)을 쓰는 규칙이 없다', () => {
  const files = cssFiles(ROOT)
  assert.ok(files.length > 0, '영수증 정산 CSS 를 하나도 못 찾았다')
  const bad = files.flatMap((f) => lightBgWithFg(readFileSync(f, 'utf8')).map((sel) => `${f}: ${sel}`))
  assert.deepEqual(bad, [])
})

test('판정 함수가 실제 사고 꼴을 잡는다', () => {
  const css = '.bannerDanger { background: var(--danger-bg); border: 1px solid var(--danger-border); color: var(--danger-fg); }'
  assert.deepEqual(lightBgWithFg(css), ['.bannerDanger'])
  assert.deepEqual(lightBgWithFg('.ok { background: var(--danger); color: var(--danger-fg); }'), [])
})

// 아래 둘은 P0192 I03a
// --text-faint(#94a3b8)는 흰 바탕에서 2.6:1, --warning --success 는 3.0~3.3:1 이라 글자로 읽기 어렵다
// 안내 문장은 --text-muted, 경고 성공 글자는 --warning-text --success-text 를 쓴다

const GLOBALS = join(import.meta.dirname, '..', '..', 'app', 'globals.css')

/** 글자 색으로 --text-faint, --warning, --success 를 쓰는 규칙 (background-color 는 뺀다) */
export function weakTextColor(css: string): string[] {
  const hits: string[] = []
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // 아이콘(svg)은 글자가 아니라 3:1 기준이라 뺀다
    if (/\bsvg\s*$/.test(m[1].trim())) continue
    if (/(^|[;{\s])color:\s*var\(--(text-faint|warning|success|danger)\)/.test(m[2])) hits.push(m[1].trim())
  }
  return hits
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** globals.css 의 모든 테마 블록에서 이름이 같은 토큰의 hex 값 전부 */
function hexValues(css: string, name: string): string[] {
  return [...css.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\b`, 'g'))].map((m) => m[1])
}

const LIGHT_BACKGROUNDS = ['color-bg', 'surface-bg', 'surface-muted', 'brand-soft', 'warning-bg', 'success-bg', 'nb-off-white', 'nb-white']
const MIN_TEXT_CONTRAST = 4.5

test('영수증 정산 CSS 가 글자 색으로 --text-faint, --warning, --success, --danger 를 쓰지 않는다', () => {
  const bad = cssFiles(ROOT).flatMap((f) => weakTextColor(readFileSync(f, 'utf8')).map((sel) => `${f}: ${sel}`))
  assert.deepEqual(bad, [])
})

test('--warning-text, --success-text 는 모든 테마의 밝은 바탕에서 4.5:1 이상이다', () => {
  const css = readFileSync(GLOBALS, 'utf8')
  const backgrounds = LIGHT_BACKGROUNDS.flatMap((n) => hexValues(css, n))
  assert.ok(backgrounds.length >= LIGHT_BACKGROUNDS.length, '밝은 바탕 토큰을 globals.css 에서 못 찾았다')
  for (const name of ['warning-text', 'success-text']) {
    const values = hexValues(css, name)
    assert.ok(values.length > 0, `--${name} 가 globals.css 에 없다`)
    for (const fg of values) for (const bg of backgrounds) {
      assert.ok(contrast(fg, bg) >= MIN_TEXT_CONTRAST, `--${name} ${fg} 가 ${bg} 에서 ${contrast(fg, bg).toFixed(2)}:1`)
    }
  }
})

test('판정 함수가 흐린 글자와 상태색 글자를 잡고 배경색은 넘긴다', () => {
  assert.deepEqual(weakTextColor('.hint { color: var(--text-faint); }'), ['.hint'])
  assert.deepEqual(weakTextColor('.chip { background: var(--warning-bg); color: var(--warning); }'), ['.chip'])
  assert.deepEqual(weakTextColor('.ok{color:var(--success)}'), ['.ok'])
  assert.deepEqual(weakTextColor('.ok { background-color: var(--success); color: var(--success-fg); }'), [])
  assert.deepEqual(weakTextColor('.ok { color: var(--warning-text); }'), [])
  assert.ok(contrast('#d97706', '#ffffff') < MIN_TEXT_CONTRAST)
})


// 아래 하나는 P0192 I04h
// 검토 표의 중복 알약(status-pill-warn)과 채움 알약(status-pill-ok)이 3.07:1, 3.15:1 이었다 (실브라우저 실측)
// 알약은 globals.css 공용 규칙이라 영수증 정산 CSS 만 보는 위 가드가 못 봤다

const SCAN_REVIEW = join(ROOT, 'upload', 'ScanReviewTable.tsx')
const PILL_CLASSES = ['status-pill-ok', 'status-pill-warn']

/** globals.css 에서 이 선택자 하나만 가진 규칙의 본문 */
function ruleBody(css: string, cls: string): string | null {
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].trim().split(/\s*,\s*/).includes(`.${cls}`)) return m[2]
  }
  return null
}

test('검토 표가 쓰는 성공 경고 알약의 글자색이 4.5:1 이상인 -text 토큰이다', () => {
  const css = readFileSync(GLOBALS, 'utf8')
  const tsx = readFileSync(SCAN_REVIEW, 'utf8')
  for (const cls of PILL_CLASSES) {
    assert.ok(tsx.includes(cls), `검토 표가 ${cls} 를 안 쓴다. 가드 대상을 다시 확인`)
    const body = ruleBody(css, cls)
    assert.ok(body, `globals.css 에 .${cls} 규칙이 없다`)
    assert.deepEqual(weakTextColor(`.${cls}{${body}}`), [], `.${cls} 가 흐린 글자색을 쓴다`)
    assert.match(body, /(^|[;\s])color:\s*var\(--(success|warning)-text\)/, `.${cls} 글자색이 -text 토큰이 아니다`)
  }
})


// 아래 하나는 classic 테마 회색 안내 글자 대비
// --text-muted --text-faint 가 classic 바탕(#eef1f6, #e2e8f0)에서 3.9~4.2:1, --text-faint 는 모든 테마에서 2.1~3.2:1 이었다
// 앱 전체의 안내 글자가 이 두 토큰이라 테마마다 실제로 깔리는 바탕을 다 잰다

const THEMES = ['root', 'nb', 'classic', 'mono', 'claude']
const GRAY_TEXT_TOKENS = ['text-muted', 'text-faint', 'color-text-muted']
const THEME_BACKGROUNDS = ['color-bg', 'surface-bg', 'surface-muted', 'color-surface', 'surface', 'brand-soft']

/** :root 와 [data-theme="x"] 블록마다 토큰 값. 같은 블록이 여럿이면 뒤가 이긴다 */
export function themeTokens(css: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of clean.matchAll(/(:root|\[data-theme="([a-z]+)"\])\s*\{([^{}]*)\}/g)) {
    const theme = m[2] ?? 'root'
    const decls = Object.fromEntries([...m[3].matchAll(/--([\w-]+):\s*([^;]+);/g)].map((d) => [d[1], d[2].trim()]))
    out[theme] = { ...(out[theme] ?? {}), ...decls }
  }
  return out
}

/** 테마에 없으면 :root 로, var(--x) 는 따라가서 hex 하나로 */
export function resolveToken(tokens: Record<string, Record<string, string>>, theme: string, name: string, depth = 0): string | null {
  const value = tokens[theme]?.[name] ?? tokens.root?.[name]
  if (!value || depth > 10) return null
  const ref = value.match(/^var\(--([\w-]+)\)$/)
  return ref ? resolveToken(tokens, theme, ref[1], depth + 1) : value
}

/** 테마마다 회색 글자 토큰이 바탕 위에서 4.5:1 미만인 짝 */
export function weakGrayText(css: string): string[] {
  const tokens = themeTokens(css)
  const bad: string[] = []
  for (const theme of THEMES) for (const fgName of GRAY_TEXT_TOKENS) for (const bgName of THEME_BACKGROUNDS) {
    const fg = resolveToken(tokens, theme, fgName)
    const bg = resolveToken(tokens, theme, bgName)
    assert.ok(fg && /^#[0-9a-fA-F]{6}$/.test(fg), `${theme} --${fgName} 를 hex 로 못 풀었다: ${fg}`)
    assert.ok(bg && /^#[0-9a-fA-F]{6}$/.test(bg), `${theme} --${bgName} 를 hex 로 못 풀었다: ${bg}`)
    const ratio = contrast(fg, bg)
    if (ratio < MIN_TEXT_CONTRAST) bad.push(`${theme} --${fgName} ${fg} on --${bgName} ${bg} ${ratio.toFixed(2)}:1`)
  }
  return bad
}

test('회색 안내 글자(--text-muted --text-faint --color-text-muted)가 모든 테마 바탕에서 4.5:1 이상이다', () => {
  const css = readFileSync(GLOBALS, 'utf8')
  const tokens = themeTokens(css)
  for (const theme of THEMES) assert.ok(tokens[theme], `globals.css 에 ${theme} 테마 블록이 없다`)
  assert.deepEqual(weakGrayText(css), [])
})

test('판정 함수가 classic 의 옛 값(#64748b on #e2e8f0)을 잡는다', () => {
  const css = ':root { --text-muted: #64748b; --text-faint: #94a3b8; --color-text-muted: #4b4b4b; --color-bg: #ffffff; --surface-bg: #ffffff; --surface-muted: #ffffff; --color-surface: #ffffff; --surface: var(--color-surface); --brand-soft: #ffffff; }'
    + '[data-theme="nb"]{} [data-theme="mono"]{} [data-theme="claude"]{}'
    + '[data-theme="classic"] { --surface-muted: #e2e8f0; }'
  const bad = weakGrayText(css)
  assert.ok(bad.some((b) => b.startsWith('classic --text-muted #64748b on --surface-muted')), bad.join('\n'))
})


// 아래 셋은 classic 실브라우저 실측 (영수증 목록과 영수증 올리기 검토 화면)
// 주말 날짜 빨강(--danger #dc2626) 4.32:1, 인디고 글자와 단추(#6366f1 위 흰 글자) 4.47:1, 목록의 현재 쪽 번호(#6366f1 on #eef2ff) 3.99:1
// 브랜드 색(--brand)은 그대로 두고 글자용 진한 단계를 쓴다
//   --brand-text  밝은 바탕 위 브랜드 글자
//   --color-brand 흰 글자(--brand-fg)를 얹는 채움 (.btn-primary, 단계 번호)
//   --danger-text 밝은 바탕 위 빨강 글자

const ACCENT_TEXT_TOKENS = ['brand-text', 'danger-text']

/** 테마마다 강조 글자 토큰과 채움 위 흰 글자가 4.5:1 미만인 짝 */
export function weakAccentText(css: string): string[] {
  const tokens = themeTokens(css)
  const bad: string[] = []
  const hex = (theme: string, name: string): string => {
    const v = resolveToken(tokens, theme, name)
    assert.ok(v && /^#[0-9a-fA-F]{6}$/.test(v), `${theme} --${name} 를 hex 로 못 풀었다: ${v}`)
    return v
  }
  for (const theme of THEMES) {
    for (const fgName of ACCENT_TEXT_TOKENS) for (const bgName of THEME_BACKGROUNDS) {
      const ratio = contrast(hex(theme, fgName), hex(theme, bgName))
      if (ratio < MIN_TEXT_CONTRAST) bad.push(`${theme} --${fgName} on --${bgName} ${ratio.toFixed(2)}:1`)
    }
    const fill = contrast(hex(theme, 'brand-fg'), hex(theme, 'color-brand'))
    if (fill < MIN_TEXT_CONTRAST) bad.push(`${theme} --brand-fg on --color-brand ${fill.toFixed(2)}:1`)
  }
  return bad
}

test('강조 글자(--brand-text --danger-text)와 채움 위 흰 글자가 모든 테마에서 4.5:1 이상이다', () => {
  assert.deepEqual(weakAccentText(readFileSync(GLOBALS, 'utf8')), [])
})

test('주말 날짜, 현재 쪽 번호, 단계 번호가 글자용 토큰을 쓴다', () => {
  const globals = readFileSync(GLOBALS, 'utf8')
  const upload = readFileSync(join(ROOT, 'upload', 'upload.module.css'), 'utf8')
  assert.match(ruleBody(upload, 'weekend') ?? '', /(^|[;\s])color:\s*var\(--danger-text\)/, '.weekend 가 --danger-text 가 아니다')
  assert.match(ruleBody(globals, 'list-page-btn.is-active') ?? '', /(^|[;\s])color:\s*var\(--brand-text\)/, '.list-page-btn.is-active 가 --brand-text 가 아니다')
  assert.match(upload, /\.stepCurrent \.stepNum\s*\{[^}]*background:\s*var\(--color-brand\)/, '현재 단계 번호 채움이 --color-brand 가 아니다')
})

test('판정 함수가 classic 의 옛 값(흰 글자 on #6366f1, #dc2626)을 잡는다', () => {
  const css = ':root { --brand: #6366f1; --brand-text: var(--brand); --color-brand: var(--brand); --brand-fg: #ffffff; --danger-text: #dc2626;'
    + ' --color-bg: #eef1f6; --surface-bg: #eef1f6; --surface-muted: #e2e8f0; --color-surface: #ffffff; --surface: var(--color-surface); --brand-soft: #eef2ff; }'
    + '[data-theme="nb"]{} [data-theme="classic"]{} [data-theme="mono"]{} [data-theme="claude"]{}'
  const bad = weakAccentText(css)
  assert.ok(bad.some((b) => b.startsWith('classic --brand-fg on --color-brand')), bad.join('\n'))
  assert.ok(bad.some((b) => b.startsWith('classic --danger-text on --color-bg')), bad.join('\n'))
  assert.ok(bad.some((b) => b.startsWith('classic --brand-text on --brand-soft')), bad.join('\n'))
})


// 아래 하나는 정산 탭 줄 실브라우저 실측
// 현재 탭 글자가 --brand 그대로라 classic 4.47:1, claude 3.9:1 이었다
// 글자 color 에 --brand 를 직접 쓰지 않는다, --brand-text 를 쓴다 (아이콘 테두리 배경은 3:1 기준이라 뺀다)

const UI_DIR = join(import.meta.dirname, '..', '..', 'components', 'ui')
const ICON_SELECTOR = /icon|svg/i

/** 글자 color 에 --brand 를 직접 쓰는 규칙의 선택자. 아이콘 선택자는 뺀다 */
export function brandTextColor(css: string): string[] {
  const hits: string[] = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim()
    if (ICON_SELECTOR.test(selector)) continue
    if (/(^|[;{\s])color:\s*var\(--brand\)/.test(m[2])) hits.push(selector)
  }
  return hits
}

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsxFiles(p)
    return p.endsWith('.tsx') ? [p] : []
  })
}

/** 인라인 style 의 글자 color 가 --brand 인 줄. 아이콘(size= 를 받는 lucide 부품) 줄은 뺀다 */
export function inlineBrandTextColor(tsx: string): number[] {
  return tsx.split('\n').flatMap((line, i) =>
    /color:\s*'var\(--brand\)'/.test(line) && !/\bsize=\{/.test(line) ? [i + 1] : [])
}

test('globals.css 와 공용 부품 CSS 가 글자 color 에 --brand 를 직접 쓰지 않는다', () => {
  const files = [GLOBALS, ...cssFiles(UI_DIR)]
  const bad = files.flatMap((f) => brandTextColor(readFileSync(f, 'utf8')).map((sel) => `${f}: ${sel}`))
  assert.deepEqual(bad, [])
})

test('공용 부품의 인라인 style 이 글자 color 에 --brand 를 직접 쓰지 않는다', () => {
  const bad = tsxFiles(UI_DIR).flatMap((f) => inlineBrandTextColor(readFileSync(f, 'utf8')).map((n) => `${f}:${n}`))
  assert.deepEqual(bad, [])
})

test('판정 함수가 탭 글자를 잡고 아이콘 테두리 배경은 넘긴다', () => {
  assert.deepEqual(brandTextColor(".seg-tab-stage[aria-current='page'] { border-color: var(--brand); color: var(--brand); }"), [".seg-tab-stage[aria-current='page']"])
  assert.deepEqual(brandTextColor('.a { border-color: var(--brand); background: var(--brand); accent-color: var(--brand); }'), [])
  assert.deepEqual(brandTextColor('.card-icon { color: var(--brand); } .x svg { color: var(--brand); }'), [])
  assert.deepEqual(brandTextColor('.ok { color: var(--brand-text); }'), [])
  assert.deepEqual(inlineBrandTextColor("<a style={{ color: 'var(--brand)' }}>\n<Check size={14} style={{ color: 'var(--brand)' }} />"), [1])
})


// 아래 셋은 --brand 와 같은 자리의 나머지 색
// --accent 는 nb 노랑(1.5:1), classic 인디고(4.47:1), mono 빨강(3.25:1), claude 벽돌(3.36:1) 이라 글자로 못 쓴다
// --success --warning --danger --info 도 밝은 바탕에서 3.0~4.3:1 이다
// 글자는 테마별 --accent-text 와 공용 --*-text 를 쓴다 (아이콘 테두리 배경은 3:1 기준이라 뺀다)

const SEMANTIC_TEXT = ['accent', 'success', 'warning', 'danger', 'info']

/** 글자 color 에 이 토큰들을 직접 쓰는 규칙의 선택자. 아이콘 선택자는 뺀다 */
export function directTextColor(css: string, names: string[]): string[] {
  const re = new RegExp(`(^|[;{\\s])color:\\s*var\\(--(${names.join('|')})\\)`)
  const hits: string[] = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim()
    if (ICON_SELECTOR.test(selector)) continue
    if (re.test(m[2])) hits.push(selector)
  }
  return hits
}

/** 인라인 style 의 글자 color 가 이 토큰들인 줄. 아이콘(size= 를 받는 lucide 부품) 줄은 뺀다 */
export function inlineDirectTextColor(tsx: string, names: string[]): number[] {
  const re = new RegExp(`color:\\s*'var\\(--(${names.join('|')})\\)'`)
  return tsx.split('\n').flatMap((line, i) => re.test(line) && !/\bsize=\{/.test(line) ? [i + 1] : [])
}

test('--accent-text --info-text --danger-text 가 모든 테마 바탕과 제 연한 바탕에서 4.5:1 이상이다', () => {
  const css = readFileSync(GLOBALS, 'utf8')
  const tokens = themeTokens(css)
  const bad: string[] = []
  for (const theme of THEMES) {
    const pairs: [string, string][] = [
      ...['accent-text', 'info-text', 'danger-text', 'warning-text', 'success-text'].flatMap((fg) => THEME_BACKGROUNDS.map((bg): [string, string] => [fg, bg])),
      ['info-text', 'info-bg'], ['danger-text', 'danger-bg'], ['warning-text', 'warning-bg'], ['success-text', 'success-bg'],
    ]
    for (const [fgName, bgName] of pairs) {
      const fg = resolveToken(tokens, theme, fgName)
      const bg = resolveToken(tokens, theme, bgName)
      assert.ok(fg && /^#[0-9a-fA-F]{6}$/.test(fg), `${theme} --${fgName} 를 hex 로 못 풀었다: ${fg}`)
      assert.ok(bg && /^#[0-9a-fA-F]{6}$/.test(bg), `${theme} --${bgName} 를 hex 로 못 풀었다: ${bg}`)
      const ratio = contrast(fg, bg)
      if (ratio < MIN_TEXT_CONTRAST) bad.push(`${theme} --${fgName} on --${bgName} ${ratio.toFixed(2)}:1`)
    }
  }
  assert.deepEqual(bad, [])
})

test('globals.css 와 공용 부품이 글자 color 에 --accent --success --warning --danger --info 를 직접 쓰지 않는다', () => {
  const css = [GLOBALS, ...cssFiles(UI_DIR)].flatMap((f) => directTextColor(readFileSync(f, 'utf8'), SEMANTIC_TEXT).map((sel) => `${f}: ${sel}`))
  const inline = tsxFiles(UI_DIR).flatMap((f) => inlineDirectTextColor(readFileSync(f, 'utf8'), SEMANTIC_TEXT).map((n) => `${f}:${n}`))
  assert.deepEqual([...css, ...inline], [])
})

test('판정 함수가 의미 색 글자를 잡고 -text 토큰과 아이콘 테두리 배경은 넘긴다', () => {
  assert.deepEqual(directTextColor('.specHint b { color: var(--accent); }', SEMANTIC_TEXT), ['.specHint b'])
  assert.deepEqual(directTextColor('.ok { color: var(--success); }', SEMANTIC_TEXT), ['.ok'])
  assert.deepEqual(directTextColor('.a { color: var(--success-text); border-color: var(--danger); background: var(--info); }', SEMANTIC_TEXT), [])
  assert.deepEqual(directTextColor('.state-icon { color: var(--warning); } .x svg { color: var(--danger); }', SEMANTIC_TEXT), [])
  assert.deepEqual(inlineDirectTextColor("<span style={{ color: 'var(--danger)' }}>\n<X size={14} style={{ color: 'var(--danger)' }} />", SEMANTIC_TEXT), [1])
})
