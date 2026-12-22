import type { ReactNode } from 'react';
import type { DatosConexion } from '../lib/portal';
import { BotonCopiarTactil } from '../pages/portal/comun';

/*
  Datos para la configuración manual en el panel de quien administra el
  correo (de tú). Lo que ve el titular, de usted, está en
  pages/portal/dispositivos/.
*/

/** El usuario de los dispositivos no es la dirección (cambio de dominio sin actualizar). */
function usuarioDistinto(email: string, usuario: string | undefined): boolean {
  return usuario !== undefined && usuario !== '' && usuario.toLowerCase() !== email.toLowerCase();
}

/**
 * Ficha de datos para la configuración manual. Cada valor que hay que teclear
 * lleva su botón de copiar; los puertos y el cifrado van juntos porque en los
 * programas aparecen en el mismo apartado.
 */
export function DatosManuales({
  email,
  usuario,
  conexion,
  notaContrasena,
  compacto = false,
}: {
  email: string;
  /** Usuario de los dispositivos si no es la dirección (cambio de dominio sin actualizar). */
  usuario?: string;
  conexion: DatosConexion;
  notaContrasena?: ReactNode;
  /** En un contenedor estrecho (diálogo) el rótulo va siempre encima del valor. */
  compacto?: boolean;
}) {
  const fila = { compacto };
  // Sin nombre del servidor en Ajustes, una fila con solo el puerto parece un
  // dato completo: se dice que falta y quién lo configura.
  const sinServidor =
    'Sin configurar: falta el nombre del servidor de correo en Ajustes → Identidad del servidor.';
  return (
    <div className="overflow-hidden rounded-lg border border-regla bg-hoja-2">
      {usuarioDistinto(email, usuario) ? (
        // Stalwart solo autentica por el usuario: con la dirección nueva, la
        // configuración manual fallaría hasta actualizar los dispositivos.
        <FilaDato
          {...fila}
          rotulo="Usuario"
          valor={usuario}
          copiar={usuario}
          nota={`El usuario anterior al cambio de dirección: se usa hasta actualizar los dispositivos. La dirección es ${email}.`}
        />
      ) : (
        <FilaDato {...fila} rotulo="Usuario" valor={email} copiar={email} nota="La dirección de correo completa." />
      )}
      <FilaDato {...fila} rotulo="Contraseña" nota={notaContrasena ?? 'La contraseña del buzón.'} />
      <FilaDato
        {...fila}
        rotulo="Servidor de entrada (IMAP)"
        valor={conexion.imap.host || undefined}
        copiar={conexion.imap.host || undefined}
        nota={`${conexion.imap.host ? '' : `${sinServidor} `}Puerto ${conexion.imap.port} · Seguridad ${conexion.imap.security}`}
      />
      <FilaDato
        {...fila}
        rotulo="Servidor de salida (SMTP)"
        valor={conexion.smtp.host || undefined}
        copiar={conexion.smtp.host || undefined}
        nota={`${conexion.smtp.host ? '' : `${sinServidor} `}Puerto ${conexion.smtp.port} · Seguridad ${conexion.smtp.security} · Requiere autenticación con el mismo usuario y contraseña`}
      />
      <FilaDato
        {...fila}
        rotulo="Si el puerto de salida está bloqueado"
        nota={`Puerto ${conexion.smtpAlt.port} · Seguridad ${conexion.smtpAlt.security}`}
      />
      <FilaDato
        {...fila}
        rotulo="Autenticación"
        nota="Contraseña normal. No actives la autenticación de contraseña segura (SPA)."
      />
    </div>
  );
}

function FilaDato({
  rotulo,
  valor,
  copiar,
  nota,
  compacto,
}: {
  rotulo: string;
  valor?: string;
  copiar?: string;
  nota?: ReactNode;
  compacto: boolean;
}) {
  return (
    <div className="regla-fila flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2.5 last:border-b-0">
      <span className={`rotulo basis-full ${compacto ? '' : 'sm:w-44 sm:basis-auto sm:shrink-0'}`}>{rotulo}</span>
      <div className="min-w-0 flex-1">
        {valor && <p className="codigo break-all text-base text-tinta">{valor}</p>}
        {nota && <p className="text-sm text-tinta-2">{nota}</p>}
      </div>
      {copiar && <BotonCopiarTactil texto={copiar} />}
    </div>
  );
}
