import { APP_NAME, APP_TAGLINE } from "@/config/app";

/** Pie discreto de las pantallas de administración: marca y eslogan de la plataforma. */
export default function PlatformFooter() {
  return (
    <footer className="px-4 py-4 text-center text-xs text-ink-2">
      {APP_NAME} · {APP_TAGLINE}
    </footer>
  );
}
