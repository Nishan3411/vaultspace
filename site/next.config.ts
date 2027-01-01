import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  output: "export",
  // Keep Next from writing instruction files into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  trailingSlash: true,
  reactStrictMode: true,
  // The encryption, the file symbols and the colours come from the app, in ../web. Both must share one copy of React and of libsodium.
  turbopack: {
    root: path.join(import.meta.dirname, ".."),
    resolveAlias: Object.fromEntries(["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "next/link", "next/navigation", "libsodium-wrappers-sumo", "lucide-react"].map((m) => [m, `./node_modules/${m}`]).concat([["three", "./node_modules/three/build/three.module.js"]])),
  },
  // Set SITE_BASE=/vaultspace when the site is served from a sub-path, as on GitHub Pages.
  basePath: process.env.SITE_BASE ?? "",
  env: { NEXT_PUBLIC_BASE: process.env.SITE_BASE ?? "" },
};

export default config;
