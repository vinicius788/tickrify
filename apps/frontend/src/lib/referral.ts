import { useSyncExternalStore } from 'react';
import { buildApiUrl } from './api';

/**
 * "Indique e ganhe" (02/12/2026): o codigo proprio do usuario e o placar. O
 * painel carrega uma vez (`loadOwnReferral`); a secao das Configuracoes e os
 * cards de compartilhar leem daqui, sem Clerk nem QueryClient (os botoes de
 * compartilhar vivem em telas que nao tem nenhum dos dois nos testes).
 * Afiliado aprovado recebe `code: null`: o link dele continua o de afiliado.
 */
export interface OwnReferral {
  affiliate: boolean;
  code: string | null;
  stats: { subscribed: number; waiting: number; monthsEarned: number; monthsHeld: number } | null;
  rules: { holdDays: number; minAnalysisDays: number; maxRewardsPerYear: number };
}

let current: OwnReferral | null = null;
let inflight: Promise<OwnReferral | null> | null = null;
const listeners = new Set<() => void>();

export function setOwnReferral(value: OwnReferral | null): void {
  current = value;
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useOwnReferral(): OwnReferral | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** So o codigo, para o rodape dos cards; null sem codigo (afiliado ou ainda carregando). */
export function useOwnReferralCode(): string | null {
  return useOwnReferral()?.code ?? null;
}

export async function loadOwnReferral(getToken: () => Promise<string | null>, force = false): Promise<OwnReferral | null> {
  if (current && !force) return current;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const token = await getToken();
      if (!token) return null;
      const res = await fetch(buildApiUrl('/api/referrals/me'), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return null;
      const data = (await res.json()) as OwnReferral;
      setOwnReferral(data);
      return data;
    } catch {
      return null;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Link do usuario como aparece no card e na tela (sem https). */
export function referralLink(code: string): string {
  return `tickrify.com/?ref=${code}`;
}
