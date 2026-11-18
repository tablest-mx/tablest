/** Perfil del negocio para pantallas y tickets. Solo tipos: lo importan también los componentes de cliente. */
export type BusinessProfile = {
  /** Nombre comercial; sin él, el nombre del negocio. */
  displayName: string;
  hasLogo: boolean;
  /** WebP ≤ 512 px para pantalla (URL firmada) o null si no hay o no se pudo firmar. */
  logoUrl: string | null;
  /** PNG 1 bit para el ticket (URL firmada) o null si no hay o no se pudo firmar. */
  logoMonoUrl: string | null;
};
