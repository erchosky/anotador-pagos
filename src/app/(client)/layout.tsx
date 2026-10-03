import { Toaster } from 'sonner';
import { ModeBanner } from '@/shared/ui/mode-banner';
import { PullToRefresh } from '@/shared/ui/pull-to-refresh';
import { AttentionBadge } from '@/shared/ui/attention-badge';
import { requireClientPage } from '@/shared/auth';
import { ClientSidebar, ClientTabBar } from '@/modules/navigation/client-nav';

export default async function ClientLayout({ children }: { children: React.ReactNode }) {
  const session = await requireClientPage();
  const unread = session.unreadCount;

  return (
    <div className="flex min-h-dvh">
      <ClientSidebar displayName={session.displayName} unread={unread} />
      <div className="min-w-0 flex-1">
        <ModeBanner mode={session.mode} role="CLIENT" />
        {children}
      </div>
      <ClientTabBar unread={unread} />
      <PullToRefresh />
      <AttentionBadge count={unread} />
      <Toaster position="top-center" richColors closeButton />
    </div>
  );
}
