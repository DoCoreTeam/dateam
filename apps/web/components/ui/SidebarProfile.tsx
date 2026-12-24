'use client'

import { useState, useEffect, useRef } from 'react'
import { useIsOpen } from '@/lib/access/open-context'
import Link from 'next/link'
import { useRouter, usePathname } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { KeyRound, LogOut, ChevronUp, LayoutDashboard, Code2, BookOpen, Palette, Check, ChevronRight, Sparkles, SlidersHorizontal, ShieldCheck, ArrowLeftRight } from 'lucide-react'
import { surfaceOf, adminEntryFor } from '@/lib/nav/surface'
import { serviceSwitchLinks, SERVICE_SWITCH_LABEL } from '@/lib/nav/service-switch'
import { THEMES, type ThemeId } from '@/lib/themes'
import { clearPersistedSwrCache } from '@/lib/swr-persist'
import { clearPreviewCache } from '@/components/expense/upload/preview-store'
import { clearUploadDrafts } from '@/components/expense/upload/draft-store'
import styles from './sidebar-profile.module.css'
import { SESSION_ONLY_COOKIE } from '@/lib/auth/session-persistence'

interface SidebarProfileProps {
  name: string
  email: string
  isAdmin?: boolean
  currentTheme?: ThemeId
  defaultTheme?: ThemeId
  /**
   * 이 표면의 **설정** 링크들. «내 계정»과 구분선으로 나뉘어 위에 붙는다.
   *
   * 왜 여기인가: 영업 단계·멤버·설정은 처음 한 번 정하고 가끔 손보는 것이다.
   * 매일 쓰는 것 옆(사이드바)에 두면 매일 쓰는 것이 안 보인다
   * (기획 `docs/2026-08-27-crm-capture-first` 설계 3).
   * **지우는 게 아니라 옮기는 것** — 링크는 그대로 살아 있다.
   */
  settingsItems?: readonly { href: string; label: string }[]
  /** 그 묶음의 이름. 무엇의 설정인지 안 밝히면 «내 계정» 설정으로 읽힌다 */
  settingsLabel?: string
}

export default function SidebarProfile({ name, email, isAdmin = false, currentTheme, defaultTheme, settingsItems, settingsLabel }: SidebarProfileProps) {
  const pathname = usePathname()
  // 관리자 화면 안에서는 나가는 길이 필요하다 — 예전 AdminUserMenu가 하던 일.
  // 셸이 하나로 합쳐졌으니 계정 메뉴가 위치에 맞는 링크를 고른다.
  /**
   * 지금 어느 표면에 있나 — 판정은 SSOT 가 한다(`lib/nav/surface.ts`).
   *
   * 예전엔 여기서 `pathname.startsWith('/admin')` 한 줄로 끝냈다. 그래서
   * CRM·CI 에서는 계정 메뉴에 **나가는 문이 아니라 관리자 패널로 들어가는 문**이 떴고,
   * 그마저 관리자 전용이라 **일반 멤버는 갈 곳이 0개**였다
   * (사용자 지적 2026-08-24: "CRM에서는 멤버화면 가는 메뉴가 안나오면 되겠니?").
   */
  const surface = surfaceOf(pathname)
  /**
   * 나가는 문은 여기 없다 — **사이드바 하단 한 자리**로 옮겼다(§2-3-3 N-2 · `ShellExit`).
   * 여기 두면 같은 곳으로 가는 문이 두 개가 되고, 문구가 다르면 **다른 곳으로 읽힌다.**
   * 계정 메뉴는 «내 계정»만 다룬다.
   */
  const adminEntry = adminEntryFor(surface, isAdmin)
  /*
    **닫힌 곳은 안 그린다** (P0049 I05). 계정 메뉴도 표면을 건너간다 —
    보안·API Keys·개발자센터가 각각 다른 표면이라 관리자가 하나를 닫을 수 있다.
    비밀번호 변경은 표면이 아니라(`NOT_A_SURFACE`) 판정이 늘 참이다.
  */
  const isOpen = useIsOpen()
  /**
   * 옆으로 가는 길. **목록은 여기서 안 만든다**(`lib/nav/service-switch.ts`) —
   * 손으로 적으면 서비스가 하나 늘 때 이 줄만 안 따라온다. 빈 배열이면 묶음을 안 그린다.
   */
  const services = serviceSwitchLinks(pathname, isOpen)
  const [open, setOpen] = useState(false)
  const [servicesOpen, setServicesOpen] = useState(false)
  const [themeOpen, setThemeOpen] = useState(false)
  const [activeTheme, setActiveTheme] = useState<ThemeId | undefined>(currentTheme)
  const [applying, setApplying] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const router = useRouter()

  // 외부 prop이 바뀌면 동기화(서버 재검증 후)
  useEffect(() => { setActiveTheme(currentTheme) }, [currentTheme])

  const handleSelectTheme = async (id: ThemeId) => {
    if (applying) return
    const prev = activeTheme
    setApplying(true)
    // 낙관적 즉시 반영
    setActiveTheme(id)
    if (typeof document !== 'undefined') document.documentElement.setAttribute('data-theme', id)
    try {
      const res = await fetch('/api/user/theme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: id }),
      })
      const json = await res.json().catch(() => ({})) as { success?: boolean; error?: string }
      if (!res.ok || !json.success) throw new Error(json.error ?? '저장 실패')
      router.refresh() // SSR 재주입(영속 검증)
    } catch {
      // 롤백
      setActiveTheme(prev)
      if (typeof document !== 'undefined' && prev) document.documentElement.setAttribute('data-theme', prev)
    } finally {
      setApplying(false)
    }
  }

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false)
        setServicesOpen(false)
        setThemeOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        setServicesOpen(false)
        setThemeOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', handler)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  const handleLogout = async () => {
    const supabase = createClient()
    await supabase.auth.signOut()
    clearPersistedSwrCache() // 공유 PC 데이터 잔류 차단
    clearPreviewCache() // 받아 둔 영수증 원본(blob)도 놓는다, 클라이언트 이동이라 탭 메모리가 그대로 남는다
    clearUploadDrafts() // 영수증 검토 초안도 지운다, 다시 로그인하면 판독 결과가 되살아났다
    // 「로그인 상태 유지」 선택도 지운다, 다음 로그인이 다시 고른다
    document.cookie = `${SESSION_ONLY_COOKIE}=; Max-Age=0; path=/`
    router.push('/login')
    router.refresh()
  }

  const initial = name.charAt(0).toUpperCase()

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      {/* 드롭업 메뉴 */}
      {open && (
        <div
          style={{
            position: 'absolute',
            bottom: 'calc(100% + 0.5rem)',
            left: 0,
            right: 0,
            background: 'var(--nb-white)',
            border: 'var(--border-w) solid var(--border-color)',
            borderRadius: 'var(--radius)',
            overflow: 'visible', // 오른쪽 테마 서브메뉴 플라이아웃이 잘리지 않도록(hidden이면 clip됨)
            boxShadow: 'var(--shadow-md)',
            zIndex: 100,
          }}
        >
          {/*
            **옆으로 가는 길** (사용자 지적 2026-09-30: 「각 서비스에서 계정 메뉴에서 다른
            서비스로 이동할 수 있도록 구현되어 있는걸로 알고 있었는데?」).

            앞 판까지 이 자리에는 「여기 없다」는 주석만 있었다. 근거는 v0.7.716 인데 그때
            지적받은 것은 **셋 중 하나만 손으로 박혀 있던 것**이지 서비스가 여기 있는 것이
            아니었다. 그래서 하나를 지웠고, 옆으로 가는 길이 통째로 사라졌다 —
            하위 서비스에 들어가면 사이드바가 그 서비스 것으로 바뀌어 다른 서비스 이름이
            화면에서 없어지고, 옆으로 가려면 `/home` 에 나갔다 다시 들어가야 했다.

            나가는 문(N-2)과 **목적지가 다르다.** 그건 집으로 가고 이건 옆으로 간다.
            그리고 이번엔 **넷이 아니라 표 전체**가 온다 — 대접이 갈릴 자리가 없다.
          */}
          {services.length > 0 && (
            <>
              <div
                style={{ position: 'relative' }}
                onMouseEnter={() => setServicesOpen(true)}
                onMouseLeave={() => setServicesOpen(false)}
              >
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={servicesOpen}
                  onClick={() => setServicesOpen(true)}
                  className={styles.row}
                  data-open={servicesOpen}
                >
                  <ArrowLeftRight size={14} />
                  {SERVICE_SWITCH_LABEL}
                  <ChevronRight size={14} className={styles.chevron} />
                </button>

                {servicesOpen && (
                  <div role="menu" className={styles.flyout}>
                    {services.map((s) => (
                      /* 지금 서비스도 그린다 — 빼면 내가 어디 있는지 이 목록이 말을 안 한다 */
                      <Link
                        key={s.href}
                        href={s.href}
                        role="menuitem"
                        aria-current={s.current ? 'page' : undefined}
                        onClick={() => { setOpen(false); setServicesOpen(false) }}
                        className={styles.row}
                      >
                        <span className={styles.grow}>{s.label}</span>
                        {s.current && <Check size={14} style={{ flexShrink: 0, color: 'var(--brand)' }} />}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
              <div className={styles.divider} />
            </>
          )}
          {/**
            * 관리자 패널로 **들어가는** 문. 관리자 여부와 무관하게 판정한다 —
            * 여기에 `isAdmin &&` 을 걸면 일반 멤버가 다시 갇힌다(판정은 `adminEntryFor`).
            */}
          {adminEntry && (
            <>
              <Link href={adminEntry.href} onClick={() => setOpen(false)} className={styles.row}>
                <LayoutDashboard size={14} />
                {adminEntry.label}
              </Link>
              <div className={styles.divider} />
            </>
          )}
          {settingsItems && settingsItems.length > 0 && (
            <>
              <div className={styles.groupLabel}>
                {settingsLabel ?? '설정'}
              </div>
              {settingsItems.map((it) => (
                <Link
                  key={it.href}
                  href={it.href}
                  onClick={() => setOpen(false)}
                  className={styles.row}
                >
                  <SlidersHorizontal size={14} />
                  {it.label}
                </Link>
              ))}
              <div className={styles.divider} />
            </>
          )}
          <Link
            href="/change-password"
            onClick={() => setOpen(false)}
            className={styles.row}
          >
            <KeyRound size={14} />
            비밀번호 변경
          </Link>
          {isOpen('/security') && (
          <Link
            href="/security"
            onClick={() => setOpen(false)}
            className={styles.row}
          >
            <ShieldCheck size={14} />
            보안
          </Link>
          )}
          {isOpen('/api-keys') && (
          <Link
            href="/api-keys"
            onClick={() => setOpen(false)}
            className={styles.row}
          >
            <Code2 size={14} />
            API Keys
          </Link>
          )}
          {isOpen('/develop') && (
          <Link
            href="/develop"
            onClick={() => setOpen(false)}
            className={styles.row}
          >
            <BookOpen size={14} />
            개발자센터
          </Link>
          )}
          <div className={styles.divider} />
          {/* 패치노트 — 사이드바 버전 클릭과 동일한 모달을 window 이벤트로 연다(MobileShell이 수신). */}
          <button
            type="button"
            onClick={() => { setOpen(false); if (typeof window !== 'undefined') window.dispatchEvent(new Event('open-patchnotes')) }}
            className={styles.row}
          >
            <Sparkles size={14} />
            패치노트
          </button>
          <div className={styles.divider} />
          {/* 테마변경 — 오른쪽 서브메뉴로 개인 테마 선택 (호버/클릭 모두 열림) */}
          <div
            style={{ position: 'relative' }}
            onMouseEnter={() => setThemeOpen(true)}
            onMouseLeave={() => setThemeOpen(false)}
          >
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={themeOpen}
              onClick={() => setThemeOpen(true)}
              className={styles.row}
              data-open={themeOpen}
            >
              <Palette size={14} />
              테마변경
              <ChevronRight size={14} className={styles.chevron} />
            </button>

            {themeOpen && (
              <div
                role="menu"
                style={{
                  position: 'absolute',
                  left: '100%', // 간격 없이 인접 — 호버 이동 시 mouseleave 누락 방지
                  bottom: 0,
                  minWidth: 210,
                  background: 'var(--nb-white)',
                  border: 'var(--border-w) solid var(--border-color)',
                  borderRadius: 'var(--radius)',
                  overflow: 'hidden',
                  boxShadow: 'var(--shadow-md)',
                  zIndex: 110,
                }}
              >
                {THEMES.map(t => {
                  const selected = activeTheme === t.id
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      disabled={applying}
                      data-theme={t.id}
                      onClick={() => handleSelectTheme(t.id)}
                      className={styles.row}
                    >
                      {/* 테마 정체성 미니 스와치 (data-theme 스코프 → 해당 테마 토큰) */}
                      <span style={{ display: 'flex', gap: '3px', flexShrink: 0 }}>
                        <span style={{ width: 14, height: 14, borderRadius: 'var(--radius)', background: 'var(--brand)', border: 'var(--hairline) solid var(--border-color)' }} />
                        <span style={{ width: 14, height: 14, borderRadius: 'var(--radius)', background: 'var(--accent)', border: 'var(--hairline) solid var(--border-color)' }} />
                        <span style={{ width: 14, height: 14, borderRadius: 'var(--radius)', background: 'var(--surface-bg)', border: 'var(--hairline) solid var(--border-color)' }} />
                      </span>
                      <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--text)' }}>
                        {t.label}
                        {t.id === defaultTheme && (
                          <span style={{ marginLeft: '0.375rem', fontSize: 'var(--fs-2xs)', fontWeight: 600, color: 'var(--color-text-muted)' }}>(디폴트)</span>
                        )}
                      </span>
                      {selected && <Check size={14} style={{ flexShrink: 0, color: 'var(--brand)' }} />}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
          <div className={styles.divider} />
          <button
            onClick={handleLogout}
            className={`${styles.row} ${styles.rowDanger}`}
          >
            <LogOut size={14} />
            로그아웃
          </button>
        </div>
      )}

      {/* 프로필 버튼 */}
      <button
        ref={triggerRef}
        data-testid="sidebar-profile-trigger"
        onClick={() => setOpen(!open)}
        className={styles.trigger}
        data-open={open}
      >
        {/* 아바타 */}
        <div
          style={{
            width: '2rem',
            height: '2rem',
            borderRadius: '50%',
            background: 'var(--brand)',
            border: 'var(--border-w-2) solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            fontSize: 'var(--fs-sm)',
            fontWeight: 700,
            /* brand 배경 위 글자색은 테마마다 다르다 — 'white' 고정이면 테마를 못 따라간다 */
            color: 'var(--brand-fg)',
          }}
        >
          {initial}
        </div>

        {/* 이름 + 이메일 */}
        <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
          <div
            style={{
              fontSize: 'var(--fs-sm)',
              fontWeight: 700,
              color: 'var(--sidebar-fg)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {name}
          </div>
          <div
            style={{
              fontSize: 'var(--fs-2xs)',
              color: 'var(--color-text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {email}
          </div>
        </div>

        <ChevronUp
          size={14}
          color="var(--color-text-muted)"
          style={{
            flexShrink: 0,
            transform: open ? 'rotate(0deg)' : 'rotate(180deg)',
            transition: 'transform 200ms',
          }}
        />
      </button>
    </div>
  )
}
