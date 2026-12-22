// POST /api/expense/scan — 영수증 한 장을 AI 로 읽어 칸을 채운다 (multipart file 또는 JSON dataBase64)
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen, canWrite } from '@/lib/access/guard'
import { WRITE_DENIED } from '@/lib/terms'
import { RECEIPT_MAX_BYTES, RECEIPT_MIME_OK } from '@/lib/expense/ocr'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, ExpenseError, readJson, scanForUser } from '@/lib/expense/service'

export const runtime = 'nodejs'
// OCR 한 번의 전체 상한(ocr.ts OCR_OVERALL_TIMEOUT_MS 110초) 보다 길게
export const maxDuration = 120

/** CLI 처럼 파일을 못 올리는 쪽이 보내는 꼴 */
interface ScanJsonInput {
  fileName: string
  mimeType: string
  dataBase64: string
}

/** 상한은 ocr.ts 한 곳(RECEIPT_MAX_BYTES 15MB)에서만 정한다 */
const MAX_BYTES = RECEIPT_MAX_BYTES
/** multipart 경계와 머리, JSON 의 다른 칸이 차지하는 몫 */
const BODY_OVERHEAD_BYTES = 64 * 1024
const MAX_BASE64_LEN = Math.ceil((MAX_BYTES * 4) / 3) + 4
const MAX_MULTIPART_BODY = MAX_BYTES + BODY_OVERHEAD_BYTES
const MAX_JSON_BODY = MAX_BASE64_LEN + BODY_OVERHEAD_BYTES
const ALLOWED_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', pdf: 'application/pdf',
}
// 화면에 보일 말. 상한과 형식이 ocr.ts 와 같아야 해서 여기 둔다
const MSG_TOO_LARGE = '파일이 너무 큽니다. 15MB 이하로 줄여 주세요.'
const MSG_BAD_TYPE = '허용되지 않는 파일 형식입니다. PNG, JPG, WEBP, HEIC, PDF 로 올려 주세요.'
const MSG_NO_LENGTH = '파일 크기를 알 수 없습니다. 다시 올려 주세요.'
const MSG_CONTENT_MISMATCH = '파일 내용이 확장자와 맞지 않습니다. 원본 파일을 올려 주세요.'
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'])

/** 앞 몇 바이트로 실제 형식을 본다. 확장자만 믿고 남의 파일을 AI 와 드라이브로 보내지 않는다 */
function sniffMime(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('latin1') === 'ftyp' && HEIF_BRANDS.has(bytes.subarray(8, 12).toString('latin1'))) return 'image/heic'
  return null
}

function assertContentMatches(mimeType: string, bytes: Buffer): void {
  const sniffed = sniffMime(bytes)
  const family = (m: string) => (m === 'image/heif' ? 'image/heic' : m)
  if (!sniffed || family(sniffed) !== family(mimeType)) throw new ExpenseError(422, MSG_CONTENT_MISMATCH)
}

/** 본문을 읽기 전에 Content-Length 로 자른다 (큰 본문을 메모리에 다 올린 뒤 거절하지 않는다) */
function assertBodySize(req: NextRequest, isMultipart: boolean): void {
  const raw = req.headers.get('content-length')
  const len = raw === null ? NaN : Number(raw)
  if (!Number.isFinite(len) || len < 0) throw new ExpenseError(411, MSG_NO_LENGTH)
  if (len > (isMultipart ? MAX_MULTIPART_BODY : MAX_JSON_BODY)) throw new ExpenseError(413, MSG_TOO_LARGE)
}

/** 확장자로 형식을 정한다, 브라우저가 주는 형식은 믿지 않는다 (DARA 도 확장자로 봤다) */
function mimeFor(fileName: string): string {
  const ext = (fileName.split('.').pop() ?? '').toLowerCase()
  const mime = ALLOWED_EXT[ext]
  if (!mime || !RECEIPT_MIME_OK.includes(mime)) throw new ExpenseError(422, MSG_BAD_TYPE)
  return mime
}

async function readUpload(req: NextRequest): Promise<{ fileName: string; mimeType: string; bytes: Buffer }> {
  const type = req.headers.get('content-type') ?? ''
  const isMultipart = type.includes('multipart/form-data')
  assertBodySize(req, isMultipart)
  if (isMultipart) {
    const form = await req.formData()
    const file = form.get('file')
    if (!file || typeof file === 'string') throw new ExpenseError(400, EXPENSE_MSG.noFile)
    if (file.size > MAX_BYTES) throw new ExpenseError(413, MSG_TOO_LARGE)
    const fileName = file.name || 'receipt'
    const mimeType = mimeFor(fileName)
    const bytes = Buffer.from(await file.arrayBuffer())
    assertContentMatches(mimeType, bytes)
    return { fileName, mimeType, bytes }
  }
  const body = (await readJson(req)) as ScanJsonInput
  if (!body || typeof body.dataBase64 !== 'string' || !body.dataBase64) throw new ExpenseError(400, EXPENSE_MSG.noFile)
  const fileName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim() : 'receipt'
  // base64 는 원본보다 4/3 커진다, 디코드 전에 길이로 먼저 자른다
  if (body.dataBase64.length > MAX_BASE64_LEN) throw new ExpenseError(413, MSG_TOO_LARGE)
  const mimeType = mimeFor(fileName)
  const bytes = Buffer.from(body.dataBase64, 'base64')
  if (bytes.length > MAX_BYTES) throw new ExpenseError(413, MSG_TOO_LARGE)
  assertContentMatches(mimeType, bytes)
  return { fileName, mimeType, bytes }
}

export async function POST(req: NextRequest) {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  if (!(await canWrite(EXPENSE_HREF))) return NextResponse.json({ error: WRITE_DENIED }, { status: 403 })
  try {
    const upload = await readUpload(req)
    return NextResponse.json(await scanForUser(db, user.id, upload))
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
