import type { Metadata } from "next";
import { Activity } from "@/views/activity";

export const metadata: Metadata = { title: "Activity" };
export default function Page() {
  return <Activity />;
}
