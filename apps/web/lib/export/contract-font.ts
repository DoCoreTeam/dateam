/**
 * 계약서 글꼴 — docx 와 PDF 가 같은 TTF 파일을 품는다 (P0189 I02)
 *
 * **왜 TTF 를 따로 두나:** 다른 문서는 가변 글꼴 woff2 조각(public/fonts/pretendard)을 PDF 에만 싣는다.
 * docx 는 woff2 를 품지 못하고, 품지 않으면 Word 가 자기 글꼴(명조)로 바꿔 그려 쪽 수가 달라진다
 * (사용자 지적 2026-12-18, PDF 고딕 2쪽 docx 명조 3쪽). 그래서 정적 TTF 두 벌을 두고
 * 계약서에 쓰인 글자만 잘라 PDF 의 @font-face 와 docx 의 글꼴 품기에 같은 조각을 넣는다.
 *
 * 경로는 저장소 고정 문자열이다, 밖에서 온 값이 안 섞인다.
 */

import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import { Font } from 'fonteditor-core'
import { PUBLIC_CANDIDATES } from './font-subset.ts'

/** TTF 안의 글꼴 이름. docx 가 이 이름으로 품은 글꼴을 찾는다 */
export const CONTRACT_FONT_FAMILY = 'Pretendard'
/**
 * 굵은 글꼴의 이름. docx 는 글꼴 하나에 보통 글꼴만 품으므로(라이브러리 한계)
 * 굵은 TTF 를 다른 이름의 글꼴로 품고 굵은 글은 그 이름으로 쓴다. PDF 도 같은 파일을 쓴다
 */
export const CONTRACT_FONT_BOLD_FAMILY = 'Pretendard Bold'

const FILES = {
  regular: ['fonts', 'contract', 'Pretendard-Regular.ttf'],
  bold: ['fonts', 'contract', 'Pretendard-Bold.ttf'],
} as const

/** 계약서 글자에 늘 넣는 글자 — 바닥글 쪽 번호와 숫자, 기본 문장부호 */
const ALWAYS = Array.from({ length: 0x7e - 0x20 + 1 }, (_v, i) => 0x20 + i)

export interface ContractFonts {
  family: string
  boldFamily: string
  regular: Buffer
  bold: Buffer
}

let raw: { regular: Buffer; bold: Buffer } | null = null

async function loadRaw(): Promise<{ regular: Buffer; bold: Buffer }> {
  if (raw) return raw
  const cwd = process.cwd()
  const tried: string[] = []
  for (const base of PUBLIC_CANDIDATES) {
    const root = path.join(cwd, ...base.split('/'))
    const reg = path.join(root, ...FILES.regular)
    tried.push(reg)
    try {
      await access(reg)
      raw = { regular: await readFile(reg), bold: await readFile(path.join(root, ...FILES.bold)) }
      return raw
    } catch { /* 다음 후보 */ }
  }
  throw new Error(`계약서 글꼴을 못 찾았습니다. 찾아본 곳: ${tried.join(', ')}`)
}

/** 문서에 쓰인 글자 코드 */
export function codePointsOf(text: string): number[] {
  const set = new Set<number>(ALWAYS)
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (cp !== undefined && cp >= 0x20) set.add(cp)
  }
  return [...set].sort((a, b) => a - b)
}

function subset(buf: Buffer, cps: number[], rename?: string): Buffer {
  const font = Font.create(buf, { type: 'ttf', subset: cps, hinting: true })
  if (rename) {
    const ttf = font.get()
    ttf.name = { ...ttf.name, fontFamily: rename, fontSubFamily: 'Regular', fullName: rename, postScriptName: rename.replace(/\s+/g, '-'),
      uniqueSubFamily: rename, preferredFamily: rename, preferredSubFamily: 'Regular' }
    font.set(ttf)
  }
  return Buffer.from(font.write({ type: 'ttf', hinting: true }) as ArrayBuffer)
}

/** 이 글에 쓰인 글자만 든 보통 굵은 TTF 두 벌 */
export async function contractFonts(text: string): Promise<ContractFonts> {
  const r = await loadRaw()
  const cps = codePointsOf(text)
  return {
    family: CONTRACT_FONT_FAMILY, boldFamily: CONTRACT_FONT_BOLD_FAMILY,
    regular: subset(r.regular, cps), bold: subset(r.bold, cps, CONTRACT_FONT_BOLD_FAMILY),
  }
}
