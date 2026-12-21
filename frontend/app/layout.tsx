import type { Metadata, Viewport } from "next";
import AppBoot from "@/components/AppBoot";
import ThemeApplier from "@/components/ThemeApplier";
import "./globals.css";

export const metadata: Metadata = {
  title: "نظام إدارة سكن الموظفين",
  description: "إدارة المباني والغرف والأسرّة والسكان والمتعهدين والطلبات",
  applicationName: "Housing System",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // لا نمنع التكبير: منعه يضرّ ذوي ضعف البصر ويكسر معايير الإتاحة.
  themeColor: "#1769e0",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ar" dir="rtl">
      <body>
        <ThemeApplier />
        <AppBoot />
        {children}
      </body>
    </html>
  );
}
