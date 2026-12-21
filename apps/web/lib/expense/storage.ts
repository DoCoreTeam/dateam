import 'server-only'

// 영수증 원본 보관 — 회사 Google Drive(AX사업본부/영수증정산/{사용자명}) 에 둔다 (P0191 I03)
//
// lib/gpu/evidence-store.ts 와 같은 모양이다. lib/google-drive.ts(SSOT) 만 쓰고 googleapis 를 직접 부르지 않는다.
// 드라이브가 끊겨 있으면 우리 저장소로 조용히 물러나지 않는다 — fileId null 과 사유를 돌려주고, 부르는 쪽이 그 사실을 화면에 말한다.
//
// 보안 (LOOP.md 7절)
//   ① 새 데이터를 저장하나 — 예, 원본 이미지를 회사 드라이브에. 표에는 파일 id 만 남는다
//   ③ 밖에서 온 값을 다루나 — 예, 파일명과 사용자명은 정제하고 파일 id 는 형식을 본다
//   readReceiptImage 는 id 만 보고 읽는다. 그 id 가 그 사람 것인지는 부르는 쪽이
//   RLS 클라이언트로 expense_ocr_cache 나 expense_receipts 를 먼저 읽어 확인한다

import { ensureFolder, uploadFile, streamFile, getDriveConnectionStatus } from '@/lib/google-drive'
import { sanitizeUserName } from './rules.ts'

const ROOT_FOLDER = 'AX사업본부'
const EXPENSE_FOLDER = '영수증정산'
const MAX_FILENAME_LEN = 200
const DRIVE_ID_RE = /^[A-Za-z0-9_-]+$/

export type ReceiptStoreReason = 'stored' | 'drive_not_connected' | 'upload_failed' | 'empty' | 'bad_user'

export interface ReceiptStoreResult {
  fileId: string | null
  reason?: ReceiptStoreReason
}

// 파일명 정제 — 제어 문자, 경로 구분, 과다 길이 제거 (evidence-store 와 같은 규칙)
function sanitizeFilename(name: string | null | undefined): string {
  const cleaned = (name ?? '')
    .replace(/[\r\n\t]/g, '')
    .replace(/[^A-Za-z0-9가-힣._\-() ]/g, '_')
    .replace(/\.{2,}/g, '.')
    .trim()
    .slice(0, MAX_FILENAME_LEN)
  return cleaned || `receipt-${Date.now()}`
}

function userFolderName(userName: string): string | null {
  try {
    return sanitizeUserName(userName)
  } catch {
    return null
  }
}

/** 영수증 원본을 드라이브에 올리고 파일 id 를 돌려준다. 실패해도 던지지 않는다 */
export async function saveReceiptImage(input: {
  userName: string
  fileName: string
  mimeType: string
  bytes: Buffer
}): Promise<ReceiptStoreResult> {
  if (!input.bytes || input.bytes.length === 0) return { fileId: null, reason: 'empty' }
  const folderName = userFolderName(input.userName)
  if (!folderName) return { fileId: null, reason: 'bad_user' }
  try {
    const status = await getDriveConnectionStatus()
    if (!status.connected) return { fileId: null, reason: 'drive_not_connected' }

    const rootId = await ensureFolder(ROOT_FOLDER)
    const expenseId = await ensureFolder(EXPENSE_FOLDER, rootId)
    const userId = await ensureFolder(folderName, expenseId)
    const fileId = await uploadFile(
      input.bytes,
      sanitizeFilename(input.fileName),
      input.mimeType || 'application/octet-stream',
      userId,
    )
    return { fileId, reason: 'stored' }
  } catch (e) {
    // 원본 오류는 서버 로그로만 (인증 scope 한도 문구를 화면에 내보내지 않는다)
    console.error('[expense/storage] 드라이브 업로드 실패:', e)
    return { fileId: null, reason: 'upload_failed' }
  }
}

/** 드라이브에서 원본을 읽는다. 형식이 틀리거나 못 읽으면 null */
export async function readReceiptImage(fileId: string): Promise<{ bytes: Buffer; mimeType?: string } | null> {
  if (typeof fileId !== 'string' || !DRIVE_ID_RE.test(fileId)) return null
  try {
    const status = await getDriveConnectionStatus()
    if (!status.connected) return null
    const file = await streamFile(fileId)
    const chunks: Buffer[] = []
    for await (const chunk of file.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array))
    }
    return { bytes: Buffer.concat(chunks), mimeType: file.mimeType }
  } catch (e) {
    console.error('[expense/storage] 드라이브 읽기 실패:', e)
    return null
  }
}
