import type { Metadata } from "next";
import { Board } from "@/components/chan/board";
import "@/components/chan/chan.css";

export const metadata: Metadata = { title: "/oc/ - OnlyCase", robots: { index: false, follow: false } };

/** Redesign demo, experimental, labelled as such by the design switch: the member experience as an imageboard, on the real API. System fonts only, as boards do. */
export default function Page() {
  return <Board />;
}
