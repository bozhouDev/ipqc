import type { ReactNode } from 'react';
import { HistoryDrawer } from '@/components/layout/HistoryDrawer';
import { SiteFooter } from '@/components/layout/SiteFooter';
import { SiteHeader } from '@/components/layout/SiteHeader';
import { UiProvider } from '@/components/layout/ToastProvider';
import { BookmarkPrompt } from '@/components/ui/BookmarkPrompt';

export function PageShell({ children }: { children: ReactNode }) {
  return (
    <UiProvider>
      <div className="flex min-h-screen flex-col">
        <SiteHeader />
        <main className="ipqc-container w-full flex-1">{children}</main>
        <SiteFooter />
        <HistoryDrawer />
        <BookmarkPrompt />
      </div>
    </UiProvider>
  );
}
