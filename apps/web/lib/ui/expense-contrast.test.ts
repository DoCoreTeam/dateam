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
