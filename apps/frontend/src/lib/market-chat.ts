import { APIError, buildApiUrl } from './api';

/**
 * Market chat (16/12/2026): cripto spot pelas velas da Binance, conversa pelo
 * modelo. O historico mora so neste aparelho (localStorage, sem banco); o
 * servidor recebe as ultimas 10 mensagens. Resposta em text/event-stream.
 */
export const MARKET_CHAT_STORAGE_KEY = 'tickrify-market-chat-v1';
export const MARKET_CHAT_SENT = 10;
const MARKET_CHAT_KEPT = 60;
export const MARKET_CHAT_MAX_CHARS = 500;

export type MarketLevel = { tipo: string; preco: number; dist_pct: number; dist_atr: number };
export type MarketTrend = { direcao: 'alta' | 'baixa' | 'lateral'; preco_vs_mm200_pct: number | null };
export type MarketEvaluation = {
  ativo: string;
  tempo_grafico: string;
  preco: number;
  atr: number | null;
  tendencia: MarketTrend;
  niveis: MarketLevel[];
  faixa_do_dia: { maxima: number; minima: number; posicao_pct: number | null } | null;
};

export type MarketTurn = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  card?: MarketEvaluation | null;
  failed?: boolean;
};

export type MarketChatEvent =
  | { type: 'delta'; text: string }
  | { type: 'reset' }
  | { type: 'tool'; name: string; input: Record<string, unknown>; result: unknown }
  | { type: 'done'; ms_first_token: number | null; ms_total: number; tools_used: string[]; symbol: string | null; timeframe: string | null }
  | { type: 'error'; code: string }
  /** So na pergunta gratis: respondidas ate agora (a que falhou nao conta). */
  | ({ type: 'free' } & Partial<MarketChatFree>);

/**
 * Gratis de quem nao assina: `used`/`limit` = as 3 de boas-vindas da conta;
 * depois delas, `dailyUsed`/`daily` = a pergunta do dia, que renova em `resetsAt`
 * (meia-noite UTC).
 */
export type MarketChatFree = { used: number; limit: number; dailyUsed: number; daily: number; resetsAt: string | null };

export function parseMarketChatFree(body: Partial<MarketChatFree>): MarketChatFree {
  return {
    used: Number(body.used) || 0,
    limit: Number(body.limit) || 0,
    dailyUsed: Number(body.dailyUsed) || 0,
    daily: Number(body.daily) || 0,
    resetsAt: typeof body.resetsAt === 'string' ? body.resetsAt : null,
  };
}

/** Boas-vindas e a do dia usadas: so amanha (UTC) ou assinando. */
export function marketChatFreeUsedUp(free: MarketChatFree | null): boolean {
  return free !== null && free.limit > 0 && free.used >= free.limit && free.dailyUsed >= free.daily;
}

/** Contador das perguntas gratis de quem nao assina (o servidor decide; a tela so mostra). */
export async function fetchMarketChatFree(token: string | null): Promise<MarketChatFree> {
  const response = await fetch(buildApiUrl('/api/market-chat/free'), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new APIError(`market_chat_free_${response.status}`, response.status);
  return parseMarketChatFree((await response.json()) as Partial<MarketChatFree>);
}

export function loadMarketChat(): MarketTurn[] {
  try {
    const raw = window.localStorage.getItem(MARKET_CHAT_STORAGE_KEY);
    const list = raw ? (JSON.parse(raw) as MarketTurn[]) : [];
    return Array.isArray(list) ? list.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') : [];
  } catch {
    return [];
  }
}

export function saveMarketChat(turns: MarketTurn[]): void {
  try {
    window.localStorage.setItem(MARKET_CHAT_STORAGE_KEY, JSON.stringify(turns.slice(-MARKET_CHAT_KEPT)));
  } catch {
    // Sem espaco ou modo privado: a conversa vale so nesta aba.
  }
}

/** Ultimas mensagens validas para o modelo: sem respostas que falharam, comecando por uma do usuario. */
export function historyForModel(turns: MarketTurn[]): Array<{ role: 'user' | 'assistant'; content: string }> {
  const clean = turns.filter((m) => !m.failed && m.content.trim()).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  const last = clean.slice(-MARKET_CHAT_SENT);
  while (last.length && last[0].role !== 'user') last.shift();
  return last;
}

export function isEvaluation(value: unknown): value is MarketEvaluation {
  const v = value as MarketEvaluation | null;
  return Boolean(v && typeof v.preco === 'number' && Array.isArray(v.niveis) && v.tendencia);
}

/** Erro antes do stream: o corpo do 400 de saldo traz o codigo dentro de `message` (JSON). */
function errorCode(body: { code?: string; message?: unknown }): string | undefined {
  if (body.code) return body.code;
  if (typeof body.message === 'string') {
    try {
      return (JSON.parse(body.message) as { code?: string }).code;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const WARM_EVERY_MS = 40_000;
let lastWarmAt = 0;

/**
 * Aba aberta: pede ao servidor para encher o cache de velas (6 ativos em 1h e 1d)
 * antes da 1a pergunta. Sem Tick. Nao espera, nao mostra erro: falhou, ignora.
 */
export function warmMarketChat(getToken: () => Promise<string | null>): void {
  const now = Date.now();
  if (now - lastWarmAt < WARM_EVERY_MS) return;
  lastWarmAt = now;
  void getToken()
    .then((token) =>
      fetch(buildApiUrl('/api/market-chat/warm'), {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        keepalive: true,
      }),
    )
    .catch(() => undefined);
}

/** So para testes: esquece o ultimo aquecimento. */
export function resetMarketChatWarm(): void {
  lastWarmAt = 0;
}

export async function streamMarketChat(input: {
  token: string | null;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  lang: string;
  signal?: AbortSignal;
  onEvent: (event: MarketChatEvent) => void;
}): Promise<void> {
  let response: Response;
  try {
    // O backend serve tudo com o prefixo global `api` (main.ts). Sem ele: 404.
    response = await fetch(buildApiUrl('/api/market-chat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(input.token ? { Authorization: `Bearer ${input.token}` } : {}) },
      body: JSON.stringify({ messages: input.messages, lang: input.lang }),
      signal: input.signal,
    });
  } catch (error) {
    throw new APIError('network', 0, 'network_error', error);
  }
  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => ({}))) as { code?: string; message?: unknown };
    throw new APIError(typeof body.message === 'string' ? body.message : `market_chat_${response.status}`, response.status, errorCode(body));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 2);
      if (line.startsWith('data:')) {
        try {
          input.onEvent(JSON.parse(line.slice(5).trim()) as MarketChatEvent);
        } catch {
          // linha quebrada: ignora
        }
      }
    }
    if (done) return;
  }
}
