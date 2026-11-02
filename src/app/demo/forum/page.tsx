import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Forum } from "@/components/forum/forum";
import "@/components/forum/forum.css";

export const metadata: Metadata = { title: "Le Forum", robots: { index: false, follow: false } };

/** Redesign demo, development only: the member experience as an old-school link aggregator, on the real API. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Forum />;
}
