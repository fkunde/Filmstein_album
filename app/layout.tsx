import DesignNotes from "@/components/DesignNotes";
import type { Metadata } from "next";
import "./globals.css";
import { LanguageProvider, LanguagePicker } from "@/i18n/client";
import { getLanguage, getMessages } from "@/i18n/server";
import { ToastProvider } from "@/components/ui/ToastProvider";

const SNAPFLARE_VERSION = "v1.0.5";
const DEPLOY_COMMIT_SHA =
  process.env.VERCEL_GIT_COMMIT_SHA ||
  process.env.CF_PAGES_COMMIT_SHA ||
  process.env.COMMIT_SHA ||
  process.env.GITHUB_SHA ||
  "dev";
const GIT_SHORT_HASH = DEPLOY_COMMIT_SHA.slice(0, 7);

export const metadata: Metadata = {
  title: "Snapflare",
  description: "Photo project dashboard",
  icons: {
    icon: [{ url: `/icon?v=${GIT_SHORT_HASH}`, type: "image/svg+xml", sizes: "any" }],
    shortcut: [`/icon?v=${GIT_SHORT_HASH}`],
    apple: [{ url: `/apple-icon?v=${GIT_SHORT_HASH}`, sizes: "180x180", type: "image/svg+xml" }],
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const settings = await getLanguage();
  const messages = await getMessages();
  return (
    <html
      lang={settings.locale === "zh" ? "zh-CN" : settings.locale}
      className="h-full antialiased"
    >
      <body className="min-h-full flex flex-col">
        <LanguageProvider {...settings} messages={messages}>
        <ToastProvider>
        <div className="flex-1">{children}</div>
        <footer className="border-t border-gallery-line bg-gallery-paper/90 px-4 py-3 text-center text-xs text-gallery-stone tabular-nums backdrop-blur">
          <LanguagePicker /> · Snapflare by filmstein.com · © 2026 · {SNAPFLARE_VERSION} · #{GIT_SHORT_HASH}
        </footer>
        </ToastProvider>
        </LanguageProvider>
        {process.env.NODE_ENV==="development" && <DesignNotes/>}
      </body>
    </html>
  );
}
