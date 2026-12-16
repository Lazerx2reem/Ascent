import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Ascent",
  description: "Training logs, send tracking, and AI-powered climbing analysis.",
};

// viewport-fit=cover lets the phone tab bar run under the home indicator and
// pad itself with env(safe-area-inset-*) instead of floating above a gap.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#F1F5F6",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
