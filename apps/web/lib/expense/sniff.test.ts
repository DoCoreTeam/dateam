// lib/expense/sniff.test.ts — 형식은 내용이 정한다 (P0192 I02)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sniffMime, receiptMimeOf } from './sniff.ts'

const ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46])
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const bytesOf = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0))

test('★ 이름과 상관없이 JPEG 내용은 JPEG 다 (.png 이름의 JPEG 가 거절되던 사고)', () => {
  assert.equal(receiptMimeOf(JPEG, ALLOWED), 'image/jpeg')
})

test('형식 다섯을 내용으로 가른다', () => {
  assert.equal(sniffMime(PNG), 'image/png')
  assert.equal(sniffMime(bytesOf('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp')
  assert.equal(sniffMime(bytesOf('\0\0\0\x18ftypheic\0\0')), 'image/heic')
  assert.equal(sniffMime(bytesOf('%PDF-1.7\n')), 'application/pdf')
})

test('PDF 머리 앞에 다른 바이트가 있어도 1024 바이트 안이면 PDF 다', () => {
  assert.equal(sniffMime(bytesOf('\xef\xbb\xbf  %PDF-1.4')), 'application/pdf')
  assert.equal(sniffMime(bytesOf(' '.repeat(1100) + '%PDF-1.4')), null)
})

test('보안: 이미지가 아닌 내용은 이름이 .png 여도 거절된다', () => {
  assert.equal(receiptMimeOf(bytesOf('<html><script>alert(1)</script>'), ALLOWED), null)
  assert.equal(receiptMimeOf(bytesOf('MZ\x90\0\x03\0\0\0'), ALLOWED), null)
  assert.equal(receiptMimeOf(new Uint8Array(0), ALLOWED), null)
  assert.equal(receiptMimeOf(PNG, ['image/jpeg']), null, '허용 목록 밖 형식은 null')
})
