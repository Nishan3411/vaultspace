import type { Metadata } from "next";
import { Trash } from "@/views/lists";

export const metadata: Metadata = { title: "Trash" };
export default function Page() {
  return <Trash />;
}
