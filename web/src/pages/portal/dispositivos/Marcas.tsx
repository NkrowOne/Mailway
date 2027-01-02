import type { ReactNode } from 'react';

/*
  Insignias y logotipos de terceros (regla de Legal, 22-12-2026): solo las
  insignias oficiales de Google Play y Microsoft Store y el logotipo de
  Thunderbird, sin cambios, descargados de su página oficial (origen y huella
  en public/marcas/ORIGEN.md), enlazados a su ficha y nunca más grandes que la
  marca del servicio. Apple (Mail, App Store) y Outlook van en texto con un
  icono neutro propio: sus marcas no se pueden usar sin licencia.
*/

/** Fichas oficiales de Thunderbird: la app de Android y el programa de escritorio. */
export const FICHAS = {
  thunderbirdAndroid: 'https://play.google.com/store/apps/details?id=net.thunderbird.android',
  thunderbirdWindows: 'https://apps.microsoft.com/detail/9pm5vm1s3vmq',
  thunderbirdDescarga: 'https://www.thunderbird.net/es-ES/download/',
} as const;

const ENLACE_EXTERNO = { target: '_blank', rel: 'noreferrer noopener' } as const;

/**
 * Insignia «Disponible en Google Play». La imagen oficial trae su propio
 * margen transparente: se muestra entera, sin recortarlo.
 */
export function InsigniaGooglePlay({ href }: { href: string }) {
  return (
    <a href={href} {...ENLACE_EXTERNO} className="inline-flex shrink-0 rounded-lg focus-visible:outline-offset-2">
      <img
        src="/marcas/google-play-es.png"
        alt="Disponible en Google Play"
        width={646}
        height={250}
        className="h-[4.5rem] w-auto"
      />
    </a>
  );
}

/** Insignia «Consíguelo de Microsoft», en su tamaño mínimo recomendado o mayor. */
export function InsigniaMicrosoftStore({ href }: { href: string }) {
  return (
    <a href={href} {...ENLACE_EXTERNO} className="inline-flex shrink-0 rounded-md focus-visible:outline-offset-2">
      <img
        src="/marcas/microsoft-store-es.svg"
        alt="Consíguelo de Microsoft"
        width={161}
        height={44}
        className="h-12 w-auto"
      />
    </a>
  );
}

/** Logotipo de Thunderbird, siempre junto a su nombre escrito. */
export function LogoThunderbird({ tamano = 40 }: { tamano?: number }) {
  return (
    <img
      src="/marcas/thunderbird.png"
      alt=""
      aria-hidden
      width={tamano}
      height={tamano}
      className="shrink-0"
      style={{ width: tamano, height: tamano }}
    />
  );
}

/** Iconos neutros propios (trazo de 1,6 sobre 24): móvil, ordenador, sobre y navegador. */
export type IconoNeutro = 'movil' | 'ordenador' | 'sobre' | 'navegador' | 'ajustes' | 'calendario';

const TRAZOS: Record<IconoNeutro, ReactNode> = {
  movil: (
    <>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
      <path d="M10.5 18.5h3" />
    </>
  ),
  ordenador: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="1.8" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  sobre: (
    <>
      <rect x="3" y="5.5" width="18" height="13" rx="1.8" />
      <path d="M3.8 7l8.2 6 8.2-6" />
    </>
  ),
  navegador: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="1.8" />
      <path d="M3 9h18M6.2 6.8h.1M8.7 6.8h.1" />
    </>
  ),
  ajustes: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </>
  ),
  calendario: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="1.8" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
};

export function Icono({ nombre, className = 'h-5 w-5' }: { nombre: IconoNeutro; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      {TRAZOS[nombre]}
    </svg>
  );
}

/** Nota de marcas al pie de la página: siempre que salga una insignia o un logotipo ajeno. */
export function NotaMarcas({ servicio }: { servicio: string }) {
  return (
    <p className="max-w-[70ch] text-micro text-tinta-3">
      Google Play y el logotipo de Google Play son marcas de Google LLC. Microsoft, Outlook y el logotipo de Microsoft
      Store son marcas de Microsoft Corporation. Thunderbird y su logotipo son marcas de la Mozilla Foundation. iPhone, iPad, Mac y
      Mail son marcas de Apple Inc. Las marcas citadas pertenecen a sus titulares. {servicio} no está asociado a ellos.
    </p>
  );
}
