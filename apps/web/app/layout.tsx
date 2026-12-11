import type { Metadata, Viewport } from "next";
import { Fraunces, Inter } from "next/font/google";
import "./globals.css";
import { SITE } from "@/lib/site";

// Both fonts are SIL Open Font License; next/font self-hosts them at build time.
const display = Fraunces({ subsets: ["latin"], variable: "--font-display", display: "swap" });
const sans = Inter({ subsets: ["latin"], variable: "--font-sans", display: "swap" });

export const metadata: Metadata = {
  title: `${SITE.name}: ${SITE.subtitle}`,
  description: SITE.tagline,
};

export const viewport: Viewport = {
  themeColor: "#1B1838",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable}`}>
      <body className="min-h-screen bg-ink font-sans text-paleeye antialiased">{children}</body>
    </html>
  );
}
