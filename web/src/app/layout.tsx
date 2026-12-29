import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./globals.css";
import { SessionProvider } from "@/components/session";
import { ToastProvider } from "@/components/toast";

export const metadata: Metadata = {
  title: { default: "VaultSpace", template: "%s · VaultSpace" },
  description: "File storage and sharing that is encrypted in your browser before it is uploaded.",
  icons: { icon: "/icon.svg" },
  robots: { index: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: [{ media: "(prefers-color-scheme: light)", color: "#eef1ec" }, { media: "(prefers-color-scheme: dark)", color: "#0d1412" }] };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <ToastProvider>
          <SessionProvider>{children}</SessionProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
