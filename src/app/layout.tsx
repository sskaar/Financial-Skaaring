import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Nunito } from "next/font/google";
import "./globals.css";
import { DemoMode } from "./DemoMode";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// "Playful Partner" visual identity (docs/DESIGN.md Phase 6 polish, chosen
// 2026-08-09 after UX research into household/couple-friendly finance apps):
// a rounded, friendly display face for headings and large dollar amounts,
// layered alongside Geist Sans (kept for body/table text) rather than
// replacing it — see globals.css's `--font-display` token.
const nunito = Nunito({
  variable: "--font-nunito",
  subsets: ["latin"],
  weight: ["700", "800", "900"],
});

// PWA install metadata (docs/DESIGN.md §3 PWA row). `appleWebApp.capable`
// only emits the modern `mobile-web-app-capable` meta tag on Next.js 15+;
// iOS Safari's standalone-mode detection still keys off the legacy
// `apple-mobile-web-app-capable` tag too, so it's added explicitly via
// `other` below.
export const metadata: Metadata = {
  title: "Household Budgeting",
  description: "Private, phone-first household budgeting app.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Budgeting",
  },
  other: {
    "apple-mobile-web-app-capable": "yes",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // viewport-fit=cover + env(safe-area-inset-*) in globals.css/AppNav.tsx is
  // what lets the fixed bottom nav sit correctly above the home-indicator
  // area on notched iPhones instead of being cut off or floating with a gap.
  viewportFit: "cover",
  themeColor: "#e8604c",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      // data-demo is set by the script below before first paint, so the server markup differs by design.
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${nunito.variable} h-full antialiased`}
    >
      <head>
        {/* Demo mode (DemoMode.tsx): applied before first paint so no real number flashes on load. */}
        <script
          dangerouslySetInnerHTML={{
            __html: "try{if(localStorage.getItem('demo-mode')==='1')document.documentElement.dataset.demo='on'}catch(e){}",
          }}
        />
      </head>
      <body className="min-h-full flex flex-col bg-surface text-ink font-sans">
        <DemoMode />
        {children}
      </body>
    </html>
  );
}
