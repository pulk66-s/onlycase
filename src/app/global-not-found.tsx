import type { Metadata } from "next";
import Link from "next/link";
import { themeBootScript } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = { title: "404 · OnlyCase", robots: { index: false } };

/**
 * An address that matches no route at all. Pages live under `app/[lang]`, whose root layout renders their own 404 in
 * the right language; this one only answers what never reaches it. It applies the visitor's theme like the root layout.
 */
export default function GlobalNotFound() {
  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeBootScript() }} /></head>
      <body className="min-h-full flex flex-col">
        <main className="legal-body">
          <h1>404</h1>
          <p>This page does not exist. <Link href="/">OnlyCase</Link></p>
        </main>
      </body>
    </html>
  );
}
