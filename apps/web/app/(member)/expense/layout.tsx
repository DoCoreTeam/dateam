import { canOpen } from '@/lib/access/guard'
import AccessDenied from '@/components/ui/AccessDenied'
import { navLabel } from '@/lib/nav/menu'

/**
 * 영수증 정산의 문 (P0191 I06).
 *
 * 메뉴와 같은 판정(`lib/access/guard.ts`)을 묻는다. 표면 기본값이 관리자라 부여가 0건이면
 * 관리자만 들어오고, 관리자가 접근권한 화면에서 사람이나 조직에 열어 주면 그 사람도 들어온다.
 * 막힐 때는 홈으로 조용히 보내지 않고 여기서 무엇이 막혔는지 말한다.
 */
export default async function ExpenseLayout({ children }: { children: React.ReactNode }) {
  if (!(await canOpen('/expense'))) return <AccessDenied what={navLabel('/expense')} />
  return <>{children}</>
}
