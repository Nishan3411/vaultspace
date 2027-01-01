import type { Metadata } from "next";
import { Shared } from "@/views/lists";

export const metadata: Metadata = { title: "Shared with me" };
export default function Page() {
  return <Shared />;
}
