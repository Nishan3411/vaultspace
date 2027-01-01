import type { Metadata } from "next";
import { Links } from "@/views/links";

export const metadata: Metadata = { title: "Links" };
export default function Page() {
  return <Links />;
}
