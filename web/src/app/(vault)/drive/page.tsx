import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { Drive } from "@/views/drive";

export const metadata: Metadata = { title: "Files" };
export default function Page() {
  return <Suspense fallback={<Loading what="Opening" />}><Drive /></Suspense>;
}
