import { Toaster } from 'sonner';
import { ModeBanner } from '@/shared/ui/mode-banner';
import { PullToRefresh } from '@/shared/ui/pull-to-refresh';
import { AttentionBadge } from '@/shared/ui/attention-badge';
import { requireOwnerPage } from '@/shared/auth';
import { OwnerSidebar, OwnerTabBar } from '@/modules/navigation/owner-nav';

export default async function OwnerLayout({ children }: { children: React.ReactNode }) {
  const session = await requireOwnerPage();
  const unread = session.unreadCount;

  return (
    <div className="flex min-h-dvh">
      <OwnerSidebar displayName={session.displayName} unread={unread} />
      <div className="min-w-0 flex-1">
        <ModeBanner mode={session.mode} role="OWNER" />
        {children}
      </div>
      <OwnerTabBar unread={unread} />
      <PullToRefresh />
      <AttentionBadge count={unread} />
      <Toaster position="top-center" richColors closeButton />
    </div>
  );
}
