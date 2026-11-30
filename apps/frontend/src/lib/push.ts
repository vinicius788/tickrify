/**
 * Notificacao no celular (Web Push, 30/11/2026), lado do navegador.
 * O service worker (`public/sw.js`) so mostra a notificacao; o envio e o
 * texto saem do servidor (apps/backend/src/modules/push/web-push.ts).
 */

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
