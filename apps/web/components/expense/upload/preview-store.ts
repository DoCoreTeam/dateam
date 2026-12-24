/**
 * 영수증 원본 미리보기 보관 (순수 부분과 이 탭 하나의 보관소)
 *
 * 원본 창구는 private, no-store 라 브라우저가 다시 쓰지 않아, 받은 내용을 blob 주소로 이 탭 메모리에 들고 있다.
 * 지킬 것 셋
 * - 화면에 걸린 주소는 놓지 않는다: 쓰는 쪽이 acquire 로 참조를 잡고 release 로 푼다, 넘칠 때는 참조 0 인 것만 내보낸다
 * - 미리 받기(prefetch)는 최근성을 올리지 않는다: 미리 받은 것 때문에 실제로 보는 것이 밀려나지 않게
 * - 로그아웃과 올리기 화면을 떠날 때 clearPreviewCache 로 전부 놓는다: 공유 PC 에 남의 영수증이 남지 않게
 *
 * 이 파일은 아무것도 import 하지 않는다. 로그아웃 단추(SidebarProfile)가 올리기 화면의 규칙을 끌고 가지 않게 하려고
 */

export interface PreviewEntry { url: string; kind: 'image' | 'pdf' }

/** 원본 하나를 받아 오는 함수. 못 받으면 null */
export type PreviewFetcher<E extends { url: string }> = () => Promise<E | null>

export interface PreviewStore<E extends { url: string } = PreviewEntry> {
  /** 받거나 받아 둔 것을 준다. touch 가 거짓이면(미리 받기) 최근성을 올리지 않는다 */
  load: (key: string, fetcher: PreviewFetcher<E>, opts?: { touch?: boolean }) => Promise<E | null>
  /** 화면에 걸 때. 풀 때까지 내보내지 않는다. release 는 여러 번 불러도 한 번만 푼다 */
  acquire: (key: string, fetcher: PreviewFetcher<E>) => { promise: Promise<E | null>; release: () => void }
  /** 전부 놓는다. 받는 중이던 것도 끝나는 대로 놓는다 */
  clear: () => void
  /** 들고 있는 키, 오래된 것부터 */
  keys: () => string[]
}

interface Slot<E> { promise: Promise<E | null>; refs: number }

/** 들고 있는 원본 수의 기본값. 넘치면 가장 오래 안 쓴 것부터, 참조 0 인 것만 놓는다 */
export const PREVIEW_CACHE_MAX = 24

export function createPreviewStore<E extends { url: string } = PreviewEntry>(
  opts: { max: number; revoke: (url: string) => void },
): PreviewStore<E> {
  const slots = new Map<string, Slot<E>>()

  /** 보관소에서 빼고 주소를 놓는다. 받는 중이면 끝난 뒤에 놓는다 */
  function drop(key: string, slot: Slot<E>): void {
    if (slots.get(key) === slot) slots.delete(key)
    void slot.promise.then((e) => { if (e) opts.revoke(e.url) })
  }

  function evictOverflow(): void {
    for (const [key, slot] of [...slots]) {
      if (slots.size <= opts.max) return
      if (slot.refs === 0) drop(key, slot)
    }
  }

  function slotFor(key: string, fetcher: PreviewFetcher<E>, touch: boolean): Slot<E> {
    const hit = slots.get(key)
    if (hit) {
      if (touch) { slots.delete(key); slots.set(key, hit) }
      return hit
    }
    const slot: Slot<E> = { promise: fetcher().catch(() => null), refs: 0 }
    slots.set(key, slot)
    // 실패는 들고 있지 않는다, 다음에 다시 받는다
    void slot.promise.then((e) => { if (!e && slots.get(key) === slot) slots.delete(key) })
    return slot
  }

  return {
    load(key, fetcher, { touch = true } = {}) {
      const slot = slotFor(key, fetcher, touch)
      evictOverflow()
      return slot.promise
    },
    acquire(key, fetcher) {
      const slot = slotFor(key, fetcher, true)
      slot.refs += 1
      evictOverflow()
      let released = false
      return {
        promise: slot.promise,
        release() {
          if (released) return
          released = true
          slot.refs = Math.max(0, slot.refs - 1)
          // 걸어 둔 동안 넘쳤으면 이제 내보낼 수 있다
          evictOverflow()
        },
      }
    },
    clear() {
      for (const [key, slot] of [...slots]) drop(key, slot)
    },
    keys: () => [...slots.keys()],
  }
}

/** 한꺼번에 미리 받는 수. 원본 창구와 AI 판독이 같은 서버를 쓰므로 둘씩만 */
export const PREFETCH_CONCURRENCY = 2

/**
 * 키를 앞에서부터 concurrency 개씩 차례로 받는다. isCancelled 가 참이 되면 다음 키부터 시작하지 않는다.
 * 받는 쪽(load)은 이미 받아 둔 것을 다시 받지 않으므로, 같은 목록을 다시 불러도 남은 것만 받는다
 */
export async function runPrefetchQueue(
  keys: readonly string[],
  load: (key: string) => Promise<unknown>,
  opts: { concurrency: number; isCancelled: () => boolean },
): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < keys.length && !opts.isCancelled()) {
      const key = keys[next++]
      await load(key).catch(() => null)
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, keys.length) }, worker))
}

let shared: PreviewStore | null = null

/** 이 탭 하나의 보관소 */
export function sharedPreviewStore(): PreviewStore {
  if (!shared) shared = createPreviewStore({ max: PREVIEW_CACHE_MAX, revoke: (url) => URL.revokeObjectURL(url) })
  return shared
}

/** 받아 둔 원본을 전부 놓는다 (로그아웃, 올리기 화면을 떠날 때) */
export function clearPreviewCache(): void {
  shared?.clear()
}
