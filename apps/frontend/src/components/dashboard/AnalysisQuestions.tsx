import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, MessageCircle, X } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import { APIError, useAPIClient, type AnalysisQuestion } from '@/lib/api';
import type { SignalStateCanonical } from '@/lib/trading-ui';

const MIN_CHARS = 3;
const MAX_CHARS = 500;
/** Convite mostrado uma vez por aparelho, so para quem nunca perguntou. */
const INVITE_KEY = 'tk.askInviteSeen';
const INVITE_DELAY_MS = 4000;

type Notice = 'error' | 'tooShort' | 'noneAnalysis' | 'noneDay' | null;

/** Botao "Ask about this chart" em cima do print (AnalysisResult) abre o chat por este evento. */
export const ASK_ANALYSIS_EVENT = 'tk:ask-analysis';

const sameQuestion = (x: string, y: string) => x.trim().toLowerCase() === y.trim().toLowerCase();

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return true; // sem storage, nao insiste no convite
  }
}
function writeFlag(key: string) {
  try {
    window.localStorage.setItem(key, '1');
  } catch {
    // sem storage: o convite pode voltar, sem estrago
  }
}

/**
 * "Ask about this analysis" (25/11/2026) como chat flutuante (02/12/2026): uma
 * bolha no canto abre a conversa por cima do resultado (painel no computador,
 * gaveta de baixo no celular, acima da ilha de navegacao). A resposta EXPLICA
 * a decisao gravada; o servidor conta os limites e nada daqui muda a analise.
 * Cada pergunta vai sozinha ao servidor (sem memoria da conversa; mudar isso e
 * mexer no `ask_analysis`, travado pela regra 1.0).
 *
 * Perguntas prontas: as do estado primeiro, depois as de seguimento, sem
 * repetir o que ja foi perguntado. Cada texto que muda fica num <span> com
 * `key` (Google Translate, CLAUDE.md 4.3).
 */
export default function AnalysisQuestions({ analysisId, signalState }: { analysisId: string; signalState: SignalStateCanonical }) {
  const { t } = useLanguage();
  const a = t.askAnalysis;
  const { listQuestions, askQuestion } = useAPIClient();
  const [items, setItems] = useState<AnalysisQuestion[]>([]);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [hidden, setHidden] = useState(false);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const sending = pending !== null;

  const state = signalState === 'ARMED' ? 'WATCH' : signalState;
  const pool = [...a.suggestions[state], ...a.followUps[state]];

  const openChat = (surface: 'chart' | 'invite') => {
    setOpen(true);
    setInvite(false);
    track('analysis_questions_opened', { surface });
  };

  useEffect(() => {
    const onAsk = () => {
      setOpen(true);
      setInvite(false);
      track('analysis_questions_opened', { surface: 'chart' });
    };
    window.addEventListener(ASK_ANALYSIS_EVENT, onAsk);
    return () => window.removeEventListener(ASK_ANALYSIS_EVENT, onAsk);
  }, []);

  useEffect(() => {
    let alive = true;
    listQuestions(analysisId)
      .then((data) => {
        if (!alive) return;
        setItems(data.items);
        setRemaining(data.remaining);
      })
      .catch(() => {
        // 402/404/indisponivel: o chat nao aparece.
        if (alive) setHidden(true);
      });
    return () => {
      alive = false;
    };
  }, [analysisId, listQuestions]);

  // Convite: so quem nunca perguntou nesta analise e nunca viu o convite neste aparelho.
  const canInvite = remaining !== null && remaining > 0 && items.length === 0 && !hidden;
  useEffect(() => {
    if (!canInvite || open || readFlag(INVITE_KEY)) return;
    const timer = window.setTimeout(() => {
      writeFlag(INVITE_KEY);
      setInvite(true);
      track('analysis_questions_invite_viewed', { signalState: state });
    }, INVITE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [canInvite, open, state]);

  // Conversa sempre na ultima mensagem.
  useEffect(() => {
    const node = bodyRef.current;
    if (open && node && typeof node.scrollTo === 'function') node.scrollTo({ top: node.scrollHeight });
  }, [open, items.length, pending]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (hidden || remaining === null) return null;

  const out = remaining <= 0;
  const suggestions = pool.filter((s) => !items.some((item) => sameQuestion(item.question, s)) && !(pending && sameQuestion(pending, s))).slice(0, 3);

  const send = async (question: string, suggestion: boolean) => {
    const q = question.replace(/\s+/g, ' ').trim();
    if (sending || out) return;
    if (q.length < MIN_CHARS) {
      setNotice('tooShort');
      return;
    }
    track('analysis_question_clicked', { suggestion, followUp: suggestion && a.followUps[state].includes(q) });
    setPending(q);
    setNotice(null);
    if (!suggestion) setText('');
    try {
      const res = await askQuestion(analysisId, q);
      setItems((prev) => [...prev, res.item]);
      setRemaining(res.remaining);
    } catch (error) {
      if (!suggestion) setText(q);
      if (error instanceof APIError && error.code === 'question_limit') {
        setRemaining(0);
        setNotice(error.params?.scope === 'day' ? 'noneDay' : 'noneAnalysis');
      } else {
        setNotice('error');
      }
    } finally {
      setPending(null);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(text, false);
  };

  // No computador o painel abre por cima do grafico do resultado (Analysis.dc.html, .tka-askc);
  // no celular, ou fora do resultado, segue a folha de baixo.
  const chartSlot = open && typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 768px)').matches
    ? document.querySelector<HTMLElement>('[data-ask-slot]')
    : null;

  const leftText = remaining === 1 ? a.leftOne : a.left.replace('{n}', String(remaining));
  const outText = notice === 'noneDay' ? a.noneDay : a.noneAnalysis;
  const userBubble = 'ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-[var(--inverse-bg)] px-3.5 py-2.5 text-sm text-[var(--inverse-fg)]';
  const botBubble = 'mr-auto max-w-[90%] whitespace-pre-wrap rounded-2xl rounded-bl-md bg-[var(--fill-2)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--text-primary)]';

  return (
    <div translate="no">
      {!open && invite ? (
        <div className="tk-ask-dock fixed bottom-4 right-4 z-40 flex flex-col items-end gap-2 md:bottom-20">
            <div data-testid="analysis-questions-invite" className="relative w-[min(280px,calc(100vw-2rem))] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-solid)] p-3 shadow-2xl">
              <button type="button" aria-label={a.close} onClick={() => setInvite(false)} className="absolute right-2 top-2 rounded-md p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <X className="h-3.5 w-3.5" />
              </button>
              <p className="pr-6 text-xs text-[var(--text-secondary)]">{a.inviteTitle}</p>
              <button
                type="button"
                data-testid="analysis-questions-invite-ask"
                onClick={() => {
                  track('analysis_questions_invite_clicked', { signalState: state });
                  openChat('invite');
                  void send(pool[0], true);
                }}
                className="mt-2 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-overlay)] px-3 py-2 text-left text-sm text-[var(--text-primary)] transition-opacity hover:opacity-80"
              >
                <span>{pool[0]}</span>
              </button>
            </div>
        </div>
      ) : null}

      {open ? (
        <>
          <button type="button" aria-label={a.close} tabIndex={-1} onClick={() => setOpen(false)} className="fixed inset-0 z-[79] bg-black/40 md:hidden" />
          <AskFrame slot={chartSlot}>
          <section
            role="dialog"
            aria-label={a.title}
            data-testid="analysis-questions"
            className={chartSlot
              ? 'absolute bottom-3 right-3 top-3 z-[6] flex w-[360px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-[22px] border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-[0_30px_70px_rgba(10,10,15,0.22)]'
              : 'fixed inset-x-0 bottom-0 z-[80] flex max-h-[85dvh] flex-col overflow-hidden rounded-t-[22px] border border-[var(--border-subtle)] bg-[var(--bg-card)] pb-[env(safe-area-inset-bottom,0px)] shadow-2xl md:inset-x-auto md:bottom-20 md:right-4 md:max-h-[min(600px,calc(100dvh-7rem))] md:w-[400px] md:rounded-[22px] md:pb-0'}
          >
            <header className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3.5">
              <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-[var(--inverse-bg)] text-[var(--inverse-fg)]">
                <MessageCircle className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">{a.title}</h3>
                <p className="tk-meta tabular-nums text-[11px] text-[var(--text-faint)]">
                  <span key={out ? 'out' : `left-${remaining}`} data-testid="questions-left">{out ? '' : leftText}</span>
                </p>
              </div>
              <button type="button" aria-label={a.close} onClick={() => setOpen(false)} className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-[var(--fill-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <X className="h-3.5 w-3.5" />
              </button>
            </header>

            <div ref={bodyRef} data-testid="analysis-questions-thread" className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3">
              {items.length === 0 && !pending ? (
                <p key="intro" className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  <span>{a.intro}</span>
                </p>
              ) : null}
              {items.map((item) => (
                <div key={item.id} className="flex flex-col gap-2.5">
                  <p className={userBubble}>
                    <span className="sr-only">{a.you}: </span>
                    <span>{item.question}</span>
                  </p>
                  <p className={botBubble}>
                    <span>{item.answer}</span>
                  </p>
                </div>
              ))}
              {pending ? (
                <div key="pending" className="flex flex-col gap-2.5">
                  <p className={userBubble}>
                    <span>{pending}</span>
                  </p>
                  <p data-testid="analysis-questions-typing" role="status" aria-label={a.sending} className="mr-auto flex items-center gap-1 rounded-2xl rounded-bl-md bg-[var(--fill-2)] px-3.5 py-3">
                    <span className="tk-typing-dot" />
                    <span className="tk-typing-dot" />
                    <span className="tk-typing-dot" />
                  </p>
                </div>
              ) : null}
            </div>

            <div className="border-t border-[var(--border-subtle)] px-3 pb-3 pt-2.5">
              {out ? (
                <p key="out-notice" role="status" className="text-sm text-[var(--text-secondary)]">
                  <span>{outText}</span>
                </p>
              ) : (
                <div key="ask-form" className="space-y-2.5">
                  {suggestions.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {suggestions.map((s) => (
                        <button
                          key={s}
                          type="button"
                          disabled={sending}
                          onClick={() => void send(s, true)}
                          className="rounded-full border border-[var(--border-default)] bg-[var(--bg-card)] px-[11px] py-[7px] text-left text-xs font-medium text-[var(--text-primary)] transition-opacity hover:opacity-80 disabled:opacity-50"
                        >
                          <span>{s}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <form onSubmit={onSubmit} className="flex gap-1.5">
                    <input
                      type="text"
                      value={text}
                      maxLength={MAX_CHARS}
                      onChange={(e) => setText(e.target.value)}
                      placeholder={a.placeholder}
                      aria-label={a.placeholder}
                      disabled={sending}
                      enterKeyHint="send"
                      className="min-w-0 flex-1 rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-3 text-base text-[var(--text-primary)] placeholder:text-[var(--text-faint)] disabled:opacity-60"
                    />
                    <button
                      type="submit"
                      disabled={sending}
                      aria-label={sending ? a.sending : a.send}
                      className="grid w-[46px] shrink-0 place-items-center rounded-xl bg-[var(--inverse-bg)] text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
                    >
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </form>
                </div>
              )}
              {notice === 'error' || notice === 'tooShort' ? (
                <p key={`notice-${notice}`} role="alert" className="mt-2 text-sm text-[var(--signal-sell)]">
                  <span>{notice === 'error' ? a.error : a.tooShort}</span>
                </p>
              ) : null}
              <p className="tk-meta mt-2 text-[11px] text-[var(--text-faint)]">{a.disclaimer}</p>
            </div>
          </section>
          </AskFrame>
        </>
      ) : null}
    </div>
  );
}

/** Leva o painel para dentro do grafico quando ha lugar para ele (portal), senao fica onde esta. */
function AskFrame({ slot, children }: { slot: HTMLElement | null; children: ReactNode }) {
  return slot ? createPortal(children, slot) : <>{children}</>;
}
