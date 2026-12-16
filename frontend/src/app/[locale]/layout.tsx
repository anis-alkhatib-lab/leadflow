import "@fontsource-variable/geist";
import "@fontsource/ibm-plex-sans-arabic/400.css";
import "@fontsource/ibm-plex-sans-arabic/500.css";
import "@fontsource/ibm-plex-sans-arabic/600.css";
import "@fontsource/ibm-plex-sans-arabic/700.css";
import "../globals.css";
import { NextIntlClientProvider } from "next-intl";
import { setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Shell } from "@/components/shell";

export const metadata: Metadata = {
  title: "LeadFlow",
  description: "Bilingual lead routing and follow-up workspace",
  icons: { icon: "/leadflow.svg" },
};

export default async function Layout({ children, params }: {
  children: ReactNode; params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (locale !== "en" && locale !== "ar") notFound();
  setRequestLocale(locale);
  return <html lang={locale} dir={locale === "ar" ? "rtl" : "ltr"}><body>
    <NextIntlClientProvider>
      <Shell>{children}</Shell>
    </NextIntlClientProvider>
  </body></html>;
}
