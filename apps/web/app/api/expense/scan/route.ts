// POST /api/expense/scan — 영수증 한 장을 AI 로 읽어 칸을 채운다 (multipart file 또는 JSON dataBase64, fresh=1 이면 저장된 판독을 건너뛰고 다시 읽는다)
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen, canWrite } from '@/lib/access/guard'
import { WRITE_DENIED } from '@/lib/terms'
import { RECEIPT_MAX_BYTES, RECEIPT_MIME_OK } from '@/lib/expense/ocr'
import { receiptMimeOf } from '@/lib/expense/sniff'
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
// 화면에 보일 말. 상한과 형식이 ocr.ts 와 같아야 해서 여기 둔다
const MSG_TOO_LARGE = '파일이 너무 큽니다. 15MB 이하로 줄여 주세요.'
const MSG_BAD_TYPE = '영수증으로 읽을 수 없는 파일입니다. PNG, JPG, WEBP, HEIC, PDF 로 올려 주세요.'

/** 형식은 확장자가 아니라 내용이 정한다 (lib/expense/sniff.ts), 허용 밖 내용만 거절한다 */
function mimeOf(bytes: Buffer): string {
  const mime = receiptMimeOf(bytes, RECEIPT_MIME_OK)
  if (!mime) throw new ExpenseError(422, MSG_BAD_TYPE)
  return mime
}

/**
 * 본문을 읽기 전에 Content-Length 가 있으면 그것으로 먼저 자른다.
 * 머리가 없을 수 있다 (공개 API 중계 dispatch.ts 가 본문을 다시 만들며 뗀다, CLI 경로),
 * 그때는 막지 않고 읽은 뒤 크기 검사(file.size, base64 길이)가 자른다
 */
function assertBodySize(req: NextRequest, isMultipart: boolean): void {
  const raw = req.headers.get('content-length')
  if (raw === null) return
  const len = Number(raw)
  if (Number.isFinite(len) && len > (isMultipart ? MAX_MULTIPART_BODY : MAX_JSON_BODY)) throw new ExpenseError(413, MSG_TOO_LARGE)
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
    const bytes = Buffer.from(await file.arrayBuffer())
    return { fileName, mimeType: mimeOf(bytes), bytes }
  }
  const body = (await readJson(req)) as ScanJsonInput
  if (!body || typeof body.dataBase64 !== 'string' || !body.dataBase64) throw new ExpenseError(400, EXPENSE_MSG.noFile)
  const fileName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim() : 'receipt'
  // base64 는 원본보다 4/3 커진다, 디코드 전에 길이로 먼저 자른다
  if (body.dataBase64.length > MAX_BASE64_LEN) throw new ExpenseError(413, MSG_TOO_LARGE)
  const bytes = Buffer.from(body.dataBase64, 'base64')
  if (bytes.length > MAX_BYTES) throw new ExpenseError(413, MSG_TOO_LARGE)
  return { fileName, mimeType: mimeOf(bytes), bytes }
}

export async function POST(req: NextRequest) {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  if (!(await canWrite(EXPENSE_HREF))) return NextResponse.json({ error: WRITE_DENIED }, { status: 403 })
  try {
    const upload = await readUpload(req)
    // 다시 읽기도 위의 canWrite 를 지난 뒤에만 오고, 덮는 캐시는 확인된 user.id 의 행뿐이다
    const freshRaw = req.nextUrl.searchParams.get('fresh')
    const fresh = freshRaw === '1' || freshRaw === 'true'
    return NextResponse.json(await scanForUser(db, user.id, upload, { fresh }))
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
