import type { Metadata } from "next";
import { Recovery } from "@/views/recovery";

export const metadata: Metadata = { title: "Recovery" };
export default function Page() {
  return <Recovery />;
}
