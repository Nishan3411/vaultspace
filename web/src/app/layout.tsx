import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/bodoni-moda/opsz.css";
import "@fontsource-variable/manrope/wght.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@/styles/tokens.css";
import "@/styles/base.css";
import "@/styles/parts.css";
import "@/styles/app.css";
import { SessionProvider } from "@/components/session";
import { ToastProvider } from "@/components/toast";

export const metadata: Metadata = {
  title: { default: "VaultSpace", template: "%s · VaultSpace" },
  description: "File storage and sharing that is encrypted in your browser before it is uploaded.",
  icons: { icon: "/icon.svg" },
  robots: { index: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: [{ media: "(prefers-color-scheme: light)", color: "#f5f3ef" }, { media: "(prefers-color-scheme: dark)", color: "#101211" }] };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>{/* eslint-disable-next-line @next/next/no-sync-scripts */}<script src="/theme.js" /></head>
      <body>
        <ToastProvider>
          <SessionProvider>{children}</SessionProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
