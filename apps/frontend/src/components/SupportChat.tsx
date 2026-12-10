import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorState, LoadingState } from '@/components/dashboard/EmptyState';
import { LOCALES } from '@/lib/i18n';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import { APIError } from '@/lib/api';
import { CHAT_BODY_MAX, useChatActions, useChatMessages, useChatThread, type ChatThread } from '@/lib/support-chat';

/**
 * Conversa com o fundador, dentro da bolha "Chat, feedback or problem"
 * (12/10/2026). Honesta sobre presenca: nada de "online" nem bolinha verde,
 * so "costuma responder em algumas horas".
 *
 * Texto SEMPRE como texto (nunca HTML ou markdown). A lista e o campo levam
 * `data-sentry-mask`: o replay do Sentry ja mascara texto, isto e a segunda trava.
 */
const SupportChat = ({ thread, page = false }: { thread: ChatThread | null; page?: boolean }) => {
  const { t, language } = useLanguage();
  const c = t.chat;
  const messages = useChatMessages(true);
  const { sendMessage, markRead } = useChatActions();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<'failed' | 'rateLimited' | 'unavailable' | null>(null);
  const [errorDetail, setErrorDetail] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const pages = messages.data?.pages ?? [];
  // A 1a pagina e a mais nova; as seguintes, cada vez mais antigas.
  const items = [...pages].reverse().flatMap((page) => page.items);
  const lastId = items[items.length - 1]?.id ?? null;
  const unread = thread?.unread ?? 0;

  // Leu o que esta na tela: zera o contador (uma vez por resposta nova).
  const markedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!lastId || unread === 0 || markedFor.current === lastId || document.visibilityState === 'hidden') return;
    markedFor.current = lastId;
    markRead.mutate();
  }, [lastId, unread, markRead]);

  // Mensagem nova (enviada ou recebida) leva a lista ao fim.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [lastId]);

  const submit = () => {
    const body = draft.trim();
    if (!body || sendMessage.isPending) return;
    setError(null);
    track('chat_message_submitted', { length: body.length });
    sendMessage.mutate(body, {
      onSuccess: () => setDraft(''),
      onError: (err) => {
        // So status e codigo (nunca o texto): sem isto uma falha de envio nao deixava rastro.
        const api = err instanceof APIError ? err : null;
        setErrorDetail(api ? `${api.status || 'network'}${api.code ? ` ${api.code}` : ''}` : 'unknown');
        track('chat_send_failed', { status: api?.status ?? 0, code: api?.code ?? 'unknown' });
        if (err instanceof APIError && err.status === 429) setError('rateLimited');
        else if (err instanceof APIError && err.status === 503) setError('unavailable');
        else setError('failed');
      },
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter envia; Shift+Enter quebra linha; teclado de idioma compondo (IME) nunca envia.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const time = (iso: string) =>
    new Date(iso).toLocaleString(LOCALES[language], { dateStyle: 'short', timeStyle: 'short' });

  const header = (
    <div className="flex items-center gap-3">
      <span aria-hidden="true" className={`relative grid shrink-0 place-items-center rounded-full bg-[var(--inverse-bg)] font-bold text-[var(--inverse-fg)] ${page ? 'h-11 w-11 text-lg' : 'h-9 w-9'}`}>
        V
        <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-[var(--bg-card)] bg-[var(--signal-buy)]" />
      </span>
      <div className="min-w-0">
        {page ? (
          <h1 key="h1" className="text-[15px] font-bold text-[var(--text-primary)]">{c.title}</h1>
        ) : (
          <h2 key="h2" className="text-[13px] font-bold text-[var(--text-primary)]">{c.title}</h2>
        )}
        <p className={`${page ? 'text-xs' : 'text-[11px]'} text-[var(--text-secondary)]`}>{c.subtitle}</p>
      </div>
    </div>
  );

  const list = (
    <div
      ref={listRef}
      data-sentry-mask
      aria-live="polite"
      className={page ? 'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-[var(--fill-1)] px-4 py-4 sm:px-5' : 'flex min-h-[120px] flex-1 flex-col gap-2.5 overflow-y-auto py-1'}
    >
      {messages.hasNextPage ? (
        <button
          type="button"
          onClick={() => void messages.fetchNextPage()}
          disabled={messages.isFetchingNextPage}
          className="self-center text-[11px] text-[var(--text-faint)] underline-offset-2 hover:text-[var(--text-soft)] hover:underline"
        >
          {c.loadEarlier}
        </button>
      ) : null}
      {page && messages.isLoading ? <LoadingState key="loading" label={t.common.loading} rows={2} /> : null}
      {page && messages.isError && items.length === 0 ? (
        <ErrorState key="failed" title={t.common.loadFailedTitle} description={t.common.loadFailedBody} retryLabel={t.common.retry} onRetry={() => void messages.refetch()} />
      ) : null}
      {items.length === 0 && !messages.isLoading && !(page && messages.isError) ? (
        page ? (
          <div key="welcome" className="flex max-w-[78%] flex-col items-start self-start">
            <p className="mb-1 px-1 text-[11px] text-[var(--text-faint)]">{c.founder}</p>
            <p className="whitespace-pre-wrap break-words rounded-[16px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3 text-sm text-[var(--text-primary)]">{c.welcome}</p>
          </div>
        ) : (
          <div key="welcome" className="max-w-[85%] self-start rounded-[16px] rounded-bl-[4px] bg-[var(--fill-2)] px-3.5 py-3">
            <p className="text-xs font-medium text-[var(--text-faint)]">{c.founder}</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-[var(--text-primary)]">{c.welcome}</p>
          </div>
        )
      ) : null}
      {items.map((message) => {
        const mine = message.author === 'user';
        if (page) {
          return (
            <div key={message.id} className={`flex max-w-[78%] flex-col ${mine ? 'items-end self-end' : 'items-start self-start'}`}>
              <p className="mb-1 px-1 text-[11px] text-[var(--text-faint)]">{`${mine ? c.you : c.founder} · ${time(message.createdAt)}`}</p>
              <p
                className={`whitespace-pre-wrap break-words rounded-[16px] px-4 py-3 text-sm ${
                  mine ? 'bg-[var(--inverse-bg)] text-[var(--inverse-fg)]' : 'border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)]'
                }`}
              >
                {message.body}
              </p>
            </div>
          );
        }
        return (
          <div
            key={message.id}
            className={`max-w-[85%] px-3.5 py-2.5 ${mine ? 'self-end rounded-[16px] rounded-br-[4px] bg-[var(--inverse-bg)] text-[var(--inverse-fg)]' : 'self-start rounded-[16px] rounded-bl-[4px] bg-[var(--fill-2)] text-[var(--text-primary)]'}`}
          >
            <p className="text-xs font-medium opacity-60">
              {`${mine ? c.you : c.founder} · ${time(message.createdAt)}`}
            </p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-sm">{message.body}</p>
          </div>
        );
      })}
    </div>
  );

  const errorLine = error ? (
    <p key={error} role="alert" className="mt-2 text-[11px] text-[var(--tone-down-1)]">
      {`${c[error]} (${errorDetail})`}
    </p>
  ) : null;

  if (page) {
    // /dashboard/chat (Chat.dc.html, 10/12/2026): a mesma conversa em tela cheia.
    return (
      <div className="mx-auto flex h-[min(640px,calc(100dvh-200px))] min-h-[420px] w-full max-w-[760px] flex-col overflow-hidden rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)]">
        <div className="border-b border-[var(--border-subtle)] px-4 py-3.5 sm:px-5">{header}</div>
        {list}
        <div className="border-t border-[var(--border-subtle)] px-4 py-3 sm:px-5">
          {errorLine}
          <div className="flex items-end gap-2">
            <textarea
              data-sentry-mask
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              maxLength={CHAT_BODY_MAX}
              rows={1}
              enterKeyHint="send"
              aria-label={c.placeholder}
              placeholder={c.placeholder}
              className="max-h-40 min-h-[48px] w-full flex-1 resize-none rounded-[14px] border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-3 text-base text-[var(--text-primary)] placeholder:text-[var(--text-ghost)] focus:border-[var(--border-heavy)] focus:outline-none"
            />
            <button
              type="button"
              onClick={submit}
              disabled={sendMessage.isPending || !draft.trim()}
              aria-label={sendMessage.isPending ? c.sending : c.send}
              title={c.send}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-[var(--inverse-bg)] text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-1.5 hidden text-[11px] text-[var(--text-ghost)] sm:block">{c.hint}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col px-1">
      <div className="mb-3">{header}</div>

      {list}

      {errorLine}

      <textarea
        data-sentry-mask
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        maxLength={CHAT_BODY_MAX}
        rows={2}
        enterKeyHint="send"
        aria-label={c.placeholder}
        placeholder={c.placeholder}
        className="mt-2 w-full resize-none rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-3 text-base text-[var(--text-primary)] placeholder:text-[var(--text-ghost)] focus:border-[var(--border-heavy)] focus:outline-none"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <p className="hidden text-[11px] text-[var(--text-ghost)] sm:block">{c.hint}</p>
        <Button size="sm" className="ml-auto rounded-[12px] bg-[var(--inverse-bg)] text-[var(--inverse-fg)] shadow-none hover:bg-[var(--inverse-bg)] hover:opacity-90" onClick={submit} disabled={sendMessage.isPending || !draft.trim()}>
          {sendMessage.isPending ? c.sending : c.send}
        </Button>
      </div>
    </div>
  );
};

/** Rota /dashboard/chat: le a conversa sem um segundo relogio de nao lidas (a bolha ja pergunta). */
export function SupportChatPage() {
  const thread = useChatThread(true, false);
  // chat_opened uma vez, depois de ler a conversa (o numero de nao lidas e o do servidor).
  const opened = useRef(false);
  const loaded = !thread.isLoading;
  const unreadNow = thread.data?.thread?.unread ?? 0;
  useEffect(() => {
    if (!loaded || opened.current) return;
    opened.current = true;
    track('chat_opened', { surface: 'chat_page', unread: unreadNow });
  }, [loaded, unreadNow]);
  return <SupportChat thread={thread.data?.thread ?? null} page />;
}

export default SupportChat;
