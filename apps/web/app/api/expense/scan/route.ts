// POST /api/expense/scan — 영수증 한 장을 AI 로 읽어 칸을 채운다 (multipart file 또는 JSON dataBase64)
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen, canWrite } from '@/lib/access/guard'
import { WRITE_DENIED } from '@/lib/terms'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, ExpenseError, readJson, scanForUser } from '@/lib/expense/service'

export const runtime = 'nodejs'
export const maxDuration = 60

/** CLI 처럼 파일을 못 올리는 쪽이 보내는 꼴 */
interface ScanJsonInput {
  fileName: string
  mimeType: string
  dataBase64: string
}

const MAX_BYTES = 20 * 1024 * 1024
const ALLOWED_EXT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', pdf: 'application/pdf' }

/** 확장자로 형식을 정한다, 브라우저가 주는 형식은 믿지 않는다 (DARA 도 확장자로 봤다) */
function mimeFor(fileName: string): string {
  const ext = (fileName.split('.').pop() ?? '').toLowerCase()
  const mime = ALLOWED_EXT[ext]
  if (!mime) throw new ExpenseError(422, EXPENSE_MSG.badType)
  return mime
}

async function readUpload(req: NextRequest): Promise<{ fileName: string; mimeType: string; bytes: Buffer }> {
  const type = req.headers.get('content-type') ?? ''
  if (type.includes('multipart/form-data')) {
    const form = await req.formData()
    const file = form.get('file')
    if (!file || typeof file === 'string') throw new ExpenseError(400, EXPENSE_MSG.noFile)
    if (file.size > MAX_BYTES) throw new ExpenseError(413, EXPENSE_MSG.tooLarge)
    const fileName = file.name || 'receipt'
    return { fileName, mimeType: mimeFor(fileName), bytes: Buffer.from(await file.arrayBuffer()) }
  }
  const body = (await readJson(req)) as ScanJsonInput
  if (!body || typeof body.dataBase64 !== 'string' || !body.dataBase64) throw new ExpenseError(400, EXPENSE_MSG.noFile)
  const fileName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim() : 'receipt'
  // base64 는 원본보다 4/3 커진다, 디코드 전에 길이로 먼저 자른다
  if (body.dataBase64.length > Math.ceil((MAX_BYTES * 4) / 3) + 4) throw new ExpenseError(413, EXPENSE_MSG.tooLarge)
  const bytes = Buffer.from(body.dataBase64, 'base64')
  if (bytes.length > MAX_BYTES) throw new ExpenseError(413, EXPENSE_MSG.tooLarge)
  return { fileName, mimeType: mimeFor(fileName), bytes }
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
