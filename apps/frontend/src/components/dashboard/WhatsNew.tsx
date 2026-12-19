import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { LOCALES } from '@/lib/i18n';
import type { Translations } from '@/lib/i18n';
import { track } from '@/lib/analytics';

/**
 * Novidades do painel (01/12/2026). A gente atualiza toda semana e quem usa nao
 * ficava sabendo. Lista fixa no codigo, do mais novo para o mais velho; o texto
 * mora no i18n (`whatsNew.items`, 6 idiomas). Item novo = uma linha aqui e o
 * texto nos 6 idiomas, no MESMO commit da feature. So o que a pessoa ve e usa,
 * com texto verdadeiro e verificavel no codigo (regra da vitrine).
 *
 * "Visto" e por aparelho (localStorage): sem chave, conta so os ultimos 14 dias.
 *
 * 10/12/2026: item com blocos ("The new Tickrify", cada bloco com botao para a
 * tela, texto em `whatsNew.blocks`) e o guia "How to use Tickrify" fixo no topo
 * (`whatsNew.guide`), recolhivel e lembrado por aparelho.
 */
type ItemId = keyof Translations['whatsNew']['items'];
type BlockId = keyof Translations['whatsNew']['blocks'];
type StepId = keyof Translations['whatsNew']['guide']['steps'];

export const WHATS_NEW: ReadonlyArray<{ id: ItemId; date: string; to: string | null; blocks?: ReadonlyArray<{ id: BlockId; to: string }> }> = [
  { id: 'openTradeNote', date: '2026-12-19', to: '/new' },
  { id: 'strongZones', date: '2026-12-18', to: '/new' },
  { id: 'watchDirection', date: '2026-12-17', to: '/watching' },
  { id: 'freePlan', date: '2026-12-17', to: '/plans' },
  { id: 'marketChatFree', date: '2026-12-17', to: '/market' },
  { id: 'marketChat', date: '2026-12-16', to: '/market' },
  { id: 'quickResult', date: '2026-12-16', to: '/new' },
  { id: 'watchQuality', date: '2026-12-16', to: '/watching' },
  { id: 'newsOutcome', date: '2026-12-16', to: '/agenda' },
  { id: 'newsMonitor', date: '2026-12-15', to: '/agenda' },
  {
    id: 'newTickrify',
    date: '2026-12-10',
    to: null,
    blocks: [
      { id: 'look', to: '' },
      { id: 'tabs', to: '/trades' },
      { id: 'calendar', to: '/agenda' },
      { id: 'symbols', to: '/trades' },
      { id: 'share', to: '/trades' },
      { id: 'chat', to: '/chat' },
      { id: 'shortcuts', to: '/new' },
      { id: 'notifications', to: '/settings' },
    ],
  },
  { id: 'agenda', date: '2026-12-10', to: '/agenda' },
  { id: 'chatPage', date: '2026-12-10', to: '/chat' },
  { id: 'assetSymbols', date: '2026-12-09', to: '/trades' },
  { id: 'shareRead', date: '2026-12-09', to: '/trades' },
  { id: 'newLook', date: '2026-12-08', to: '/trades' },
  { id: 'indexCandles', date: '2026-12-07', to: '/new' },
  { id: 'rituals', date: '2026-12-02', to: '/settings' },
  { id: 'recap', date: '2026-12-02', to: '' },
  { id: 'referral', date: '2026-12-02', to: '/settings' },
  { id: 'mirror', date: '2026-12-02', to: '' },
  { id: 'resultsView', date: '2026-12-02', to: '/journal' },
  { id: 'continueAnalysis', date: '2026-12-01', to: '/new' },
  { id: 'openTradeAlerts', date: '2026-12-01', to: '/trades' },
  { id: 'pasteChart', date: '2026-12-01', to: '/new' },
  { id: 'clearWatching', date: '2026-12-01', to: '/watching' },
  { id: 'phoneNotifications', date: '2026-11-30', to: '/settings' },
  { id: 'askAnalysis', date: '2026-11-25', to: null },
  { id: 'extraCharts', date: '2026-11-24', to: '/new' },
  { id: 'independentReads', date: '2026-11-23', to: null },
  { id: 'myAssets', date: '2026-11-11', to: '' },
  { id: 'telegramAlerts', date: '2026-11-10', to: '/settings' },
  { id: 'watchingTab', date: '2026-11-10', to: '/watching' },
];

/** Passos do guia, na ordem, com a tela que o botao Open abre. */
export const GUIDE_STEPS: ReadonlyArray<{ id: StepId; to: string }> = [
  { id: 'send', to: '/new' },
  { id: 'read', to: '' },
  { id: 'follow', to: '/watching' },
  { id: 'watching', to: '/watching' },
  { id: 'calendar', to: '/agenda' },
  { id: 'trades', to: '/trades' },
  { id: 'journal', to: '/journal' },
  { id: 'strategy', to: '/strategy' },
  { id: 'notifications', to: '/settings' },
  { id: 'share', to: '/settings' },
];

/** Guia aberto na primeira visita; depois vale o que a pessoa escolheu neste aparelho. */
const GUIDE_KEY = 'tk.guideOpen';

function readGuideOpen(): boolean {
  try {
    const stored = window.localStorage.getItem(GUIDE_KEY);
    if (stored === null) {
      // Primeira visita: aberto agora, fechado nas proximas se ninguem escolher.
      window.localStorage.setItem(GUIDE_KEY, '0');
      return true;
    }
    return stored === '1';
  } catch {
    return true;
  }
}

function HowToGuide({ base }: { base: string }) {
  const { t } = useLanguage();
  const g = t.whatsNew.guide;
  const [open, setOpen] = useState(readGuideOpen);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(GUIDE_KEY, next ? '1' : '0');
    } catch {
      // Sem armazenamento: vale so nesta visita.
    }
    track('guide_toggled', { open: next });
  };
  return (
    <section data-testid="whats-new-guide" className="max-w-[820px] rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls="whats-new-guide-steps"
        className="flex w-full items-start gap-3 rounded-[18px] px-[18px] py-4 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">{g.title}</span>
          <span className="text-sm leading-relaxed text-[var(--text-secondary)]">{g.sub}</span>
        </span>
        <span className="mt-0.5 flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--text-secondary)]">
          <span key={open ? 'hide' : 'show'}>{open ? g.hide : g.show}</span>
          <ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
        </span>
      </button>
      {open ? (
        <ol id="whats-new-guide-steps" className="flex flex-col border-t border-[var(--border-subtle)] px-[18px] pb-2">
          {GUIDE_STEPS.map((step, index) => {
            const text = g.steps[step.id];
            return (
              <li key={step.id} className="flex items-start gap-3 border-b border-[var(--border-subtle)] py-3.5 last:border-b-0">
                <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--fill-2)] text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                  {index + 1}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-sm font-semibold text-[var(--text-primary)]">{text.title}</span>
                  <span className="text-[13px] leading-relaxed text-[var(--text-secondary)]">{text.what}</span>
                  <span className="text-[13px] leading-relaxed text-[var(--text-faint)]">
                    <span className="font-medium text-[var(--text-secondary)]">{g.when}:</span> {text.when}
                  </span>
                </span>
                <Link
                  to={`${base}${step.to}`}
                  onClick={() => track('guide_step_clicked', { step: step.id })}
                  className="shrink-0 rounded-full border border-[var(--border-default)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
                >
                  {t.whatsNew.open}
                </Link>
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}

const SEEN_KEY = 'tk.whatsNewSeen';
const SEEN_EVENT = 'tk:whats-new-seen';
const FRESH_MS = 14 * 24 * 60 * 60 * 1000;

function readSeen(): string | null {
  try {
    return window.localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

/** Quantas novidades a pessoa ainda nao viu neste aparelho. */
export function unseenCount(seen: string | null, now: number = Date.now()): number {
  return WHATS_NEW.filter((item) => (seen ? item.date > seen : now - Date.parse(`${item.date}T12:00:00Z`) < FRESH_MS)).length;
}

export function useWhatsNewUnseen(): number {
  const [count, setCount] = useState(() => unseenCount(readSeen()));
  useEffect(() => {
    const refresh = () => setCount(unseenCount(readSeen()));
    window.addEventListener(SEEN_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(SEEN_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return count;
}

export default function WhatsNewPage({ base, eyebrow }: { base: string; eyebrow: ReactNode }) {
  const { t, language } = useLanguage();
  const w = t.whatsNew;
  // O que era novo ao abrir continua marcado nesta visita.
  const [seenBefore] = useState(readSeen);

  useEffect(() => {
    track('whats_new_viewed', { unseen: unseenCount(seenBefore) });
    try {
      window.localStorage.setItem(SEEN_KEY, WHATS_NEW[0].date);
    } catch {
      // Sem armazenamento: o aviso volta na proxima visita, nada quebra.
    }
    window.dispatchEvent(new Event(SEEN_EVENT));
  }, [seenBefore]);

  const isNew = (date: string) => (seenBefore ? date > seenBefore : Date.now() - Date.parse(`${date}T12:00:00Z`) < FRESH_MS);
  const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(LOCALES[language], { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

  return (
    <div className="flex flex-col gap-4">
      <div>
        {eyebrow}
        <h1 className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)] md:text-[30px]">{w.title}</h1>
        <p className="mt-1.5 text-[13px] text-[var(--text-secondary)]">{w.sub}</p>
      </div>
      <HowToGuide base={base} />
      <ol className="relative flex max-w-[820px] flex-col" data-testid="whats-new-list">
        <span aria-hidden="true" className="absolute bottom-2 left-[7px] top-2 w-0.5 bg-[var(--border-subtle)]" />
        {WHATS_NEW.map((item) => {
          const text = w.items[item.id];
          const fresh = isNew(item.date);
          const body = (
            <>
              <span className="flex flex-wrap items-center gap-2">
                <span className="tabular-nums text-xs text-[var(--text-faint)]">{day(item.date)}</span>
                {fresh ? (
                  <span key="new" className="rounded-full bg-[var(--inverse-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--inverse-fg)]">
                    {w.newTag}
                  </span>
                ) : null}
              </span>
              <span className="text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">{text.title}</span>
              <span className="text-sm leading-relaxed text-[var(--text-secondary)]">{text.body}</span>
              {item.blocks ? (
                <span key="blocks" className="mt-1.5 grid gap-2.5 sm:grid-cols-2">
                  {item.blocks.map((block) => {
                    const b = w.blocks[block.id];
                    return (
                      <span key={block.id} className="flex flex-col gap-1 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 py-3">
                        <span className="text-sm font-semibold text-[var(--text-primary)]">{b.title}</span>
                        <span className="flex-1 text-[13px] leading-relaxed text-[var(--text-secondary)]">{b.body}</span>
                        <Link
                          to={`${base}${block.to}`}
                          onClick={() => track('whats_new_item_clicked', { id: item.id, block: block.id })}
                          className="mt-1.5 self-start rounded-full border border-[var(--border-default)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
                        >
                          {w.open}
                        </Link>
                      </span>
                    );
                  })}
                </span>
              ) : null}
            </>
          );
          return (
            <li key={item.id} className="relative pb-3 pl-[30px]">
              {/* Marcador do modelo: anel cheio = ainda nao vista; circulo vazio = ja vista. */}
              <span
                aria-hidden="true"
                className={`absolute left-0 top-[20px] h-4 w-4 rounded-full border-2 ${
                  fresh ? 'border-[var(--text-primary)] bg-[var(--bg-base)] shadow-[inset_0_0_0_2px_var(--bg-base),inset_0_0_0_8px_var(--text-primary)]' : 'border-[var(--border-default)] bg-[var(--bg-base)]'
                }`}
              />
              {item.to !== null ? (
                <Link
                  key="link"
                  to={`${base}${item.to}`}
                  onClick={() => track('whats_new_item_clicked', { id: item.id })}
                  className="flex flex-col gap-1.5 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-[18px] py-4 transition-colors hover:border-[var(--border-default)]"
                >
                  {body}
                </Link>
              ) : (
                <div key="card" className="flex flex-col gap-1.5 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-[18px] py-4">
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
