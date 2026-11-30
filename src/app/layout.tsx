import type { Metadata } from "next";
import { Inter, Geist_Mono } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import { headers } from "next/headers";
import { getCurrentBusinessName } from "@/lib/branding/current";
import { BRAND_PATH_HEADER, resolveTitle } from "@/lib/branding/title";
import { CSP_HEADER, nonceFromCsp } from "@/lib/security/headers";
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

/**
 * Título de la pestaña: en las pantallas del negocio, su nombre (solo el nombre: sin firmar logos);
 * en `/`, login, registro, PIN y tickets, el de la plataforma sin consultar la base. La ruta la
 * pone el proxy en `BRAND_PATH_HEADER`.
 */
export async function generateMetadata(): Promise<Metadata> {
  const pathname = (await headers()).get(BRAND_PATH_HEADER);
  return { title: await resolveTitle(pathname, getCurrentBusinessName) };
}

// Aplica el tema guardado antes del primer render para evitar parpadeo.
const themeScript = `try{var t=localStorage.getItem("theme");if(t==="dark")document.documentElement.classList.add("dark")}catch(e){}`;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const locale = await getLocale();
  // Nonce de la CSP (lo pone el proxy): el script inline del tema lo necesita.
  const nonce = nonceFromCsp((await headers()).get(CSP_HEADER));

  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${inter.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: themeScript }} />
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
