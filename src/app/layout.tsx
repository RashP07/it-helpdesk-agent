import type { Metadata } from "next";
import { Providers } from "./providers";
import "@/styles/index.css";

export const metadata: Metadata = {
  title: "IT Helpdesk Agent",
  description: "An AI agent that answers IT questions and completes IT requests, within company policy.",
  icons: { icon: "/caret.svg" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // Caret theme: data-theme picks the palette; no data-mode, so light/dark follows the OS.
    <html lang="en" data-theme="slate">
      <body className="min-h-dvh bg-page text-ink">
        {/* isolation: isolate keeps Base UI popups stacked above the app (Caret install step 3). */}
        <div className="isolate min-h-dvh">
          <Providers>{children}</Providers>
        </div>
      </body>
    </html>
  );
}
