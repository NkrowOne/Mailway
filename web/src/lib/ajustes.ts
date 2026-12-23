/**
 * Las pestañas de Ajustes. Las usan la página y «Buscar en el panel», que
 * también encuentra cada una por lo que contiene.
 */
export const SECCIONES_AJUSTES: { to: string; label: string; contiene: string }[] = [
  { to: '/ajustes', label: 'General', contiene: 'identidad del servidor nombre dominio base IP pública' },
  {
    to: '/ajustes/servidor-de-correo',
    label: 'Servidor de correo',
    contiene: 'motor Stalwart certificado TLS correo no deseado límites de envío',
  },
  { to: '/ajustes/correo-web', label: 'Correo web', contiene: 'webmail general automático Bulwark Roundcube logotipo' },
  { to: '/ajustes/autoconfiguracion', label: 'Autoconfiguración', contiene: 'autoconfig autodiscover' },
  { to: '/ajustes/traefik', label: 'Traefik', contiene: 'rutas token' },
  { to: '/ajustes/datos-de-trafico', label: 'Datos de tráfico', contiene: 'conservación autorización judicial' },
];

/** Las mismas, con el nombre que llevan fuera de Ajustes. */
export const PAGINAS_AJUSTES = SECCIONES_AJUSTES.map((s) => ({ ...s, label: `Ajustes → ${s.label}` }));
