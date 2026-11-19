import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import es from "@/i18n/messages/es.json";
import BusinessMark from "@/components/BusinessMark";
import type { BusinessProfile } from "@/lib/branding/types";

/** Personalización (revisión, G5 y G7): marca del restaurante en pantalla y formulario del negocio. */

vi.mock("@/app/settings/negocio/actions", () => ({
  saveBusinessNameAction: vi.fn(),
  uploadBusinessLogoAction: vi.fn(),
  removeBusinessLogoAction: vi.fn(),
}));

const LOGO = "https://example.test/logo.webp";

/** Clases del elemento que contiene a la imagen (el padre directo del <img>). */
function imgWrapperClasses(html: string): string {
  const m = html.match(/<(?:div|span)[^>]*class="([^"]*)"[^>]*><img/);
  return m ? m[1] : "";
}

describe("BusinessMark", () => {
  it("el logo va en un contenedor claro (no desaparece en tema oscuro) y es decorativo (alt vacío)", () => {
    const html = renderToString(h(BusinessMark, { name: "Mary Kekas", logoUrl: LOGO }));
    expect(html).toContain('alt=""');
    expect(imgWrapperClasses(html)).toMatch(/\bbg-logo-bg\b/);
    expect(imgWrapperClasses(html)).toMatch(/\bp-1\b/);
    expect(imgWrapperClasses(html)).toMatch(/\brounded-lg\b/);
    expect(html).toContain("Mary Kekas");
  });

  it("sin logo, solo el nombre", () => {
    const html = renderToString(h(BusinessMark, { name: "Mary Kekas", logoUrl: null }));
    expect(html).not.toContain("<img");
    expect(html).toContain("Mary Kekas");
  });
});

describe("BusinessForm", () => {
  const profile = (over: Partial<BusinessProfile>): BusinessProfile => ({
    displayName: "Mary Kekas",
    commercialName: null,
    hasLogo: true,
    logoUrl: LOGO,
    logoMonoUrl: "https://example.test/mono.png",
    ...over,
  });

  async function render(initial: BusinessProfile, orgName = "Mary Kekas") {
    const { default: BusinessForm } = await import("@/app/settings/negocio/_components/BusinessForm");
    return renderToString(
      h(NextIntlClientProvider, {
        locale: "es",
        messages: es,
        timeZone: "UTC",
        children: h(BusinessForm, { orgId: "o1", orgName, initial }),
      }),
    );
  }

  it("un nombre comercial igual al nombre del negocio se muestra en el campo (no queda vacío)", async () => {
    const html = await render(profile({ commercialName: "Mary Kekas", displayName: "Mary Kekas" }));
    expect(html).toMatch(/<input[^>]*value="Mary Kekas"/);
  });

  it("sin nombre comercial, el campo empieza vacío", async () => {
    const html = await render(profile({ commercialName: null }));
    expect(html).not.toMatch(/<input[^>]*value="Mary Kekas"/);
  });

  it("vista previa en pantalla: contenedor claro y alt con el nombre", async () => {
    const html = await render(profile({ commercialName: "Taquería Centro", displayName: "Taquería Centro" }));
    const img = html.match(/<img[^>]*src="https:\/\/example\.test\/logo\.webp"[^>]*>/)?.[0] ?? "";
    expect(img).toContain('alt="Logo de Taquería Centro"');
    const before = html.slice(0, html.indexOf(img));
    const wrapper = before.match(/class="([^"]*)"[^>]*>$/)?.[1] ?? "";
    expect(wrapper).toMatch(/\bbg-logo-bg\b/);
    expect(wrapper).toMatch(/\bp-1\b/);
  });
});
