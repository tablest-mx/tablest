import type { Metadata } from "next";
import { Inter, Geist_Mono } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import { pageTitle } from "@/lib/branding/names";
import { getCurrentBranding } from "@/lib/branding/current";
import PrintNotice from "./imprimir/_components/PrintNotice";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/** Título de la pestaña: el nombre del restaurante con sesión de negocio; si no, el de la plataforma. */
export async function generateMetadata(): Promise<Metadata> {
  const brand = await getCurrentBranding();
  return { title: pageTitle(brand?.displayName) };
}

// Aplica el tema guardado antes del primer render para evitar parpadeo.
const themeScript = `try{var t=localStorage.getItem("theme");if(t==="dark")document.documentElement.classList.add("dark")}catch(e){}`;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const locale = await getLocale();

  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${inter.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-full flex flex-col">
        <NextIntlClientProvider>
          {children}
          {/* Aviso global de impresiones fallidas: sobrevive al cambio de pantalla. */}
          <PrintNotice />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
