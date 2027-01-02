import { getJsonSetting } from '../modules/settings';
import { decryptSecret } from './crypto';

export type Severity = 'critical' | 'warning' | 'info';

export interface NotifyChannels {
  /** Webhook genérico (n8n, Zapier, tu propio endpoint): recibe JSON. */
  webhookUrl: string;
  /** URL de webhook de un canal de Discord. */
  discordUrl: string;
  /** Token del bot de Telegram (de @BotFather). */
  telegramToken: string;
  /** ID del chat de Telegram al que enviar. */
  telegramChat: string;
  /** Repositorio «propietario/nombre» donde se abren los encargos a Programación. */
  githubRepo: string;
  /** Clave de GitHub de grano fino, cifrada con `encryptSecret`. */
  githubToken: string;
}

const EMPTY: NotifyChannels = {
  webhookUrl: '',
  discordUrl: '',
  telegramToken: '',
  telegramChat: '',
  githubRepo: '',
  githubToken: '',
};

export function getChannels(): NotifyChannels {
  return { ...EMPTY, ...(getJsonSetting<Partial<NotifyChannels>>('notify') || {}) };
}

export function channelsConfigured(): string[] {
  const c = getChannels();
  const list: string[] = [];
  if (c.webhookUrl) list.push('webhook');
  if (c.discordUrl) list.push('discord');
  if (c.telegramToken && c.telegramChat) list.push('telegram');
  if (c.githubRepo && c.githubToken) list.push('github');
  return list;
}

const EMOJI: Record<Severity, string> = {
  critical: '🔴',
  warning: '🟡',
  info: '🔵',
};

export interface OutgoingNotification {
  severity: Severity;
  title: string;
  message: string;
  /** Qué hacer para arreglarlo; se añade al final del aviso. */
  remedy?: string;
  /** Nombre del cliente afectado, si la alerta es de uno concreto. */
  client?: string | null;
  /**
   * Aviso de prueba del panel. El canal de GitHub no abre una incidencia por
   * él: solo comprueba que la clave puede leer las incidencias del repo.
   */
  prueba?: boolean;
}

/** Repositorio «propietario/nombre». */
export const REPO_GITHUB_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/** Etiquetas de las incidencias: Programación las busca por `incidencia`. */
const ETIQUETAS_GITHUB = ['mailway', 'incidencia'];

async function github(token: string, metodo: string, ruta: string, cuerpo?: unknown): Promise<unknown> {
  const res = await fetch(`https://api.github.com${ruta}`, {
    method: metodo,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'mailway',
      ...(cuerpo ? { 'content-type': 'application/json' } : {}),
    },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  const texto = await res.text().catch(() => '');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return texto ? JSON.parse(texto) : null;
}

/** Título de la incidencia: el mismo aviso del mismo cliente da el mismo título. */
export function tituloIncidencia(n: OutgoingNotification): string {
  return `[Mailway] ${n.title}${n.client ? ` (${n.client})` : ''}`.slice(0, 250);
}

/** El plan ante incidentes vive en el mismo repositorio que recibe los encargos. */
export function cuerpoIncidencia(n: OutgoingNotification, repo: string): string {
  return [
    `**Gravedad:** ${n.severity === 'critical' ? 'crítica' : 'aviso'}`,
    n.client ? `**Cliente:** ${n.client}` : null,
    '',
    `**Problema:** ${n.message}`,
    '',
    `**Arreglo propuesto:** ${n.remedy || 'el aviso no trae uno; sigue el plan ante incidentes.'}`,
    '',
    `Plan ante incidentes: https://github.com/${repo}/blob/HEAD/docs/INCIDENTES.md. Incidencia creada automáticamente por Mailway con el aviso; ciérrala al resolver el problema.`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

/**
 * Encargo a Programación: una incidencia de GitHub por aviso. Los avisos ya
 * llegan sin repetir mientras siguen abiertos, pero uno que se resuelve y
 * vuelve abriría otra: si ya hay una abierta con el mismo título, se comenta
 * en ella. Los de información (recuperaciones) no abren nada.
 */
async function enviarAGithub(token: string, repo: string, n: OutgoingNotification): Promise<void> {
  if (n.severity === 'info' && !n.prueba) return;
  // Un aviso nombra al cliente y su dominio. Se mira en cada envío: un repositorio privado puede hacerse público.
  const { private: privado } = (await github(token, 'GET', `/repos/${repo}`)) as { private?: unknown };
  if (privado !== true) throw new Error('el repositorio no es privado y los avisos pueden nombrar a clientes');
  if (n.prueba) {
    await github(token, 'GET', `/repos/${repo}/issues?per_page=1`);
    return;
  }
  const titulo = tituloIncidencia(n);
  const abiertas = (await github(
    token,
    'GET',
    `/repos/${repo}/issues?state=open&labels=${ETIQUETAS_GITHUB[0]}&per_page=100`,
  )) as { number: number; title: string; pull_request?: unknown }[];
  const previa = abiertas.find((i) => i.title === titulo && !i.pull_request);
  if (previa) {
    await github(token, 'POST', `/repos/${repo}/issues/${previa.number}/comments`, {
      body: `Se ha vuelto a producir: ${n.message}`,
    });
    return;
  }
  await github(token, 'POST', `/repos/${repo}/issues`, {
    title: titulo,
    body: cuerpoIncidencia(n, repo),
    labels: ETIQUETAS_GITHUB,
  });
}

async function post(url: string, body: unknown): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

function plainText(n: OutgoingNotification): string {
  const context = n.client ? ` — ${n.client}` : '';
  return [
    `${EMOJI[n.severity]} [Mailway] ${n.title}${context}`,
    n.message,
    n.remedy ? `\nQué hacer: ${n.remedy}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Envía el aviso a todos los canales configurados. Nunca lanza: devuelve la
 * lista de canales que fallaron para poder mostrarla en el panel.
 */
export async function dispatch(n: OutgoingNotification): Promise<string[]> {
  const channels = getChannels();
  const failures: string[] = [];
  const text = plainText(n);

  if (channels.webhookUrl) {
    try {
      await post(channels.webhookUrl, {
        source: 'mailway',
        severity: n.severity,
        title: n.title,
        message: n.message,
        remedy: n.remedy ?? null,
        client: n.client ?? null,
        ts: Date.now(),
      });
    } catch {
      failures.push('webhook');
    }
  }

  if (channels.discordUrl) {
    try {
      // Discord corta a 2000 caracteres; dejamos margen.
      await post(channels.discordUrl, { content: text.slice(0, 1900) });
    } catch {
      failures.push('discord');
    }
  }

  if (channels.telegramToken && channels.telegramChat) {
    try {
      await post(`https://api.telegram.org/bot${channels.telegramToken}/sendMessage`, {
        chat_id: channels.telegramChat,
        text: text.slice(0, 4000),
        disable_web_page_preview: true,
      });
    } catch {
      failures.push('telegram');
    }
  }

  if (channels.githubRepo && channels.githubToken) {
    try {
      await enviarAGithub(decryptSecret(channels.githubToken), channels.githubRepo, n);
    } catch {
      failures.push('github');
    }
  }

  return failures;
}
