// GET /api/expense/images/{hash} — 본인 영수증 원본 이미지 (드라이브에서 읽어 그대로 보낸다)
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen } from '@/lib/access/guard'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, IMAGE_HASH_RE, findImage } from '@/lib/expense/service'

export const runtime = 'nodejs'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ hash: string }> }) {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  const { hash } = await params
  if (!IMAGE_HASH_RE.test(hash)) return NextResponse.json({ error: EXPENSE_MSG.badHash }, { status: 400 })
  try {
    const img = await findImage(db, hash)
    if (!img) return NextResponse.json({ error: EXPENSE_MSG.notFoundImage }, { status: 404 })
    return new NextResponse(new Uint8Array(img.bytes), {
      status: 200,
      headers: {
        'Content-Type': img.mimeType,
        'Content-Disposition': 'inline',
        // 본인 영수증이라도 브라우저와 중간 캐시에 남기지 않는다
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        // 올라온 파일이 PDF 나 SVG 처럼 스크립트를 품어도 우리 출처로 실행되지 않게 가둔다
        'Content-Security-Policy': "sandbox; default-src 'none'",
      },
    })
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
