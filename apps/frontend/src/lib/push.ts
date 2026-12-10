/**
 * App instalado (PWA) e notificacao no celular (Web Push, 30/11/2026), lado do
 * navegador. O service worker (`public/sw.js`) mostra a notificacao e recebe o
 * print compartilhado; o envio e o texto saem do servidor
 * (apps/backend/src/modules/push/web-push.ts).
 */
import { useCallback, useState } from 'react';
import { useAuth } from '@clerk/clerk-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { buildApiUrl } from '@/lib/api';
import { track } from '@/lib/analytics';

export type PushSupport = 'supported' | 'install_ios' | 'unsupported';

type NavLike = { userAgent: string; platform?: string; maxTouchPoints?: number; standalone?: boolean };

/** iPhone e iPad (o iPad novo se diz "MacIntel", mas tem tela de toque). */
export function isIos(nav: NavLike): boolean {
  if (/iPhone|iPad|iPod/.test(nav.userAgent)) return true;
  return nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1;
}

/**
 * No iPhone o Safari so entrega notificacao para o site instalado na Tela de
 * Inicio. Fora dela, o PushManager nem existe: o cartao ensina a instalar.
 */
export function pushSupport(env: { nav: NavLike; standalone: boolean; hasPushApis: boolean }): PushSupport {
  if (env.hasPushApis) return 'supported';
  if (isIos(env.nav) && !env.standalone) return 'install_ios';
  return 'unsupported';
}

export function detectPushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported';
  const nav = navigator as Navigator & { standalone?: boolean };
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches === true || nav.standalone === true;
  const hasPushApis = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return pushSupport({ nav, standalone, hasPushApis });
}

/** Chave publica VAPID (base64url) no formato que o `subscribe` pede. */
export function vapidKeyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export async function pushRegistration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return navigator.serviceWorker.ready;
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration('/');
  return registration ? registration.pushManager.getSubscription() : null;
}

/** Pede a permissao (precisa vir de um clique) e inscreve este aparelho. */
export async function createPushSubscription(publicKey: string): Promise<PushSubscription | 'denied'> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  const registration = await pushRegistration();
  const existing = await registration.pushManager.getSubscription();
  if (existing) return existing;
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(publicKey) });
}

/** Corpo que o servidor aceita (PushSubscribeDto): so endereco e chaves. */
export function subscriptionBody(subscription: PushSubscription): { endpoint: string; keys: { p256dh: string; auth: string } } {
  const json = subscription.toJSON();
  return { endpoint: subscription.endpoint, keys: { p256dh: String(json.keys?.p256dh ?? ''), auth: String(json.keys?.auth ?? '') } };
}

/** Registra o service worker no carregamento (so producao): o compartilhar e o aviso dependem dele. */
export function registerAppWorker(): void {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const register = () => void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

export type PushStatus = { available: boolean; publicKey: string | null; devices: number };
type TokenGetter = () => Promise<string | null>;

async function pushApi<T>(getToken: TokenGetter, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const token = await getToken();
  if (!token) throw new Error('no token');
  const res = await fetch(buildApiUrl(path), {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

const STATUS_KEY = ['push', 'status'] as const;
const LOCAL_KEY = ['push', 'local'] as const;

/**
 * Estado da notificacao neste aparelho, compartilhado entre o cartao das
 * Configuracoes e o convite do resultado (mesma cache do TanStack Query).
 * `known`: ja se sabe se este aparelho esta inscrito (evita o convite piscar).
 */
export function usePush() {
  const { getToken, isSignedIn } = useAuth();
  const queryClient = useQueryClient();
  const [support] = useState<PushSupport>(() => detectPushSupport());
  const [permission, setPermission] = useState<NotificationPermission>(() => (support === 'supported' ? Notification.permission : 'default'));
  const token = useCallback(() => getToken(), [getToken]);

  const status = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => pushApi<PushStatus>(token, 'GET', '/api/push/status'),
    enabled: isSignedIn === true,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const local = useQuery({
    queryKey: LOCAL_KEY,
    queryFn: async () => (await currentPushSubscription()) !== null,
    enabled: support === 'supported',
    staleTime: Infinity,
    retry: false,
  });

  const enable = useMutation({
    mutationFn: async (surface: 'settings' | 'watch'): Promise<'on' | 'denied'> => {
      track('push_enable_clicked', { surface });
      const publicKey = status.data?.publicKey;
      if (!publicKey) throw new Error('unavailable');
      const result = await createPushSubscription(publicKey);
      setPermission(Notification.permission);
      if (result === 'denied') {
        track('push_permission_denied', { surface });
        return 'denied';
      }
      queryClient.setQueryData(STATUS_KEY, await pushApi<PushStatus>(token, 'POST', '/api/push/subscribe', subscriptionBody(result)));
      queryClient.setQueryData(LOCAL_KEY, true);
      return 'on';
    },
  });
  const disable = useMutation({
    mutationFn: async () => {
      track('push_disable_clicked', {});
      const current = await currentPushSubscription();
      if (current) {
        await pushApi<PushStatus>(token, 'DELETE', '/api/push/subscribe', { endpoint: current.endpoint })
          .then((next) => queryClient.setQueryData(STATUS_KEY, next))
          .catch(() => undefined);
        await current.unsubscribe();
      }
      queryClient.setQueryData(LOCAL_KEY, false);
    },
  });
  const test = useMutation({
    mutationFn: async () => {
      track('push_test_clicked', {});
      return pushApi<{ sent: number; total: number }>(token, 'POST', '/api/push/test');
    },
  });

  /** Reenvia a inscricao deste aparelho (pode ter sido apagada no servidor ou trocado de conta). */
  const sync = useCallback(async () => {
    if (support !== 'supported') return;
    const current = await currentPushSubscription().catch(() => null);
    queryClient.setQueryData(LOCAL_KEY, current !== null);
    if (current) {
      await pushApi<PushStatus>(token, 'POST', '/api/push/subscribe', subscriptionBody(current))
        .then((next) => queryClient.setQueryData(STATUS_KEY, next))
        .catch(() => undefined);
    }
  }, [queryClient, support, token]);

  return {
    support,
    available: status.data?.available === true,
    /** Aparelhos inscritos na conta (qualquer um), para a linha "Alerts on" do Vigiando. */
    devices: status.data?.devices ?? 0,
    known: support !== 'supported' || local.isSuccess,
    subscribed: local.data === true,
    denied: permission === 'denied',
    enable,
    disable,
    test,
    sync,
  };
}

/**
 * Aviso de analise pronta: com a analise em andamento, sair da aba pede o
 * aviso no servidor e voltar cancela. `keepalive` porque o celular congela a
 * pagina logo depois de esconder. Sem aparelho inscrito, nao faz nada.
 */
export function notifyWhenReady(analysisId: string, getToken: TokenGetter): () => void {
  if (detectPushSupport() !== 'supported' || Notification.permission !== 'granted') return () => undefined;
  let subscribed = false;
  let token: string | null = null;
  let requested = false;
  let stopped = false;
  void (async () => {
    try {
      subscribed = (await currentPushSubscription()) !== null;
      token = await getToken();
    } catch {
      subscribed = false;
    }
  })();
  const send = (method: 'POST' | 'DELETE', path: string, body?: string) => {
    if (!token) return;
    void fetch(buildApiUrl(path), {
      method,
      keepalive: true,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body,
    }).catch(() => undefined);
  };
  const cancel = () => {
    if (!requested) return;
    requested = false;
    send('DELETE', `/api/push/analysis-ready/${encodeURIComponent(analysisId)}`);
  };
  const onVisibility = () => {
    if (stopped || !subscribed) return;
    if (document.visibilityState === 'hidden' && !requested) {
      requested = true;
      send('POST', '/api/push/analysis-ready', JSON.stringify({ analysisId }));
      track('analysis_ready_push_requested', {});
    } else if (document.visibilityState === 'visible') {
      cancel();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', onVisibility);
    // Terminou com a pessoa olhando: o aviso nao precisa sair.
    if (document.visibilityState === 'visible') cancel();
  };
}

/**
 * Print compartilhado de outro app (Android): o `sw.js` guarda a imagem e
 * abre /dashboard/new?shared=1. Uma promessa so por sessao (o StrictMode monta
 * duas vezes); depois de usado, nao volta mais.
 */
const SHARE_CACHE = 'tk-share';
const SHARE_KEY = '/shared-chart';
let sharedChart: Promise<File | null> | null = null;
let sharedUsed = false;

export function sharedChartFromShareSheet(): Promise<File | null> {
  if (sharedUsed || typeof caches === 'undefined') return Promise.resolve(null);
  sharedChart ??= (async () => {
    try {
      const cache = await caches.open(SHARE_CACHE);
      const res = await cache.match(SHARE_KEY);
      if (!res) return null;
      await cache.delete(SHARE_KEY);
      const blob = await res.blob();
      const name = decodeURIComponent(res.headers.get('X-File-Name') || 'chart.png');
      return new File([blob], name, { type: blob.type || 'image/png' });
    } catch {
      return null;
    }
  })();
  return sharedChart;
}

export function markSharedChartUsed(): void {
  sharedUsed = true;
}
