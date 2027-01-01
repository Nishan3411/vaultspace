import type { Metadata } from "next";
import { Storage } from "@/views/storage";

export const metadata: Metadata = { title: "Storage" };
export default function Page() {
  return <Storage />;
}
