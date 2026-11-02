import type { Metadata } from "next";
import { Forum } from "@/components/forum/forum";
import "@/components/forum/forum.css";

export const metadata: Metadata = { title: "Le Forum", robots: { index: false, follow: false } };

/** Redesign demo, experimental, labelled as such by the design switch: the member experience as an old-school link aggregator, on the real API. */
export default function Page() {
  return <Forum />;
}
