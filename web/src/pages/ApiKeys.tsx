import { useState, type FormEvent } from 'react';
import { KeyRound, Send } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  ApiError,
  type ApiKeyInfo,
  type BloqueVariables,
  type Client,
  type Mailbox,
  type Message,
  type User,
} from '../lib/api';
import { Button, estiloBoton } from '../ui/Button';
import { Input, Select } from '../ui/Field';
import {
  AvisoError,
  Dialogo,
  Escala,
  Hoja,
  MarcaFondo,
  Cargando,
  Muestra,
  Vacio,
} from '../ui/kit';
import { Pestanas } from '../ui/Pestanas';
import { useToast } from '../ui/toast';
import { EnLinea } from '../ui/listas';
import { DialogoEliminarRevocadas, PieRevocadas } from '../components/Revocadas';
import { VariablesIntegracion } from '../components/VariablesIntegracion';
import { formatDate } from '../lib/format';
import { useDireccionPanel } from '../components/gestion/consultas';
import { CabeceraVista, rutaCliente } from '../components/gestion/comun';

/** Documentación completa de la API (solo se enlaza para el administrador). */
const DOCS_API = 'https://github.com/NkrowOne/Mailway/blob/main/docs/API.md';

/**
 * Mismo nombre que los bloques que acompañan a cada clave nueva y que la
 * variable que Skyway inyecta al conectar el correo a un servicio: el ejemplo
 * funciona sin renombrar nada.
 */
const VARIABLE = 'MAILWAY_API_KEY';

type Lenguaje = 'curl' | 'node' | 'php' | 'python';

const LENGUAJES: { id: Lenguaje; label: string }[] = [
  { id: 'curl', label: 'curl' },
  { id: 'node', label: 'Node.js' },
  { id: 'php', label: 'PHP' },
  { id: 'python', label: 'Python' },
];

/** Ejemplos listos para pegar, con la dirección real de este panel. */
function ejemplo(lenguaje: Lenguaje, base: string): string {
  const url = `${base}/v1/send`;
  switch (lenguaje) {
    case 'curl':
      return [
        `curl -X POST ${url} \\`,
        `  -H "Authorization: Bearer $${VARIABLE}" \\`,
        '  -H "Content-Type: application/json" \\',
        "  -d '{",
        '    "to": "cliente@ejemplo.com",',
        '    "subject": "Tu código de acceso",',
        '    "text": "Tu código es 482913. Caduca en 10 minutos.",',
        '    "html": "<p>Tu código es <strong>482913</strong>. Caduca en 10 minutos.</p>"',
        "  }'",
      ].join('\n');
    case 'node':
      return [
        '// Node.js 18 o superior (fetch incluido).',
        `const res = await fetch('${url}', {`,
        "  method: 'POST',",
        '  headers: {',
        `    Authorization: \`Bearer \${process.env.${VARIABLE}}\`,`,
        "    'Content-Type': 'application/json',",
        '  },',
        '  body: JSON.stringify({',
        "    to: 'cliente@ejemplo.com',",
        "    subject: 'Tu código de acceso',",
        "    text: 'Tu código es 482913. Caduca en 10 minutos.',",
        '  }),',
        '});',
        'const data = await res.json();',
        'if (!res.ok) throw new Error(data.error); // 4xx/5xx: { error, code }',
        "if (data.status !== 'sent') console.error(data.error);",
      ].join('\n');
    case 'php':
      return [
        '<?php',
        `$ch = curl_init('${url}');`,
        'curl_setopt_array($ch, [',
        '    CURLOPT_POST => true,',
        '    CURLOPT_RETURNTRANSFER => true,',
        '    CURLOPT_HTTPHEADER => [',
        `        'Authorization: Bearer ' . getenv('${VARIABLE}'),`,
        "        'Content-Type: application/json',",
        '    ],',
        '    CURLOPT_POSTFIELDS => json_encode([',
        "        'to' => 'cliente@ejemplo.com',",
        "        'subject' => 'Tu código de acceso',",
        "        'text' => 'Tu código es 482913. Caduca en 10 minutos.',",
        '    ]),',
        ']);',
        '$respuesta = json_decode(curl_exec($ch), true);',
        '$estado = curl_getinfo($ch, CURLINFO_HTTP_CODE); // 200, 400, 401, 403 o 429',
        'curl_close($ch);',
      ].join('\n');
    case 'python':
      return [
        'import os',
        'import requests',
        '',
        'res = requests.post(',
        `    "${url}",`,
        `    headers={"Authorization": f"Bearer {os.environ['${VARIABLE}']}"},`,
        '    json={',
        '        "to": "cliente@ejemplo.com",',
        '        "subject": "Tu código de acceso",',
        '        "text": "Tu código es 482913. Caduca en 10 minutos.",',
        '    },',
        '    timeout=15,',
        ')',
        'res.raise_for_status()',
        "print(res.json())  # {'id': ..., 'status': 'sent', 'messageId': ...}",
      ].join('\n');
  }
}

const CAMPOS: { campo: string; tipo: string; nota: string }[] = [
  { campo: 'to', tipo: 'texto o lista', nota: 'Obligatorio. Hasta 50 destinatarios.' },
  { campo: 'subject', tipo: 'texto', nota: 'Obligatorio. Máximo 300 caracteres.' },
  { campo: 'html · text', tipo: 'texto', nota: 'Al menos uno. Máximo 2 MB cada uno; incluye los dos para una mejor entrega.' },
  { campo: 'fromName', tipo: 'texto', nota: 'Nombre visible del remitente. La dirección es siempre la del buzón de la clave.' },
  { campo: 'replyTo', tipo: 'dirección', nota: 'Dirección de respuesta.' },
  { campo: 'cc · bcc', tipo: 'lista', nota: 'Hasta 20 direcciones cada uno.' },
  { campo: 'headers', tipo: 'objeto', nota: 'Cabeceras adicionales, por ejemplo X-Campaign.' },
  {
    campo: 'attachments',
    tipo: 'lista',
    nota: 'Hasta 5 adjuntos y 10 MB en total: { filename, contentType, content en base64 }. PDF, calendario (.ics), imágenes, texto y documentos de Office.',
  },
];

const RESPUESTAS: { codigo: string; nota: string }[] = [
  { codigo: '200', nota: '{ id, status: "sent", messageId }: entregado al servidor de correo. Con status "failed", el campo error indica el motivo.' },
  { codigo: '400', nota: 'Datos no válidos: el campo error indica cuál.' },
  { codigo: '401', nota: 'Clave ausente, no válida o revocada.' },
  { codigo: '403', nota: 'Cuenta del cliente o buzón remitente suspendidos.' },
  { codigo: '409', nota: 'La cabecera Idempotency-Key ya se usó con esta clave para otro mensaje, o sigue en curso.' },
  { codigo: '413', nota: 'Los adjuntos superan 10 MB o la petición, 20 MB.' },
  {
    codigo: '429',
    nota: 'Límite alcanzado: el del plan (por minuto o al día) o el diario de la clave. El campo error indica cuál. Reintenta con espera exponencial.',
  },
];

/**
 * Claves de API + historial de envíos + guía de integración (OTP y avisos).
 *
 * `clienteFijo`: la misma vista en la pestaña «API de envío» de la ficha de
 * un cliente: sus claves, sus buzones y sus envíos, y la clave nueva ya a su
 * nombre.
 */
export default function ApiKeys({ user, clienteFijo }: { user: User; clienteFijo?: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const isAdmin = user.role === 'admin';
  // El selector de cliente (y su nombre en cada clave) solo en la lista de todos.
  const elegible = isAdmin && !clienteFijo;
  const sufijo = clienteFijo ? `clientId=${encodeURIComponent(clienteFijo)}` : '';
  // Los ejemplos se copian a otras máquinas: la dirección pública del panel,
  // no la IP o la URL interna por la que se esté entrando ahora. En la ficha
  // de un cliente, la misma que vería él en su panel.
  const base = useDireccionPanel(clienteFijo ? { clientId: clienteFijo } : { user });

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [senderMailboxId, setSenderMailboxId] = useState('');
  const [clientId, setClientId] = useState('');
  const [limite, setLimite] = useState('');
  const [error, setError] = useState('');
  const [revealed, setRevealed] = useState<{ key: string; snippets: BloqueVariables[]; regenerada?: boolean } | null>(null);
  const [toRevoke, setToRevoke] = useState<ApiKeyInfo | null>(null);
  const [aRegenerar, setARegenerar] = useState<ApiKeyInfo | null>(null);
  const [aEliminar, setAEliminar] = useState<ApiKeyInfo[] | null>(null);
  const [verRevocadas, setVerRevocadas] = useState(false);
  const [lenguaje, setLenguaje] = useState<Lenguaje>('curl');

  const keys = useQuery({
    queryKey: clienteFijo ? ['apikeys', 'cliente', clienteFijo] : ['apikeys'],
    queryFn: () => api.get<{ keys: ApiKeyInfo[] }>(`/api/apikeys${sufijo ? `?${sufijo}` : ''}`),
  });
  const mailboxes = useQuery({
    queryKey: clienteFijo ? ['mailboxes', 'cliente', clienteFijo] : ['mailboxes'],
    queryFn: () => api.get<{ mailboxes: Mailbox[] }>(`/api/mailboxes${sufijo ? `?${sufijo}` : ''}`),
  });
  const clients = useQuery({
    queryKey: ['clients'],
    queryFn: () => api.get<{ clients: Client[] }>('/api/clients'),
    // En la ficha de un cliente se lee si se guarda el texto de sus envíos.
    enabled: isAdmin,
  });
  // El administrador ve los buzones de todos los clientes: en el diálogo solo
  // se ofrecen los del cliente elegido (el servidor rechaza los demás). Con
  // el cliente fijado ya son solo los suyos.
  const buzonesCliente = useQuery({
    queryKey: ['mailboxes', { clientId }],
    queryFn: () =>
      api.get<{ mailboxes: Mailbox[] }>(`/api/mailboxes?clientId=${encodeURIComponent(clientId)}`),
    enabled: elegible && open && clientId !== '',
  });
  const messages = useQuery({
    queryKey: clienteFijo ? ['messages', 'cliente', clienteFijo] : ['messages'],
    queryFn: () => api.get<{ messages: Message[] }>(`/api/messages?limit=50${sufijo ? `&${sufijo}` : ''}`),
    refetchInterval: 30_000,
  });

  const [abierto, setAbierto] = useState<Message | null>(null);
  const texto = useQuery({
    queryKey: ['message-text', abierto?.id],
    queryFn: () => api.get<{ text: string | null }>(`/api/messages/${abierto!.id}`),
    enabled: abierto !== null,
  });
  const ficha = clients.data?.clients.find((c) => c.id === clienteFijo);
  const guardar = useMutation({
    mutationFn: (activo: boolean) => api.put(`/api/clients/${clienteFijo}/guardar-envios`, { activo }),
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['clients'] }), queryClient.invalidateQueries({ queryKey: ['messages'] })]),
    onError: (e) => toast('error', e instanceof Error ? e.message : 'No se ha podido guardar.'),
  });

  const create = useMutation({
    mutationFn: (datos: { senderMailboxId: string; dailyLimit?: number }) =>
      api.post<{ key: string; info: ApiKeyInfo; snippets?: BloqueVariables[] }>('/api/apikeys', {
        name,
        senderMailboxId: datos.senderMailboxId,
        dailyLimit: datos.dailyLimit,
        clientId: isAdmin ? clientId || undefined : undefined,
      }),
    onSuccess: async (data) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['apikeys'] }),
        // La puesta en marcha del cliente, el parte y la ficha del cliente cuentan las claves.
        queryClient.invalidateQueries({ queryKey: ['client-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['client'] }),
      ]);
      setOpen(false);
      setName('');
      setLimite('');
      setError('');
      setRevealed({ key: data.key, snippets: data.snippets ?? [] });
    },
    onError: (err) =>
      setError(err instanceof ApiError ? err.message : 'No se ha podido crear la clave. Vuelve a intentarlo.'),
  });

  const revoke = useMutation({
    mutationFn: (key: ApiKeyInfo) => api.delete(`/api/apikeys/${key.id}`),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['apikeys'] }),
        queryClient.invalidateQueries({ queryKey: ['client-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['client'] }),
      ]);
      setToRevoke(null);
      toast('ok', 'Clave revocada. Los envíos con ella se rechazarán.');
    },
    onError: (err) => {
      setToRevoke(null);
      toast('error', err instanceof ApiError ? err.message : 'No se ha podido revocar la clave.');
    },
  });

  const refrescarClaves = () =>
    Promise.all(
      [['apikeys'], ['messages'], ['client-dashboard'], ['admin-dashboard'], ['client']].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );

  const regenerar = useMutation({
    mutationFn: (key: ApiKeyInfo) =>
      api.post<{ key: string; info: ApiKeyInfo; snippets?: BloqueVariables[] }>(`/api/apikeys/${key.id}/regenerar`),
    onSuccess: async (data) => {
      // Primero la clave: solo existe en esta respuesta.
      setARegenerar(null);
      setRevealed({ key: data.key, snippets: data.snippets ?? [], regenerada: true });
      await refrescarClaves();
    },
    onError: (err) => {
      setARegenerar(null);
      toast('error', err instanceof ApiError ? err.message : 'No se ha podido regenerar la clave.');
    },
  });

  const eliminar = useMutation({
    mutationFn: async (claves: ApiKeyInfo[]) => {
      for (const clave of claves) await api.delete(`/api/apikeys/${clave.id}/revocada`);
    },
    onSuccess: (_data, claves) =>
      toast('ok', claves.length === 1 ? 'Se ha eliminado la clave revocada.' : 'Se han eliminado las claves revocadas.'),
    onError: (err) => toast('error', err instanceof ApiError ? err.message : 'No se han podido eliminar las claves.'),
    // También tras un fallo: las anteriores a él ya no están.
    onSettled: async () => {
      setAEliminar(null);
      await refrescarClaves();
    },
  });

  const todas = keys.data?.keys ?? [];
  const revocadas = todas.filter((k) => k.revokedAt !== null);
  // Las revocadas, plegadas: ya no abren nada y enterraban las que están en uso.
  const keyList = [...todas.filter((k) => k.revokedAt === null), ...(verRevocadas ? revocadas : [])];
  const mailboxList = mailboxes.data?.mailboxes ?? [];
  const activos = mailboxList.filter((m) => m.status === 'active');
  const messageList = messages.data?.messages ?? [];
  const clientList = clients.data?.clients ?? [];
  const nombreCliente = new Map(clientList.map((c) => [c.id, c.name]));

  const candidatos = elegible ? (clientId ? buzonesCliente.data?.mailboxes ?? [] : []) : mailboxList;
  // Un buzón suspendido no puede enviar: no se ofrece como remitente.
  const senderOptions = candidatos.filter((m) => m.status === 'active');
  const remitente = senderOptions.some((m) => m.id === senderMailboxId)
    ? senderMailboxId
    : senderOptions[0]?.id ?? '';
  const limiteNumero = limite.trim() === '' ? undefined : Number(limite);
  const limiteInvalido =
    limiteNumero !== undefined && (!Number.isInteger(limiteNumero) || limiteNumero < 1);

  function abrir() {
    setError('');
    setName('');
    setLimite('');
    setSenderMailboxId('');
    if (isAdmin) setClientId(clienteFijo ?? (clientList.length === 1 ? clientList[0]!.id : ''));
    setOpen(true);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (isAdmin && !clientId) {
      setError('Selecciona el cliente propietario de la clave.');
      return;
    }
    if (!name.trim()) {
      setError('Indica un nombre para reconocer la clave.');
      return;
    }
    if (limiteInvalido || !remitente) return;
    setError('');
    create.mutate({ senderMailboxId: remitente, dailyLimit: limiteNumero });
  }

  return (
    <>
      <CabeceraVista
        title="API de envío"
        enPestana={Boolean(clienteFijo)}
        meta={
          clienteFijo
            ? 'Envíos automatizados desde las aplicaciones del cliente: códigos de acceso, avisos, facturas.'
            : 'Envíos automatizados desde tus aplicaciones: códigos de acceso, avisos, facturas.'
        }
        actions={
          <Button variant="principal" disabled={activos.length === 0} onClick={abrir}>
            Crear clave
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        {mailboxes.isError && (
          <AvisoError onRetry={() => void mailboxes.refetch()} retrying={mailboxes.isFetching}>
            No se han podido cargar los buzones remitentes. Sin ellos no se pueden crear claves.
          </AvisoError>
        )}

        {keys.isPending ? (
          <Hoja>
            <Cargando label="Cargando las claves de API…" />
          </Hoja>
        ) : keys.isError ? (
          <AvisoError onRetry={() => void keys.refetch()} retrying={keys.isFetching}>
            No se han podido cargar las claves de API.
          </AvisoError>
        ) : todas.length === 0 ? (
          <Hoja>
            <Vacio icono={KeyRound}
              title="Todavía no hay claves de API"
              action={
                activos.length === 0 ? (
                  <Link
                    to={clienteFijo ? rutaCliente(clienteFijo, 'buzones') : '/buzones'}
                    className={estiloBoton('perfil')}
                  >
                    Crear un buzón
                  </Link>
                ) : (
                  <Button variant="perfil" onClick={abrir}>
                    Crear una clave
                  </Button>
                )
              }
            >
              {activos.length === 0
                ? 'Crea antes un buzón activo: cada clave envía en nombre de un buzón remitente (por ejemplo, noreply@tu-dominio.com).'
                : 'Crea una clave para que tu aplicación envíe correo con una sola petición HTTP.'}
            </Vacio>
          </Hoja>
        ) : (
          <Hoja flush>
            <div className="regla-cabecera hidden items-baseline gap-x-4 bg-hoja-2 px-4 py-1.5 sm:flex">
              <span className="rotulo min-w-0 flex-1">Clave y remitente</span>
              <span className="rotulo shrink-0 basis-52">Envíos de hoy</span>
              <span className="rotulo shrink-0 basis-48 text-right">Acción</span>
            </div>

            {keyList.length === 0 && (
              <p className="px-4 py-3 text-base text-tinta-2">No hay claves activas.</p>
            )}
            <ul>
              {keyList.map((key) => (
                <li
                  key={key.id}
                  className="regla-fila flex flex-wrap items-start gap-x-4 gap-y-2.5 px-4 py-3
                    last:border-b-0"
                >
                  <div className="min-w-0 basis-full sm:basis-0 sm:grow">
                    <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-base font-medium text-tinta">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{key.name}</span>
                      {key.revokedAt && <MarcaFondo veredicto="sin-dato">Revocada</MarcaFondo>}
                    </p>
                    {/* Prefijo y remitente identifican la clave: nunca se recortan. */}
                    <p className="mt-0.5 text-sm text-tinta-3">
                      <EnLinea
                        datos={[
                          <span className="codigo text-tinta-2">mw_{key.prefix}_••••</span>,
                          <>
                            remite <span className="valor text-tinta-2">{key.senderEmail}</span>
                          </>,
                          elegible && nombreCliente.get(key.clientId),
                        ]}
                      />
                    </p>
                  </div>

                  <div className="min-w-0 basis-full sm:shrink-0 sm:basis-52">
                    {key.dailyLimit != null ? (
                      <Escala label="Envíos hoy" usado={key.usedToday} maximo={key.dailyLimit} limiteEsFuera />
                    ) : (
                      <p className="flex items-baseline justify-between gap-2">
                        <span className="text-base text-tinta">Envíos hoy</span>
                        <span className="valor text-base text-tinta">
                          {key.usedToday}
                          <span className="text-tinta-3"> / límite del plan (compartido)</span>
                        </span>
                      </p>
                    )}
                    <p className="mt-1 text-sm text-tinta-3">
                      {key.lastUsedAt ? `Último uso: ${formatDate(key.lastUsedAt)}` : 'Sin uso todavía'}
                    </p>
                  </div>

                  <div className="ml-auto flex shrink-0 flex-wrap justify-end gap-2 sm:ml-0 sm:basis-48">
                    <Button variant="plano" onClick={() => setARegenerar(key)}>
                      Regenerar
                    </Button>
                    {key.revokedAt ? (
                      <Button variant="peligro" onClick={() => setAEliminar([key])}>
                        Eliminar
                      </Button>
                    ) : (
                      <Button variant="peligro" onClick={() => setToRevoke(key)}>
                        Revocar
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {revocadas.length > 0 && (
              <PieRevocadas
                genero="f"
                total={revocadas.length}
                abierto={verRevocadas}
                onAlternar={() => setVerRevocadas((v) => !v)}
                onEliminarTodas={() => setAEliminar(revocadas)}
              />
            )}
          </Hoja>
        )}

        {/* Guía de integración */}
        <Hoja
          title="Envío por API"
          meta="Ejemplo para copiar"
          actions={
            isAdmin ? (
              <a
                href={DOCS_API}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-marca underline underline-offset-2 hover:text-tinta"
              >
                Documentación completa
              </a>
            ) : undefined
          }
        >
          <div className="flex flex-col gap-4">
            <p className="max-w-[75ch] text-base text-tinta-2">
              Una petición HTTP por mensaje a{' '}
              <code className="valor text-sm text-tinta [overflow-wrap:anywhere]">{base}/v1/send</code>, con la
              clave en la cabecera <code className="valor text-sm text-tinta">Authorization</code>. El remitente
              es siempre el buzón de la clave. Guárdala en una variable de entorno (
              <code className="valor text-sm text-tinta">{VARIABLE}</code> en los ejemplos), nunca
              en el código.
            </p>

            <div>
              <Pestanas
                opciones={LENGUAJES}
                activo={lenguaje}
                onCambio={setLenguaje}
                panelId="ejemplo-envio"
                etiqueta="Lenguaje del ejemplo"
              />
              <div
                id="ejemplo-envio"
                role="tabpanel"
                aria-labelledby={`ejemplo-envio-${lenguaje}`}
                className="pt-3"
              >
                <Muestra rotulo="Petición de ejemplo" copiar={ejemplo(lenguaje, base)}>
                  {/* Sin desplazamiento horizontal: a 360 px las líneas largas
                      se parten, y lo copiado es siempre el texto original. */}
                  <pre className="valor whitespace-pre-wrap text-sm leading-relaxed text-tinta [overflow-wrap:anywhere]">
                    {ejemplo(lenguaje, base)}
                  </pre>
                </Muestra>
              </div>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <p className="rotulo regla-cabecera pb-1.5">Campos del cuerpo (JSON)</p>
                <ul>
                  {CAMPOS.map((c) => (
                    <li key={c.campo} className="regla-fila flex flex-wrap gap-x-3 gap-y-0.5 py-2 last:border-b-0">
                      <code className="valor shrink-0 basis-24 text-sm text-tinta">{c.campo}</code>
                      <span className="shrink-0 basis-24 text-sm text-tinta-3">{c.tipo}</span>
                      <span className="min-w-0 flex-1 basis-48 text-sm text-tinta-2">{c.nota}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="rotulo regla-cabecera pb-1.5">Respuestas</p>
                <ul>
                  {RESPUESTAS.map((r) => (
                    <li key={r.codigo} className="regla-fila flex gap-x-3 py-2 last:border-b-0">
                      <code className="valor w-10 shrink-0 text-sm text-tinta">{r.codigo}</code>
                      <span className="min-w-0 flex-1 text-sm text-tinta-2 [overflow-wrap:anywhere]">
                        {r.nota}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-sm text-tinta-3">
                  Los errores devuelven <code className="valor">{'{ error, code }'}</code> con el
                  motivo en español. Los límites del plan suman todas las claves del cliente; el diario se
                  reinicia a medianoche UTC.
                </p>
                <p className="mt-2 text-sm text-tinta-3">
                  Para reintentar sin duplicar, envía la cabecera{' '}
                  <code className="valor">Idempotency-Key</code> con un valor por mensaje (un UUID): durante
                  24 horas, repetirlo devuelve la respuesta original sin volver a enviar.
                </p>
              </div>
            </div>
          </div>
        </Hoja>

        {/* Historial */}
        <Hoja
          title="Últimos envíos"
          meta={messages.isFetching && !messages.isPending ? 'Actualizando…' : 'Se actualiza cada 30 s'}
          actions={
            isAdmin && clienteFijo && ficha ? (
              <label className="flex items-center gap-2 text-sm text-tinta-2">
                <input type="checkbox" checked={ficha.guardarEnvios === true} disabled={guardar.isPending} onChange={(e) => guardar.mutate(e.target.checked)} />
                Guardar el texto (solo cuentas propias)
              </label>
            ) : undefined
          }
          flush
        >
          {messages.isPending ? (
            <Cargando label="Cargando los últimos envíos…" />
          ) : messages.isError ? (
            <div className="p-4">
              <AvisoError onRetry={() => void messages.refetch()} retrying={messages.isFetching}>
                No se ha podido cargar el historial de envíos.
              </AvisoError>
            </div>
          ) : messageList.length === 0 ? (
            <Vacio icono={Send} title="Todavía no hay envíos">
              Cuando tu aplicación llame a la API, cada mensaje aparecerá aquí con su estado.
            </Vacio>
          ) : (
            <>
              <div className="regla-cabecera hidden items-baseline gap-x-4 bg-hoja-2 px-4 py-1.5 sm:flex">
                <span className="rotulo min-w-0 flex-1">Para</span>
                <span className="rotulo min-w-0 flex-1">Asunto</span>
                <span className="rotulo shrink-0 basis-28">Fecha</span>
                <span className="rotulo shrink-0 basis-24 text-right">Estado</span>
              </div>
              <ul>
                {messageList.map((message) => {
                  const fallido = message.status !== 'sent';
                  return (
                    <li
                      key={message.id}
                      className={`regla-fila flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-2.5
                        last:border-b-0 ${fallido ? 'fila-fuera' : ''}`}
                    >
                      {/* El destinatario identifica la fila: línea propia en móvil. */}
                      <span className="valor min-w-0 basis-full text-sm text-tinta [overflow-wrap:anywhere] sm:basis-0 sm:grow">
                        {message.to.join(', ')}
                      </span>
                      <span className="min-w-0 basis-full text-sm text-tinta-2 [overflow-wrap:anywhere] sm:basis-0 sm:grow">
                        {message.hasText && isAdmin ? (
                          <button type="button" className="text-left text-marca underline underline-offset-2 hover:text-tinta" onClick={() => setAbierto(message)}>
                            {message.subject || 'Ver el texto'}
                          </button>
                        ) : (
                          message.subject
                        )}
                        {/* Los formularios de la web tienen su propio cupo diario, aparte del de la API. */}
                        {(message.source === 'form' || message.formId) && (
                          <span className="text-tinta-3"> · formulario web</span>
                        )}
                      </span>
                      <span className="shrink-0 whitespace-nowrap text-sm text-tinta-3 sm:basis-28">
                        {formatDate(message.createdAt)}
                      </span>
                      <span className="ml-auto shrink-0 sm:ml-0 sm:basis-24 sm:text-right">
                        {fallido ? (
                          <MarcaFondo veredicto="fuera">Fallido</MarcaFondo>
                        ) : (
                          <MarcaFondo veredicto="normal">Enviado</MarcaFondo>
                        )}
                      </span>
                      {/* El motivo del fallo, visible también en móvil (antes
                          solo estaba en un title, que no existe al tacto). */}
                      {fallido && message.error && (
                        <p className="basis-full text-sm text-fuera [overflow-wrap:anywhere]">
                          {message.error}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </Hoja>
      </div>

      {/* El texto de un envío */}
      <Dialogo open={abierto !== null} onClose={() => setAbierto(null)} title={abierto?.subject || 'Texto del envío'} ancho="amplio">
        {abierto && (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-tinta-3 [overflow-wrap:anywhere]">
              Para {abierto.to.join(', ')} · {formatDate(abierto.createdAt)}
            </p>
            {texto.isPending ? (
              <Cargando label="Cargando el texto…" />
            ) : texto.isError ? (
              <AvisoError onRetry={() => void texto.refetch()} retrying={texto.isFetching}>
                No se ha podido cargar el texto.
              </AvisoError>
            ) : (
              <pre className="whitespace-pre-wrap font-sans text-base text-tinta [overflow-wrap:anywhere]">
                {texto.data.text ?? 'La copia del texto ya se ha borrado: se guarda 30 días.'}
              </pre>
            )}
          </div>
        )}
      </Dialogo>

      {/* Crear clave */}
      <Dialogo open={open} onClose={() => setOpen(false)} title="Crear clave de API">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {elegible && (
            <Select
              label="Cliente propietario"
              value={clientId}
              onChange={(e) => {
                setError('');
                setClientId(e.target.value);
                setSenderMailboxId('');
              }}
            >
              <option value="">Selecciona un cliente…</option>
              {clientList.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                </option>
              ))}
            </Select>
          )}
          <Input
            label="Nombre de la clave"
            maxLength={60}
            value={name}
            onChange={(e) => {
              setError('');
              setName(e.target.value);
            }}
            placeholder="OTP producción"
            help="Para reconocerla después: una clave por aplicación y entorno."
          />
          <Select
            label="Buzón remitente"
            value={remitente}
            disabled={senderOptions.length === 0}
            onChange={(e) => {
              setError('');
              setSenderMailboxId(e.target.value);
            }}
            help={
              elegible && !clientId
                ? 'Selecciona primero el cliente: solo se ofrecen sus buzones.'
                : elegible && buzonesCliente.isPending
                  ? 'Cargando los buzones del cliente…'
                  : senderOptions.length === 0
                    ? 'No hay buzones activos. Crea uno en «Buzones».'
                    : 'Los mensajes se enviarán desde esta dirección. Se recomienda una como noreply@tu-dominio.com.'
            }
          >
            {senderOptions.length === 0 && <option value="">Sin buzones disponibles</option>}
            {senderOptions.map((mailbox) => (
              <option key={mailbox.id} value={mailbox.id}>
                {mailbox.email}
              </option>
            ))}
          </Select>
          <Input
            label="Límite diario (opcional)"
            type="number"
            inputMode="numeric"
            step={1}
            value={limite}
            onChange={(e) => {
              setError('');
              setLimite(e.target.value);
            }}
            placeholder="Límite del plan"
            error={limiteInvalido ? 'Indica un número entero mayor que cero.' : undefined}
            help="Se aplica solo a esta clave y no puede superar el límite del plan, que suma todas las claves del cliente."
          />
          {elegible && buzonesCliente.isError && (
            <AvisoError
              onRetry={() => void buzonesCliente.refetch()}
              retrying={buzonesCliente.isFetching}
            >
              No se han podido cargar los buzones del cliente.
            </AvisoError>
          )}
          {error && <AvisoError>{error}</AvisoError>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="plano" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button
              type="submit"
              variant="principal"
              busy={create.isPending}
              disabled={!remitente || limiteInvalido}
            >
              Crear clave
            </Button>
          </div>
        </form>
      </Dialogo>

      {/* La clave, una sola vez: no se cierra sin confirmar que se ha guardado. */}
      <Dialogo
        open={revealed !== null}
        onClose={() => setRevealed(null)}
        title={revealed?.regenerada ? 'Clave de API regenerada' : 'Clave de API creada'}
        ancho={revealed && revealed.snippets.length > 0 ? 'amplio' : 'normal'}
        confirmarCierre={{ pregunta: '¿Has guardado la clave?', detalle: 'No se podrá volver a ver.' }}
        pie={
          <Button variant="principal" onClick={() => setRevealed(null)}>
            Cerrar
          </Button>
        }
      >
        {revealed && (
          <div className="flex flex-col gap-4">
            <p className="text-base text-tinta-2">
              Guárdala ahora en tu gestor de secretos o como variable de entorno:{' '}
              <strong className="text-tinta">no se volverá a mostrar</strong>.
            </p>
            <Muestra rotulo="Clave de API" copiar={revealed.key}>
              <code className="valor block break-all text-sm text-tinta">{revealed.key}</code>
            </Muestra>
            {revealed.snippets.length > 0 && (
              <section aria-labelledby="variables-clave" className="flex flex-col gap-3">
                <h3 id="variables-clave" className="rotulo">
                  Variables para tu aplicación
                </h3>
                <p className="text-base text-tinta-2">
                  Bloques listos para copiar: el <code className="valor text-sm">.env</code> ya incluye la clave y
                  el código de Node, Laravel y Django lo lee del entorno. Tampoco se volverán a mostrar.
                </p>
                <VariablesIntegracion bloques={revealed.snippets} />
              </section>
            )}
          </div>
        )}
      </Dialogo>

      {/* Regenerar */}
      <Dialogo open={aRegenerar !== null} onClose={() => setARegenerar(null)} title="Regenerar clave">
        {aRegenerar && (
          <div className="flex flex-col gap-4">
            <p className="text-base text-tinta-2">
              Se creará un secreto nuevo para la clave <strong className="text-tinta">{aRegenerar.name}</strong>, con
              el mismo buzón y el mismo límite.{' '}
              {aRegenerar.revokedAt
                ? 'La clave volverá a estar activa.'
                : 'El actual dejará de funcionar de inmediato: las aplicaciones que lo utilicen no podrán enviar hasta que se configure el nuevo.'}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="plano" onClick={() => setARegenerar(null)}>
                Cancelar
              </Button>
              <Button variant="principal" busy={regenerar.isPending} onClick={() => regenerar.mutate(aRegenerar)}>
                Regenerar clave
              </Button>
            </div>
          </div>
        )}
      </Dialogo>

      <DialogoEliminarRevocadas
        elementos={aEliminar}
        titulo={(n) => (n === 1 ? 'Eliminar clave revocada' : 'Eliminar claves revocadas')}
        texto={(n) =>
          `${n === 1 ? 'La clave ya no funciona y desaparecerá de la lista.' : `Las ${n} claves ya no funcionan y desaparecerán de la lista.`} El historial de envíos se conserva.`
        }
        ocupado={eliminar.isPending}
        onCancelar={() => setAEliminar(null)}
        onEliminar={(claves) => eliminar.mutate(claves)}
      />

      {/* Revocar */}
      <Dialogo open={toRevoke !== null} onClose={() => setToRevoke(null)} title="Revocar clave">
        {toRevoke && (
          <div className="flex flex-col gap-4">
            <p className="text-base text-tinta-2">
              La clave <strong className="text-tinta">{toRevoke.name}</strong> dejará de funcionar
              de inmediato. Las aplicaciones que la utilicen recibirán un error 401.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="plano" onClick={() => setToRevoke(null)}>
                Cancelar
              </Button>
              <Button
                variant="peligro"
                busy={revoke.isPending}
                onClick={() => revoke.mutate(toRevoke)}
              >
                Revocar clave
              </Button>
            </div>
          </div>
        )}
      </Dialogo>
    </>
  );
}
