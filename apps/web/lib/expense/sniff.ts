// 영수증 파일의 실제 형식을 앞 바이트로 본다 (P0192 I02)
//
// 확장자는 믿지 않는다. 카카오톡 저장본이나 변환 도구가 만든 「.png 이름의 JPEG」가 흔하고
// 원본 DARA 는 그런 파일을 받아 AI 가 내용을 보고 읽었다. 확장자와 다르다고 거절하면
// 사용자는 할 수 있는 일이 없다 (실측 2026-12-23 운영, 20261106_김도현_01.png 거절)
// 그래서 형식은 내용이 정하고, 허용 형식 여섯 밖의 내용만 거절한다

export const PDF_HEADER_WINDOW = 1024
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'])

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end))
}

/** 내용으로 본 형식, 모르는 내용이면 null */
export function sniffMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && PNG_MAGIC.every((b, i) => bytes[i] === b)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp' && HEIF_BRANDS.has(ascii(bytes, 8, 12))) return 'image/heic'
  // PDF 규격은 머리 앞에 다른 바이트를 허용한다, 첫 1024 바이트 안에서 찾는다
  if (ascii(bytes, 0, Math.min(bytes.length, PDF_HEADER_WINDOW)).includes('%PDF-')) return 'application/pdf'
  return null
}

/** AI 와 드라이브와 캐시에 넘길 형식, 허용 밖이면 null */
export function receiptMimeOf(bytes: Uint8Array, allowed: readonly string[]): string | null {
  const sniffed = sniffMime(bytes)
  return sniffed && allowed.includes(sniffed) ? sniffed : null
}
