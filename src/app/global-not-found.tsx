import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = { title: "404 · OnlyCase", robots: { index: false } };

/**
 * An address that matches no route at all. Pages live under `app/[lang]`, whose root layout renders their own 404 in
 * the right language; this one only answers what never reaches it.
 */
export default function GlobalNotFound() {
  return (
    <html lang="en">
      <body className="min-h-full flex flex-col">
        <main className="legal-body">
          <h1>404</h1>
          <p>This page does not exist. <Link href="/">OnlyCase</Link></p>
        </main>
      </body>
    </html>
  );
}
