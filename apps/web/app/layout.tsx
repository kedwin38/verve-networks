import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'ISP OS — Network Operations',
  description: 'ISP Operating System: subscribers, billing, policy, network control plane',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
