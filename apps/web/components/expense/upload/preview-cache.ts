'use client'

/**
 * 영수증 원본 미리보기를 한 번 받아 이 탭에 들고 있는 곳 (보관 규칙은 preview-store.ts)
 *
 * 원본 창구(/api/expense/images/{hash})는 내 것만 주려고 private, no-store 라 브라우저가 다시 쓰지 않는다.
 * 그래서 같은 원본을 또 그릴 때마다 서버에서 다시 받아 1초 넘게 빈칸이었다.
 * 받은 내용을 blob 주소로 들고 있다가 다시 쓰고, 다음에 열 줄의 원본은 미리 받아 둔다.
 */
import { imageUrl, previewKindOf } from './upload-logic'
import { PREFETCH_CONCURRENCY, runPrefetchQueue, sharedPreviewStore, type PreviewEntry } from './preview-store'

export type { PreviewEntry } from './preview-store'
export { clearPreviewCache } from './preview-store'

function fetcherFor(src: string, filename: string) {
  return async (): Promise<PreviewEntry | null> => {
    try {
      const res = await fetch(src, { credentials: 'same-origin' })
      if (!res.ok) return null
      const blob = await res.blob()
      return { url: URL.createObjectURL(blob), kind: previewKindOf(blob.type, filename) }
    } catch {
      return null
    }
  }
}

/** 화면에 걸 원본. 다 쓰면 release 를 불러야 넘칠 때 내보낼 수 있다 */
export function acquirePreview(hash: string | null, filename: string): { promise: Promise<PreviewEntry | null>; release: () => void } {
  const src = imageUrl(hash)
  if (!hash || !src) return { promise: Promise.resolve(null), release: () => {} }
  return sharedPreviewStore().acquire(hash, fetcherFor(src, filename))
}

/**
 * 앞으로 열 줄들의 원본을 순서대로 둘씩 미리 받는다. 최근성은 올리지 않는다.
 * 돌려준 함수를 부르면 아직 시작하지 않은 것은 받지 않는다 (열린 줄이 바뀌어 순서를 다시 짤 때)
 */
export function prefetchPreviews(list: readonly { hash: string; filename: string }[]): () => void {
  let cancelled = false
  const byHash = new Map(list.map((x) => [x.hash, x.filename]))
  const store = sharedPreviewStore()
  void runPrefetchQueue([...byHash.keys()], (hash) => {
    const src = imageUrl(hash)
    return src ? store.load(hash, fetcherFor(src, byHash.get(hash) ?? ''), { touch: false }) : Promise.resolve(null)
  }, { concurrency: PREFETCH_CONCURRENCY, isCancelled: () => cancelled })
  return () => { cancelled = true }
}
