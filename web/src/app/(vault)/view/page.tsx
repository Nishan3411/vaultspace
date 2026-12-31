import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { View } from "@/views/view";

export const metadata: Metadata = { title: "Preview" };
export default function Page() {
  return <Suspense fallback={<Loading what="Opening" />}><View /></Suspense>;
}
