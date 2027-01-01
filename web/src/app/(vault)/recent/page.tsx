import type { Metadata } from "next";
import { Recent } from "@/views/lists";

export const metadata: Metadata = { title: "Recent" };
export default function Page() {
  return <Recent />;
}
