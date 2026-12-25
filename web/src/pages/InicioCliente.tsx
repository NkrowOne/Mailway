import { ListChecks } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, type ClientDashboard, type Mailbox } from '../lib/api';
import { plural } from '../lib/format';
import { dominiosQueCuentan } from '../lib/cambioDominio';
import { lecturaDominio, type DominioCorreo } from '../lib/cloudflare';
import { pesoVeredicto } from '../lib/dominios';
import { limiteContratado } from '../lib/gestion';
import { useDireccionPanel, useUsuario } from '../components/gestion/consultas';
import { estiloBoton } from '../ui/Button';
import {
  AvisoError,
  Escala,
  Hoja,
  MarcaFondo,
  Membrete,
  Cargando,
  Tesela,
} from '../ui/kit';
import {
  buzonPropioSeguro,
  clave,
  dominiosDelCliente,
  estadosPuesta,
  leer,
  pasoPendiente,
  PASOS,
} from './puesta/comun';

/**
 * El parte del cliente. Arriba, por dónde va la puesta en marcha mientras
 * falte algo; debajo, la carga del plan medida frente a su límite.
 */
export default function InicioCliente() {
  const { data, isPending, isFetching, refetch } = useQuery({
    queryKey: ['client-dashboard'],
    queryFn: () => api.get<ClientDashboard>('/api/dashboard/client'),
  });
  const user = useUsuario();
  const dominios = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ domains: DominioCorreo[] }>('/api/domains'),
  });
  const buzones = useQuery({
    queryKey: ['mailboxes'],
    queryFn: () => api.get<{ mailboxes: Mailbox[] }>('/api/mailboxes'),
  });
  // La dirección que se da a los titulares: la pública del panel (o la de
  // marca blanca del cliente), no la que muestre ahora el navegador.
  const panel = useDireccionPanel({ user });

  if (isPending) return <Cargando label="Cargando tu resumen…" />;
  // Si una relectura falla pero ya hubo datos, se siguen mostrando.
  if (!data) {
    return (
      <>
        <Membrete title="Resumen" />
        <AvisoError onRetry={() => void refetch()} retrying={isFetching}>
          No se ha podido cargar el resumen de tu correo. Comprueba la conexión y vuelve a intentarlo.
        </AvisoError>
      </>
    );
  }

  const { client, onboarding, plan, usage, domains, messages } = data;
  // Lo necesario para usar el correo. El detalle de cada paso está en la guía:
  // aquí solo se dice por dónde va, con la misma cuenta que ella.
  const faltan = !onboarding.hasDomain || !onboarding.hasActiveDomain || !onboarding.hasMailbox;
  let paso: number | null = null;
  if (faltan && user && dominios.data && buzones.data) {
    const dominio = dominiosDelCliente(dominios.data.domains, client.id)[0] ?? null;
    const delDominio = dominio ? buzones.data.mailboxes.filter((b) => b.domainId === dominio.id) : [];
    const mioId = leer<string>(clave(client.id, 'mio'), 'local');
    const propio = buzonPropioSeguro({ buzones: delDominio, mioId, usuario: user });
    const estados = estadosPuesta({ dominio, buzones: delDominio, propio, modoAdmin: false });
    const actual = pasoPendiente(estados, false) ?? 'listo';
    paso = PASOS.findIndex((p) => p.id === actual) + 1;
  }
  const portal = `${panel}/mi-buzon`;
  // Mismo veredicto que en «Dominios»: un dominio pendiente no se ve ámbar
  // aquí y carmín allí, y sin lectura del DNS no se afirma que esté mal.
  const dominiosOrdenados = [...domains].sort(
    (a, b) => pesoVeredicto[lecturaDominio(a).veredicto] - pesoVeredicto[lecturaDominio(b).veredicto],
  );

  return (
    <>
      <Membrete
        title={data.client.name}
        meta={
          data.client.suspended ? (
            <MarcaFondo veredicto="fuera">
              Cuenta suspendida: ponte en contacto con tu proveedor
            </MarcaFondo>
          ) : (
            <span>
              Plan <span className="font-medium text-tinta">{plan.name}</span>
            </span>
          )
        }
        actions={
          data.webmailUrl ? (
            // El webmail, siempre a mano; mientras quede un paso pendiente, la
            // acción principal es la puesta en marcha (debajo).
            <a
              href={data.webmailUrl}
              target="_blank"
              rel="noreferrer"
              className={estiloBoton(faltan ? 'perfil' : 'principal')}
            >
              Abrir webmail <span aria-hidden>↗</span>
            </a>
          ) : undefined
        }
      />

      {faltan && !data.client.suspended && (
        <Hoja className="mb-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <Tesela icono={ListChecks} />
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-md font-semibold text-tinta">Puesta en marcha</p>
              {paso !== null && (
                <p className="text-base text-tinta-2">
                  Paso <span className="valor">{paso}</span> de <span className="valor">{PASOS.length}</span>
                </p>
              )}
            </div>
            <Link to="/puesta-en-marcha" className={estiloBoton('principal', 'w-full sm:w-auto')}>
              Continuar
            </Link>
          </div>
        </Hoja>
      )}

      <div className={`grid items-start gap-4 ${faltan ? '' : 'lg:grid-cols-[1.5fr_1fr]'}`}>
        {!faltan && (
          <Hoja title="Tus dispositivos" flush>
            <p className="px-4 py-3 text-base text-tinta-2">
              <Link to="/puesta-en-marcha?paso=equipo" className="font-medium text-tinta underline underline-offset-2">
                Enviar su configuración a cada persona
              </Link>
              . Cada persona también puede acceder a «Mi buzón» en{' '}
              <span className="valor text-sm text-tinta [overflow-wrap:anywhere]">{portal}</span> con su dirección y su
              contraseña.
            </p>
          </Hoja>
        )}

        <Hoja title="Uso de tu plan">
          <div className="flex flex-col gap-4">
            {/* El dominio anterior de un cambio abierto no cuenta en el plan. */}
            <Escala label="Dominios" usado={dominiosQueCuentan(usage.domains, domains)} maximo={plan.maxDomains} />
            <Escala
              label="Buzones"
              usado={usage.mailboxes}
              maximo={plan.maxMailboxes}
              llenoEsNormal={limiteContratado({ ...client, plan })}
            />
            <Escala label="Alias" usado={usage.aliases} maximo={plan.maxAliases} />
            {onboarding.hasApiKey && (
            <div className="border-t border-regla pt-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-base text-tinta-2">Envíos por API en los últimos 7 días</span>
                <span className="valor text-md font-medium text-tinta">{messages.last7d}</span>
              </div>
              {messages.failed7d > 0 ? (
                <p className="mt-1 text-sm text-fuera">
                  {plural(messages.failed7d, 'envío fallido', 'envíos fallidos')}. Consulta el
                  detalle en «
                  <Link to="/api-envio" className="underline underline-offset-2 hover:text-tinta">
                    API de envío
                  </Link>
                  ».
                </p>
              ) : !onboarding.hasSentMessage ? (
                <p className="mt-1 text-sm text-tinta-3">
                  La clave de API está creada, pero todavía no se ha enviado ningún mensaje.
                </p>
              ) : null}
            </div>
            )}
          </div>
        </Hoja>
      </div>

      {domains.length > 0 && (
        <Hoja title="Tus dominios" className="mt-4" flush>
          <ul>
            {dominiosOrdenados.map((domain) => {
              const estado = lecturaDominio(domain);
              return (
                <li key={domain.id} className="regla-fila last:border-b-0">
                  <Link
                    to={`/dominios/${domain.id}`}
                    className={`flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-2.5
                      transition-colors duration-100 hover:bg-hoja-3 ${
                        estado.veredicto === 'fuera'
                          ? 'fila-fuera'
                          : estado.veredicto === 'vigilar'
                            ? 'fila-vigilar'
                            : ''
                      }`}
                  >
                    <span className="valor min-w-0 text-base text-tinta [overflow-wrap:anywhere]">{domain.domain}</span>
                    <MarcaFondo veredicto={estado.veredicto}>{estado.etiqueta}</MarcaFondo>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Hoja>
      )}
    </>
  );
}
