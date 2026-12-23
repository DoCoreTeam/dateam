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
    if (/(^|[;{\s])color:\s*var\(--(text-faint|warning|success)\)/.test(m[2])) hits.push(m[1].trim())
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

test('영수증 정산 CSS 가 글자 색으로 --text-faint, --warning, --success 를 쓰지 않는다', () => {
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
