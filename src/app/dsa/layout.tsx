import LegalLayout from "../legal/layout";

/** Same frame as the legal pages (header, legal menu, draft notice, footer). */
export default function DsaLayout({ children }: LayoutProps<"/dsa">) {
  return <LegalLayout params={Promise.resolve({})}>{children}</LegalLayout>;
}
