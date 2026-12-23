import type { ReactNode } from 'react';
import type { DatosConexion } from '../../../lib/portal';
import { BotonCopiarTactil, Nota } from '../comun';
import { Icono } from './Marcas';

/*
  Datos para configurar a mano (Gmail, Samsung Email, Outlook, otros
  programas) y para el calendario y los contactos. Van plegados al final de
  la página: no son lo primero que se ve, pero cada valor lleva su botón de
  copiar. Es la versión del titular; el panel de quien administra
  usa `DatosManuales` (components/DatosManuales.tsx).
*/

/** El usuario de los dispositivos no es la dirección (cambio de dominio sin actualizar). */
function usuarioDistinto(email: string, usuario: string | undefined): usuario is string {
  return usuario !== undefined && usuario !== '' && usuario.toLowerCase() !== email.toLowerCase();
}

const SIN_SERVIDOR = 'Sin configurar todavía. Consulta a quien administra tu correo.';

export function ConfiguracionManual({
  email,
  usuario,
  conexion,
  contrasena,
}: {
  email: string;
  usuario?: string;
  conexion: DatosConexion;
  /** La contraseña del enlace, si la lleva. */
  contrasena?: ReactNode;
}) {
  const login = usuarioDistinto(email, usuario) ? usuario : email;
  const notaUsuario = usuarioDistinto(email, usuario)
    ? `El usuario anterior al cambio de dirección: se usa hasta actualizar los dispositivos. Tu dirección es ${email}.`
    : 'Tu dirección de correo completa.';
  const dav = conexion.imap.host ? `https://${conexion.imap.host}/` : undefined;
  return (
    <details className="hoja-panel group rounded-2xl border border-regla bg-hoja">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-5 text-md font-semibold text-tinta marker:hidden">
        <Icono nombre="ajustes" className="h-5 w-5 text-tinta-2" />
        <span className="grow">Configuración manual</span>
        <span aria-hidden className="text-tinta-3 transition-transform duration-150 group-open:rotate-180">
          ▾
        </span>
      </summary>
      <div className="flex flex-col gap-4 px-5 pb-5">
        <Nota>
          Para Gmail, Samsung Email, Outlook u otros programas: añade una cuenta de tipo <strong>IMAP</strong> («Otra» o
          «Personal (IMAP)») y copia estos datos.
        </Nota>
        <Ficha>
          <Fila rotulo="Usuario" valor={login} nota={notaUsuario} />
          <Fila rotulo="Contraseña" nota={contrasena ?? 'La contraseña de tu buzón.'} />
          <Fila
            rotulo="Servidor de entrada (IMAP)"
            valor={conexion.imap.host || undefined}
            nota={`${conexion.imap.host ? '' : `${SIN_SERVIDOR} `}Puerto ${conexion.imap.port} · ${conexion.imap.security}`}
          />
          <Fila
            rotulo="Servidor de salida (SMTP)"
            valor={conexion.smtp.host || undefined}
            nota={`${conexion.smtp.host ? '' : `${SIN_SERVIDOR} `}Puerto ${conexion.smtp.port} · ${conexion.smtp.security} · Con el mismo usuario y contraseña`}
          />
          <Fila
            rotulo="Si el puerto de salida está bloqueado"
            nota={`Puerto ${conexion.smtpAlt.port} · ${conexion.smtpAlt.security}`}
          />
          <Fila rotulo="Autenticación" nota="Contraseña normal. No actives la contraseña segura (SPA)." />
        </Ficha>

        <h3 className="mt-2 flex items-center gap-2 text-md font-semibold text-tinta">
          <Icono nombre="calendario" className="h-5 w-5 text-tinta-2" />
          Calendario y contactos
        </h3>
        <Nota>
          En el iPhone y el Mac, el perfil los añade automáticamente. En Android, la app DAVx⁵ los sincroniza con el teléfono (de pago en
          Google Play y gratuita en F-Droid): pulsa <strong>+</strong>, elige «Acceder con URL y nombre de usuario» y copia
          estos datos.
        </Nota>
        <Ficha>
          <Fila
            rotulo="Dirección del servidor"
            valor={dav}
            nota={dav ? 'La misma para el calendario y los contactos.' : SIN_SERVIDOR}
          />
          <Fila rotulo="Usuario" valor={login} nota={notaUsuario} />
          <Fila rotulo="Contraseña" nota="La misma del correo." />
        </Ficha>
      </div>
    </details>
  );
}

function Ficha({ children }: { children: ReactNode }) {
  return <div className="overflow-hidden rounded-xl border border-regla bg-hoja-2">{children}</div>;
}

function Fila({ rotulo, valor, nota }: { rotulo: string; valor?: string; nota?: ReactNode }) {
  return (
    <div className="regla-fila flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-3 last:border-b-0">
      <span className="rotulo basis-full sm:w-48 sm:basis-auto sm:shrink-0">{rotulo}</span>
      <div className="min-w-0 flex-1">
        {valor && <p className="codigo break-all text-base text-tinta">{valor}</p>}
        {nota && <div className="text-sm text-tinta-2">{nota}</div>}
      </div>
      {valor && <BotonCopiarTactil texto={valor} />}
    </div>
  );
}
