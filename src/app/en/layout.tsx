import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  openGraph: {
    locale: 'en_US',
    siteName: 'IPQC',
  },
};

export default function EnLayout({ children }: { children: ReactNode }) {
  return (
    <div lang="en" data-locale="en">
      <script
        dangerouslySetInnerHTML={{
          __html: "document.documentElement.lang='en';",
        }}
      />
      {children}
    </div>
  );
}
