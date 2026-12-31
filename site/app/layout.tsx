import "@fontsource-variable/bodoni-moda/opsz.css";
import "@fontsource-variable/manrope/wght.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "../../web/src/styles/tokens.css";
import "../../web/src/styles/base.css";
import "../../web/src/styles/parts.css";
import "./site.css";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { preload } from "react-dom";
import { Footer, Header } from "~/components/frame";

const DISPLAY = new URL("@fontsource-variable/bodoni-moda/files/bodoni-moda-latin-opsz-normal.woff2", import.meta.url).href;
const TEXT = new URL("@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2", import.meta.url).href;

export const metadata: Metadata = {
  title: { default: "VaultSpace: your files, under your control", template: "%s | VaultSpace" },
  description: "File storage and sharing that is locked in your browser before it is uploaded. One program you run yourself.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#f5f3ef", colorScheme: "light" };

export default function Layout({ children }: { children: ReactNode }) {
  for (const f of [DISPLAY, TEXT]) preload(f, { as: "font", type: "font/woff2", crossOrigin: "" });
  return (
    <html lang="en" data-theme="light">
      <body>
        <Header />
        <main id="main">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
