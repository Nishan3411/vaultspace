import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { Versions } from "@/views/versions";

export const metadata: Metadata = { title: "Versions" };
export default function Page() {
  return <Suspense fallback={<Loading what="Opening" />}><Versions /></Suspense>;
}
