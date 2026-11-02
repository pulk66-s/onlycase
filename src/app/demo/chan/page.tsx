import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Board } from "@/components/chan/board";
import "@/components/chan/chan.css";

export const metadata: Metadata = { title: "/oc/ - OnlyCase", robots: { index: false, follow: false } };

/** Redesign demo, development only: the member experience as an imageboard, on the real API. System fonts only, as boards do. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Board />;
}
