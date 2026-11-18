/** Perfil del negocio para pantallas y tickets. Solo tipos: lo importan también los componentes de cliente. */
export type BusinessProfile = {
  /** Nombre comercial; sin él, el nombre del negocio. */
  displayName: string;
  /** Nombre comercial tal como lo guardó el dueño; null si no definió uno (el tablero usa `displayName`). */
  commercialName: string | null;
  hasLogo: boolean;
  /** WebP ≤ 512 px para pantalla (URL firmada) o null si no hay o no se pudo firmar. */
  logoUrl: string | null;
  /** PNG 1 bit para el ticket (URL firmada) o null si no hay o no se pudo firmar. */
  logoMonoUrl: string | null;
};
