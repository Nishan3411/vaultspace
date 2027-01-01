import type { Metadata } from "next";
import { Upload } from "@/views/upload";

export const metadata: Metadata = { title: "Upload" };
export default function Page() {
  return <Upload />;
}
