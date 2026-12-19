import { useEffect, useReducer } from 'react';
import { useAuth } from '@clerk/clerk-react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { APIError, buildApiUrl, type SignalState, type WatchSummary } from './api';

/**
 * Setups acompanhados (12/10/2026). Seguir e diferente de favoritar (estrela da
 * analise) e de entrar (veredito OPEN): e "quero reavaliar este setup depois".
 * Atualizar e o fluxo normal de nova analise com o `setupId` junto.
 */
export type SetupStatus = 'tracking' | 'untracked' | 'archived';
export type SetupVerdict = 'BUY' | 'SELL' | 'WAIT';

export interface SetupSummary {
  id: string;
  status: SetupStatus;
  symbol: string | null;
  timeframe: string | null;
  rootAnalysisId: string;
  createdAt: string;
  lastAnalysisAt: string;
}

export interface FollowedSetup extends SetupSummary {
  /** Data da analise que comecou o setup (`createdAt` e quando passou a seguir). */
  firstAnalysisAt: string;
  versions: number;
  latest: {
    analysisId: string;
    createdAt: string;
    recommendation: SetupVerdict;
    signalState?: SignalState;
    entryCondition: string | null;
    watch?: WatchSummary | null;
  } | null;
}

export interface SetupVersion {
  analysisId: string;
  version: number;
  createdAt: string;
  recommendation: SetupVerdict;
  signalState?: SignalState;
  entry: number | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  entryCondition: string | null;
  watch?: WatchSummary | null;
}

/**
 * Alertas de nivel (27/10/2026): o servidor vigia o nivel em candles reais
 * (1m em cripto, 5m em forex e ouro) e marca o alerta quando o preco chega la (e-mail atras da chave
 * EMAIL_SETUP_ALERTS). Criar um alerta segue o setup no mesmo clique.
 */
export type AlertLabel = 'entry' | 'stop' | 'tp1' | 'invalidation' | 'custom';

export interface SetupAlert {
  id: string;
  setupId: string;
  analysisId: string;
  symbol: string;
  timeframe: string | null;
  level: number;
  label: AlertLabel;
  side: 'above' | 'below';
  status: 'active' | 'triggered' | 'cancelled';
  createdAt: string;
  triggeredAt: string | null;
  triggerPrice: number | null;
  seenAt: string | null;
  lastPrice: number | null;
  checkedAt: string | null;
  /** Intervalo em vigor no servidor; null = ainda nao checado ou mercado fechado. */
  checkIntervalMs?: number | null;
  marketClosed?: boolean;
  /** Preco chegou perto do nivel (a ate 0,5 ATR; so com o alerta ativo). */
  near?: boolean;
  /** Watch que arma sozinho: o que o servidor conferiu no disparo; ausente = so "chegou no nivel". */
  armCheck?: ArmCheck | null;
}

export interface ArmCheck {
  status: 'armed' | 'invalidated';
  direction: 'long' | 'short';
  entry: number;
  stop: number;
  target: number | null;
  checkedAt: string;
}

export interface WatchingItem {
  analysisId: string;
  symbol: string | null;
  timeframe: string | null;
  createdAt: string;
  watch: WatchSummary;
  lastPrice: number | null;
  checkedAt: string | null;
  checkIntervalMs: number | null;
  marketClosed: boolean;
  alert: { id: string; setupId: string; status: SetupAlert['status']; triggeredAt: string | null; seenAt: string | null; near?: boolean; armCheck?: ArmCheck | null } | null;
  journey: WatchJourney;
}

/** Watching, Price reached, Re-checked e o fim. "entered" so com o resultado que o trader marcou. */
export interface WatchJourney {
  priceReached: boolean;
  recheck: { analysisId: string; createdAt: string; signalState: string | null } | null;
  entered: { analysisId: string } | null;
  end: 'entered' | 'skipped' | 'invalidated' | 'expired' | null;
}

/**
 * Vigiando sem coisa velha (10/12/2026). Regra unica para a aba, o card "Price
 * reached (N)" do inicio, o contador da lateral, da ilha do celular e do titulo:
 * - Reached vence sozinho 24h depois do disparo ou no fim da validade do nivel,
 *   o que vier primeiro, e vai para Closed;
 * - Closed mostra so os encerrados nos ultimos 3 dias (nada sai do banco).
 */
export const REACHED_TTL_HOURS = 24;
export const CLOSED_VISIBLE_DAYS = 3;
const HOUR_MS = 3_600_000;

type ReachedAlertLike = Pick<SetupAlert, 'status' | 'triggeredAt' | 'seenAt'>;

/** Quando o disparo sai de Reached: 24h depois dele ou o fim da validade, o que vier primeiro. */
export function reachedUntil(alert: Pick<SetupAlert, 'triggeredAt'>, expiresAt: string | null | undefined): number {
  const ttl = alert.triggeredAt ? Date.parse(alert.triggeredAt) + REACHED_TTL_HOURS * HOUR_MS : 0;
  const valid = expiresAt ? Date.parse(expiresAt) : Infinity;
  return Math.min(ttl, valid);
}

/** Disparado, nao aberto nem dispensado, e ainda dentro do prazo. */
export function isReachedFresh(alert: ReachedAlertLike | null | undefined, expiresAt: string | null | undefined, now = Date.now()): boolean {
  return Boolean(alert && alert.status === 'triggered' && !alert.seenAt && reachedUntil(alert, expiresAt) > now);
}

/** O preco chegou ao nivel e a pessoa ainda nao revisou (dentro do prazo): o que pede acao na aba. */
export const watchNeedsReview = (item: Pick<WatchingItem, 'alert' | 'watch'>, now = Date.now()) => isReachedFresh(item.alert, item.watch.expiresAt, now);

/** Reached que venceu sem ninguem abrir: vai para Closed mesmo com a validade do WATCH correndo. */
export const watchReachedLapsed = (item: Pick<WatchingItem, 'alert' | 'watch'>, now = Date.now()) =>
  Boolean(item.alert && item.alert.status === 'triggered' && !item.alert.seenAt && !watchNeedsReview(item, now));

/**
 * Quando o WATCH saiu de Waiting/Reached. O servidor nao grava a hora do desfecho:
 * disparo = quando foi aberto ou quando venceu em Reached; sem disparo = fim da validade.
 */
export function watchClosedAt(item: Pick<WatchingItem, 'alert' | 'watch' | 'createdAt'>): number {
  const alert = item.alert;
  if (alert?.status === 'triggered' && alert.triggeredAt) {
    const until = reachedUntil(alert, item.watch.expiresAt);
    return alert.seenAt ? Math.min(Date.parse(alert.seenAt), until) : until;
  }
  return item.watch.expiresAt ? Date.parse(item.watch.expiresAt) : Date.parse(item.createdAt);
}

/** As tres abas do Vigiando, sempre pela mesma regra. */
export function splitWatching(items: WatchingItem[], now = Date.now()) {
  const reached = items.filter((item) => watchNeedsReview(item, now));
  const waiting = (item: WatchingItem) => isWatchOpen(item.watch, now) && !watchReachedLapsed(item, now);
  const open = items.filter((item) => !watchNeedsReview(item, now) && waiting(item));
  const closed = items.filter(
    (item) => !watchNeedsReview(item, now) && !waiting(item) && now - watchClosedAt(item) < CLOSED_VISIBLE_DAYS * 24 * HOUR_MS,
  );
  return { reached, open, closed };
}

/**
 * Alertas que contam como "Price reached": o mesmo prazo da aba Reached. A validade
 * vem do WATCH da mesma analise (lista do Vigiando); alerta sem WATCH usa so as 24h.
 */
export function freshReachedAlerts(alerts: SetupAlert[] | undefined, watching: WatchingItem[] | undefined, now = Date.now()): SetupAlert[] {
  const expires = new Map((watching ?? []).map((item) => [item.analysisId, item.watch.expiresAt]));
  return (alerts ?? []).filter((alert) => isReachedFresh(alert, expires.get(alert.analysisId), now));
}

/** Proximo instante em que um Reached vence (para o contador cair sem recarregar). */
export function nextReachedChange(alerts: SetupAlert[] | undefined, watching: WatchingItem[] | undefined, now = Date.now()): number {
  const expires = new Map((watching ?? []).map((item) => [item.analysisId, item.watch.expiresAt]));
  return freshReachedAlerts(alerts, watching, now).reduce((next, alert) => Math.min(next, reachedUntil(alert, expires.get(alert.analysisId))), Infinity);
}

/** Contador do Vigiando (lateral, ilha do celular, titulo da aba e card do inicio). */
export function useReachedAlerts(alerts: SetupAlert[] | undefined, enabled: boolean): SetupAlert[] {
  const watching = useWatching(enabled).data?.items;
  const now = useExpiryClock(nextReachedChange(alerts, watching));
  return freshReachedAlerts(alerts, watching, now);
}

export interface SetupAlertList {
  /** Conta travada (gratis esgotado): alertas pausados, nenhum devolvido. */
  paused: boolean;
  pausedSymbol: string | null;
  items: SetupAlert[];
  emailEnabled: boolean;
}

export interface SetupAlertOptions {
  available: boolean;
  symbol: string | null;
  symbolClass: 'crypto' | 'forex' | 'metal' | 'index' | null;
  referencePrice: number | null;
  suggestions: Array<{ label: Exclude<AlertLabel, 'custom'>; level: number }>;
  setupId: string | null;
  alerts: SetupAlert[];
  /** WATCH com alerta valendo no nivel do plano. */
  watchAlert?: SetupAlert | null;
  /** WATCH recem-concluido: o servidor ainda vai gravar o alerta automatico. */
  autoAlertPending?: boolean;
  limits: { perSetup: number; maxSetups: number; setupsUsed: number };
  emailEnabled: boolean;
}

/** Mesmo formato que o backend aceita (uuid do setup). */
export const SETUP_ID_PATTERN = /^[a-z0-9-]{10,40}$/i;

async function send<T>(path: string, init: RequestInit, token: string | null): Promise<T> {
  let response: Response;
  try {
    response = await fetch(buildApiUrl(path), {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new APIError('network', 0, 'network_error', error);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { code?: string; message?: unknown };
    throw new APIError(typeof body.message === 'string' ? body.message : `setups_${response.status}`, response.status, body.code);
  }
  return (await response.json()) as T;
}

function useToken() {
  const { getToken } = useAuth();
  return () => getToken();
}

export function useFollowedSetups(enabled: boolean) {
  const token = useToken();
  return useQuery({
    queryKey: ['setups', 'list'],
    queryFn: async () => send<{ items: FollowedSetup[]; nextCursor: string | null }>('/api/setups?limit=20', { method: 'GET' }, await token()),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useSetupForAnalysis(analysisId: string | null) {
  const token = useToken();
  return useQuery({
    queryKey: ['setups', 'by-analysis', analysisId],
    queryFn: async () =>
      send<{ setup: SetupSummary | null }>(`/api/setups/by-analysis/${encodeURIComponent(String(analysisId))}`, { method: 'GET' }, await token()),
    enabled: Boolean(analysisId),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useSetupVersions(setupId: string | null, pageSize = 20) {
  const token = useToken();
  return useInfiniteQuery({
    queryKey: ['setups', 'detail', setupId, pageSize],
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(pageSize) });
      if (pageParam) params.set('cursor', String(pageParam));
      return send<{ setup: SetupSummary; versions: SetupVersion[]; nextCursor: string | null }>(
        `/api/setups/${encodeURIComponent(String(setupId))}?${params}`,
        { method: 'GET' },
        await token(),
      );
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(setupId),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

/**
 * Print da versao anterior do mesmo setup (09/12/2026): para alternar anterior/atual no
 * resultado de uma atualizacao. So le o que ja existe (setup, versoes e a analise anterior).
 */
export function usePreviousSetupPrint(analysisId: string | null) {
  const token = useToken();
  const setupId = useSetupForAnalysis(analysisId).data?.setup?.id ?? null;
  const versions = useSetupVersions(setupId, 50).data?.pages.flatMap((page) => page.versions) ?? [];
  const current = versions.find((v) => v.analysisId === analysisId);
  const previous = current ? versions.filter((v) => v.version < current.version).sort((a, b) => b.version - a.version)[0] ?? null : null;
  const previousId = previous?.analysisId ?? null;
  const image = useQuery({
    queryKey: ['setups', 'previous-print', previousId],
    queryFn: async () => {
      const data = await send<{ imageUrl?: string | null; original_image_url?: string | null; annotated_image_url?: string | null }>(
        `/api/ai/analysis/${encodeURIComponent(String(previousId))}`,
        { method: 'GET' },
        await token(),
      );
      return data.annotated_image_url || data.original_image_url || data.imageUrl || null;
    },
    enabled: Boolean(previousId),
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return previous && image.data ? { url: image.data, createdAt: previous.createdAt, version: previous.version } : null;
}

export function useSetupActions() {
  const token = useToken();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['setups'] });
  const follow = useMutation({
    mutationFn: async (analysisId: string) =>
      send<{ setup: SetupSummary }>('/api/setups', { method: 'POST', body: JSON.stringify({ analysisId }) }, await token()),
    onSuccess: refresh,
  });
  const setStatus = useMutation({
    mutationFn: async (input: { setupId: string; status: 'untracked' | 'archived' }) =>
      send<{ setup: SetupSummary }>(
        `/api/setups/${encodeURIComponent(input.setupId)}`,
        { method: 'PATCH', body: JSON.stringify({ status: input.status }) },
        await token(),
      ),
    onSuccess: refresh,
  });
  // "Comparar com aquela" (19/12/2026): a analise nova vira versao do setup da recente.
  const compare = useMutation({
    mutationFn: async (input: { analysisId: string; previousAnalysisId: string; analysisType: 'quick' | 'deep' }) =>
      send<{ setup: SetupSummary }>('/api/setups/compare', { method: 'POST', body: JSON.stringify(input) }, await token()),
    onSuccess: refresh,
  });
  return { follow, setStatus, compare };
}

export function useSetupAlerts(enabled: boolean, setupId: string | null = null, options: { background?: boolean } = {}) {
  const token = useToken();
  return useQuery({
    queryKey: ['setups', 'alerts', setupId],
    queryFn: async () =>
      send<SetupAlertList>(
        `/api/setups/alerts${setupId ? `?setupId=${encodeURIComponent(setupId)}` : ''}`,
        { method: 'GET' },
        await token(),
      ),
    enabled,
    staleTime: 60_000,
    // O monitor roda a cada minuto: so vale reler rapido com nivel sendo vigiado.
    refetchInterval: (query) => (query.state.data?.items?.some((a) => a.status === 'active') ? 60_000 : 5 * 60_000),
    // So o painel pede: o "(N)" do titulo existe para chamar quem esta em outra aba.
    refetchIntervalInBackground: options.background ?? false,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

/**
 * "(1) Dashboard | Tickrify": alerta disparado e ainda nao aberto. `routeKey`
 * muda sempre que o `useSeo` regrava o titulo (area ou endereco), senao o
 * numero some ao passar de uma analise para outra.
 */
export function useAlertTabTitle(unseen: number, routeKey: string) {
  useEffect(() => {
    if (unseen <= 0) return;
    document.title = `(${unseen}) ${document.title.replace(/^\(\d+\) /, '')}`;
    return () => {
      document.title = document.title.replace(/^\(\d+\) /, '');
    };
  }, [unseen, routeKey]);
}

/**
 * "Esquecer" no Vigiando (01/12/2026): a linha some em todos os aparelhos, o
 * alerta dela para e o disparado conta como visto. Sai da tela na hora.
 */
export function useDismissWatching() {
  const token = useToken();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (analysisIds: string[]) =>
      send<{ dismissed: number }>('/api/setups/watching/dismiss', { method: 'POST', body: JSON.stringify({ analysisIds }) }, await token()),
    onMutate: async (analysisIds) => {
      await queryClient.cancelQueries({ queryKey: ['setups', 'watching'] });
      const previous = queryClient.getQueryData<{ items: WatchingItem[] }>(['setups', 'watching']);
      if (previous) {
        const gone = new Set(analysisIds);
        queryClient.setQueryData(['setups', 'watching'], { ...previous, items: previous.items.filter((item) => !gone.has(item.analysisId)) });
      }
      return { previous };
    },
    onError: (_error, _ids, context) => {
      if (context?.previous) queryClient.setQueryData(['setups', 'watching'], context.previous);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['setups'] }),
  });
}

/** WATCH valendo e encerrados recentes: aba Watching do painel (a tela filtra por `splitWatching`). */
export function useWatching(enabled: boolean) {
  const token = useToken();
  return useQuery({
    queryKey: ['setups', 'watching'],
    queryFn: async () => send<{ items: WatchingItem[] }>('/api/setups/watching', { method: 'GET' }, await token()),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function useAlertOptions(analysisId: string | null) {
  const token = useToken();
  return useQuery({
    queryKey: ['setups', 'alert-options', analysisId],
    queryFn: async () =>
      send<SetupAlertOptions>(`/api/setups/alerts/options/${encodeURIComponent(String(analysisId))}`, { method: 'GET' }, await token()),
    enabled: Boolean(analysisId),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    refetchInterval: (query) => (query.state.data?.autoAlertPending ? 2_000 : false),
  });
}

export function useAlertActions() {
  const token = useToken();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['setups'] });
  const create = useMutation({
    mutationFn: async (input: { analysisId: string; label: AlertLabel; level: number }) =>
      send<{ alert: SetupAlert; setupId: string }>('/api/setups/alerts', { method: 'POST', body: JSON.stringify(input) }, await token()),
    onSuccess: refresh,
  });
  const cancel = useMutation({
    mutationFn: async (alertId: string) =>
      send<{ alert: SetupAlert }>(`/api/setups/alerts/${encodeURIComponent(alertId)}/cancel`, { method: 'POST' }, await token()),
    onSuccess: refresh,
  });
  const seen = useMutation({
    mutationFn: async (alertId: string) =>
      send<{ alert: SetupAlert }>(`/api/setups/alerts/${encodeURIComponent(alertId)}/seen`, { method: 'POST' }, await token()),
    onSuccess: refresh,
  });
  return { create, cancel, seen };
}

export interface DayLevel { price: number; atr: number; pct: number }
export interface WatchAsset {
  symbol: string;
  timeframe: string;
  levels: { price: number; atr: number; trend: 'uptrend' | 'downtrend' | 'range' | null; above: DayLevel | null; below: DayLevel | null; candleAt: number } | null;
  status: 'ok' | 'stale' | 'unavailable';
  /** Indice: preco e niveis da fonte que acompanha o indice, so como referencia. */
  reference?: boolean;
  /** Alertas nos niveis do dia: valendo, e disparados que a pessoa ainda nao viu. */
  alerts?: WatchAssetAlert[];
}
export interface WatchAssetAlert {
  id: string;
  symbol: string;
  level: number;
  side: 'above' | 'below';
  status: 'active' | 'triggered' | 'cancelled';
  triggeredAt: string | null;
}
export interface WatchAssets {
  assets: WatchAsset[];
  timeframe: string;
  maxAssets: number;
  suggested: string[];
  timeframes: string[];
  alertsAvailable?: boolean;
}

/** Lista de ativos e niveis do dia (so codigo, velas reais). Relida a cada 5 min. */
export function useWatchAssets(enabled: boolean) {
  const token = useToken();
  return useQuery({
    queryKey: ['watch-assets'],
    queryFn: async () => send<WatchAssets>('/api/watch-assets', { method: 'GET' }, await token()),
    enabled,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function useSaveWatchAssets() {
  const token = useToken();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { symbols: string[]; timeframe: string }) =>
      send<WatchAssets>('/api/watch-assets', { method: 'PUT', body: JSON.stringify(input) }, await token()),
    onSuccess: (data) => queryClient.setQueryData(['watch-assets'], data),
  });
}

/** Liga ou desliga o alerta nos niveis do dia de um ativo da lista (sem analise). */
export function useWatchAssetAlert() {
  const token = useToken();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { symbol: string; on: boolean }) =>
      send<WatchAssets>(`/api/watch-assets/${encodeURIComponent(input.symbol)}/alert`, { method: 'PUT', body: JSON.stringify({ on: input.on }) }, await token()),
    onSuccess: (data) => queryClient.setQueryData(['watch-assets'], data),
  });
}

/** Nivel no formato da tela (sem perder as casas do forex). */
export function formatAlertLevel(level: number, locale: string): string {
  return level.toLocaleString(locale, { maximumFractionDigits: level >= 1000 ? 2 : level >= 1 ? 5 : 8 });
}

/** "13:42 UTC": a hora do monitor e do e-mail e sempre em UTC. */
export function formatUtcTime(iso: string): string {
  return `${new Date(iso).toISOString().slice(11, 16)} UTC`;
}

/** "Nov 10, 14:00 UTC": validade do WATCH, sempre em UTC. */
export function formatUtcMoment(iso: string, locale: string): string {
  return `${new Date(iso).toLocaleDateString(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })}, ${formatUtcTime(iso)}`;
}

/** Distancia do ultimo preco checado ate o nivel, em %, com sinal. null sem preco. */
export function alertDistancePct(alert: Pick<SetupAlert, 'level' | 'lastPrice'>): number | null {
  if (!alert.lastPrice || alert.lastPrice <= 0) return null;
  return ((alert.level - alert.lastPrice) / alert.lastPrice) * 100;
}

/** "Oct 10" no idioma da tela (com o ano quando nao e o ano corrente). */
export function formatSetupDay(iso: string, locale: string): string {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** Data e hora da versao: o rotulo honesto e sempre "Analysis from <isto>". */
export function formatSetupMoment(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

/** "Checked every 5 minutes": o intervalo real do servidor. null = nao ha o que afirmar. */
export function checkFrequencyText(
  a: { everyMinute: string; everyMinutes: string; marketClosed: string },
  check: { checkIntervalMs?: number | null; marketClosed?: boolean } | undefined,
): string | null {
  if (check?.marketClosed) return a.marketClosed;
  if (!check?.checkIntervalMs) return null;
  const minutes = Math.round(check.checkIntervalMs / 60_000);
  return minutes <= 1 ? a.everyMinute : a.everyMinutes.replace('{n}', String(minutes));
}

/** "2 days ago", "today" etc., no idioma da tela. */
export function formatSetupRelative(iso: string, locale: string, now = Date.now()): string {
  const days = Math.round((new Date(iso).getTime() - now) / (24 * 60 * 60 * 1000));
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (Math.abs(days) >= 1) return rtf.format(days, 'day');
  const hours = Math.round((new Date(iso).getTime() - now) / (60 * 60 * 1000));
  return Math.abs(hours) >= 1 ? rtf.format(hours, 'hour') : rtf.format(0, 'day');
}

/**
 * Le o preco que a pessoa digitou: "4180.5", "4,180.5", "4.180,5", "1,0952".
 * Com os dois separadores, o ultimo e o decimal; so virgula, ela e decimal se
 * nao separar milhar (3 digitos depois). null = nao e um preco.
 */
export function parseAlertLevel(raw: string): number | null {
  let text = raw.replace(/[\s'_]/g, '');
  if (!text) return null;
  const comma = text.lastIndexOf(',');
  const dot = text.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    text = comma > dot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
  } else if (comma >= 0) {
    text = /^\d{1,3}(,\d{3})+$/.test(text) ? text.replace(/,/g, '') : text.replace(',', '.');
  }
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) && value > 0 ? value : null;
}

const MINUTE = 60_000;

/** "2 d 4 h", "3 h 20 min", "12 min" no idioma da tela. */
export function formatTimeLeft(ms: number, locale: string): string {
  const unit = (value: number, u: 'day' | 'hour' | 'minute') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: u, unitDisplay: 'narrow' }).format(value);
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return hours > 0 ? `${unit(days, 'day')} ${unit(hours, 'hour')}` : unit(days, 'day');
  if (hours > 0) return mins > 0 ? `${unit(hours, 'hour')} ${unit(mins, 'minute')}` : unit(hours, 'hour');
  return unit(mins, 'minute');
}

/** WATCH ainda valendo: sem desfecho e antes do fim da validade. */
export function isWatchOpen(watch: WatchSummary | null | undefined, now = Date.now()): boolean {
  return Boolean(watch && watch.outcome === 'pending' && watch.expiresAt && Date.parse(watch.expiresAt) > now);
}

export type WatchTone = 'watching' | 'target' | 'stopped' | 'neutral' | 'checking';

/** O que o mercado fez com o WATCH. Fora de P&L, acerto do usuario e /accuracy. */
export function watchTone(watch: WatchSummary, now = Date.now()): WatchTone {
  if (watch.outcome === 'pending') return watch.expiresAt === null || Date.parse(watch.expiresAt) > now ? 'watching' : 'checking';
  if (watch.outcome === 'reached' && watch.afterReach === 'target') return 'target';
  if (watch.outcome === 'reached' && watch.afterReach === 'invalidation') return 'stopped';
  return 'neutral';
}

const GRAY_CHIP = 'border-[var(--border-subtle)] bg-[var(--bg-overlay)] text-[var(--text-secondary)]';
export const WATCH_TONE_CLASSES: Record<WatchTone, string> = {
  watching: 'border-[var(--signal-hold-border)] bg-[var(--signal-hold-bg)] text-[var(--signal-hold)]',
  target: 'border-[var(--signal-buy-border)] bg-[var(--signal-buy-bg)] text-[var(--signal-buy)]',
  stopped: 'border-[var(--signal-sell-border)] bg-[var(--signal-sell-bg)] text-[var(--signal-sell)]',
  neutral: GRAY_CHIP,
  checking: GRAY_CHIP,
};

/**
 * Etiqueta do WATCH (17/12/2026): o plano condicional aparece com a direcao
 * ("Compra no recuo"), nunca so "Aguardar". Sem niveis gravados, so "Aguardar".
 * Regra unica para resultado, historico, Watching e card.
 */
export type WatchPlanLabel = 'buy_pullback' | 'sell_pullback' | 'buy_breakout' | 'sell_breakout' | 'wait';

export function watchPlanLabel(direction: 'long' | 'short' | null | undefined, breakout: boolean, hasLevels: boolean): WatchPlanLabel {
  if (!hasLevels || (direction !== 'long' && direction !== 'short')) return 'wait';
  return `${direction === 'long' ? 'buy' : 'sell'}_${breakout ? 'breakout' : 'pullback'}`;
}

export function watchSummaryLabel(watch: WatchSummary): WatchPlanLabel {
  // plan null = o motor nao gravou niveis; ausente = resposta antiga, que nao diz.
  return watchPlanLabel(watch.direction, watch.breakout === true, watch.plan !== null);
}

/** Aberto: esperando o preco ou plano ativo (alerta do nivel disparou). Fechado: o que o rastreador gravou. */
export type WatchPlanStatus = 'waiting' | 'active' | 'checking' | 'target' | 'stop' | 'missed' | 'missedTouched' | 'invalidated' | 'expired' | 'timeout' | 'unavailable';

export function watchPlanStatus(watch: WatchSummary, now = Date.now(), active = false): WatchPlanStatus {
  const tone = watchTone(watch, now);
  if (tone === 'watching') return active ? 'active' : 'waiting';
  if (tone === 'checking') return 'checking';
  switch (watch.trackOutcome) {
    case 'WIN': return 'target';
    case 'LOSS': return 'stop';
    case 'TIMEOUT': return 'timeout';
    case 'MISSED': return watch.outcome === 'reached' ? 'missedTouched' : 'missed';
    case 'INVALIDATED': return 'invalidated';
    case 'EXPIRED': return 'expired';
  }
  // Resposta sem trackOutcome (backend anterior): o que o resumo antigo distingue.
  if (watch.trackOutcome === undefined) {
    if (tone === 'target') return 'target';
    if (tone === 'stopped') return 'stop';
    if (watch.outcome === 'reached' && watch.afterReach === 'neither') return 'timeout';
    if (watch.outcome === 'invalidated') return 'invalidated';
    if (watch.outcome === 'expired') return 'expired';
  }
  return 'unavailable';
}

/** Uma linha so: "Venda no recuo · Ativou e bateu o alvo"; sem niveis, so "Aguardar". */
export function watchLineText(
  watch: WatchSummary,
  texts: { planLabel: Record<WatchPlanLabel, string>; planStatus: Record<WatchPlanStatus, string> },
  now = Date.now(),
): string {
  const label = watchSummaryLabel(watch);
  return label === 'wait' ? texts.planLabel.wait : `${texts.planLabel[label]} · ${texts.planStatus[watchPlanStatus(watch, now)]}`;
}

/** Cor do status: alvo no verde, stop no vermelho, aberto no amarelo, o resto cinza. */
export function watchStatusTone(status: WatchPlanStatus): WatchTone {
  if (status === 'target') return 'target';
  if (status === 'stop') return 'stopped';
  if (status === 'waiting' || status === 'active') return 'watching';
  return status === 'checking' ? 'checking' : 'neutral';
}

/** Cor da etiqueta com direcao: a do lado, mais clara. */
export const WATCH_LABEL_COLOR: Record<WatchPlanLabel, string> = {
  buy_pullback: 'var(--signal-buy-soft)',
  buy_breakout: 'var(--signal-buy-soft)',
  sell_pullback: 'var(--signal-sell-soft)',
  sell_breakout: 'var(--signal-sell-soft)',
  wait: 'var(--text-secondary)',
};



/** Acorda na proxima validade. Janelas semanais podem exceder o limite de setTimeout. */
export function useExpiryClock(expires: number, fixedNow?: number): number {
  const now = fixedNow ?? Date.now();
  const future = expires > now;
  const [tick, wake] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (fixedNow !== undefined || !future || !Number.isFinite(expires)) return;
    const delay = expires - Date.now();
    const timer = setTimeout(wake, Math.min(delay, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [expires, fixedNow, future, tick]);
  return now;
}

export function findActiveLevel(items: SetupAlert[], setupId: string | null | undefined, analysisId: string, level: number): SetupAlert | undefined {
  // A lista pode anteceder o primeiro clique, que acabou de vincular a analise ao setup.
  const id = setupId ?? items.find((item) => item.analysisId === analysisId)?.setupId;
  return id ? items.find((item) => item.setupId === id && item.status === 'active' && item.level === level) : undefined;
}

export const hasActiveLevel = (items: SetupAlert[], setupId: string | null | undefined, analysisId: string, level: number): boolean =>
  Boolean(findActiveLevel(items, setupId, analysisId, level));

/** Mesmo texto do e-mail e do Telegram, nos idiomas da tela. */
export function armCheckLabel(
  texts: { armedBuy: string; armedSell: string; invalidatedLong: string; invalidatedShort: string },
  check: ArmCheck,
  locale: string,
): string {
  const f = (n: number) => formatAlertLevel(n, locale);
  const template =
    check.status === 'armed' ? (check.direction === 'long' ? texts.armedBuy : texts.armedSell) : check.direction === 'long' ? texts.invalidatedLong : texts.invalidatedShort;
  return template
    .replace('{entry}', f(check.entry))
    .replace('{stop}', f(check.stop))
    .replace('{target}', check.target === null ? '' : f(check.target));
}
