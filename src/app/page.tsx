import type { Metadata } from "next";
import { Home } from "@/components/home";
import { HOME_ALTERNATES } from "@/lib/site";

export const metadata: Metadata = {
  alternates: { canonical: "/", languages: HOME_ALTERNATES },
};

export default function Page() {
  return <Home locale={null} />;
}
