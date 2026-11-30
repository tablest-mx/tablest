import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { staticSecurityHeaders } from "./src/lib/security/headers";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  // Sin la cabecera X-Powered-By: no anuncia el framework.
  poweredByHeader: false,
  // Cabeceras de seguridad estáticas (la CSP con nonce la pone src/proxy.ts).
  async headers() {
    return [{ source: "/:path*", headers: staticSecurityHeaders({ isDev: process.env.NODE_ENV !== "production" }) }];
  },
  // Las fotos del catálogo (máx. 5 MB) llegan por Server Action; el límite por defecto es 1 MB.
  experimental: { serverActions: { bodySizeLimit: "6mb" } },
  /* config options here */
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withNextIntl(nextConfig);
