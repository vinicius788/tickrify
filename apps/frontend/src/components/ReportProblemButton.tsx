import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MessageCircle, X } from 'lucide-react';
import { useAuth } from '@clerk/clerk-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { buildApiUrl } from '@/lib/api';
import { coletarContexto, lerAnaliseAtual } from '@/lib/breadcrumbs';
import { useToast } from '@/hooks/use-toast';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import { OPEN_CHAT_EVENT, useChatThread } from '@/lib/support-chat';
import SupportChat from '@/components/SupportChat';
import { FeedbackRewardBubble } from '@/components/dashboard/FeedbackRewardCard';
import { useAnalysisLimit } from '@/hooks/useAnalysisLimit';

/**
 * Botão de reportar problema.
 *
 * O QUE FAZ ELE VALER A PENA não é a caixa de texto, é o CONTEXTO que vai
 * junto sem o usuário precisar descrever nada. "Não funcionou" é irreprodutível;
 * "não funcionou" + rota + análise + as três últimas chamadas que falharam com
 * seus códigos de status é um bug que dá para caçar.
 *
 * O que NUNCA viaja: token, conteúdo de formulário, corpo de requisição. Só
 * ambiente e falhas. Ver lib/breadcrumbs.ts.
 *
 * Aparece só para quem está logado, porque o endpoint exige sessão.
 *
 * 12/10/2026: a mesma bolha vira "Chat, feedback or problem", com o CHAT com o
 * fundador como aba padrao (problema e opiniao continuam iguais). O numero no
 * botao sao respostas do fundador ainda nao lidas.
 */
const ACTION_SELECTOR = 'a[href],button,input,select,textarea,[role="button"]';

/** A bolha esta em cima de algo clicavel? */
function coversAction(bubble: HTMLElement): boolean {
  if (typeof document.elementsFromPoint !== 'function') return false;
  const { left, top, width, height } = bubble.getBoundingClientRect();
  // Dentro da forma arredondada e 6 px para os lados: a bolha nao encosta num botao.
  const xs = [left - 6, left + width * 0.2, left + width / 2, left + width * 0.8, left + width + 6];
  const points = xs.flatMap((x) => [0.25, 0.5, 0.75].map((fy) => [x, top + height * fy]));
  return points.some(([x, y]) =>
    document.elementsFromPoint(x, y).some((el) => !bubble.contains(el) && el.closest(ACTION_SELECTOR) !== null),
  );
}

export function ReportProblemButton({ analysisId: analysisIdProp }: { analysisId?: string } = {}) {
  const { getToken, isSignedIn } = useAuth();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { toast } = useToast();
  // O botão é montado no app inteiro, inclusive nas páginas públicas, e o
  // texto estava fixo em português. Agora segue o idioma escolhido, como o
  // resto do produto (t.report).
  const { t } = useLanguage();
  const r = t.report;

  // Montado globalmente, o botão não recebe a análise por prop. Ela vem do
  // registro que a tela de resultado alimenta (lib/breadcrumbs). A prop
  // continua existindo para um uso pontual dentro de uma tela específica.
  const analysisId = analysisIdProp ?? lerAnaliseAtual();

  const [aberto, setAberto] = useState(false);
  // 05/10/2026: a mesma bolha recebe problema (contexto tecnico e e-mail ao
  // suporte) e opiniao (aba Opinioes do /admin, sem e-mail). 12/10/2026: o
  // chat com o fundador entra como padrao.
  const [modo, setModo] = useState<'chat' | 'problem' | 'feedback'>('chat');
  const opiniao = modo === 'feedback';
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const thread = useChatThread(Boolean(isSignedIn));
  const conversa = thread.data?.thread ?? null;
  const naoLidas = conversa?.unread ?? 0;

  const abrirChat = (surface: string) => {
    setModo('chat');
    setAberto(true);
    track('chat_opened', { surface, unread: naoLidas });
  };

  // A bolha nunca fica em cima de um botao: some enquanto houver um embaixo e
  // volta quando a pessoa rola. O contexto (menu do painel) continua abrindo o chat.
  const bolhaRef = useRef<HTMLButtonElement>(null);
  const [sobreAcao, setSobreAcao] = useState(false);
  useEffect(() => {
    if (!isSignedIn || aberto) return;
    let quadro = 0;
    const conferir = () => {
      cancelAnimationFrame(quadro);
      quadro = requestAnimationFrame(() => {
        if (bolhaRef.current) setSobreAcao(coversAction(bolhaRef.current));
      });
    };
    conferir();
    window.addEventListener('scroll', conferir, { capture: true, passive: true });
    window.addEventListener('resize', conferir);
    const mudancas = new MutationObserver(conferir);
    mudancas.observe(document.body, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(quadro);
      window.removeEventListener('scroll', conferir, { capture: true });
      window.removeEventListener('resize', conferir);
      mudancas.disconnect();
    };
  }, [isSignedIn, aberto, pathname]);

  // Menu do painel e link do e-mail ("Vinicius replied") abrem direto no chat.
  useEffect(() => {
    const onOpen = (event: Event) => abrirChat(String((event as CustomEvent<{ surface?: string }>).detail?.surface || 'event'));
    window.addEventListener(OPEN_CHAT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_EVENT, onOpen);
  });
  useEffect(() => {
    if (!isSignedIn || !new URLSearchParams(search).has('chat')) return;
    abrirChat('email_link');
    const params = new URLSearchParams(search);
    params.delete('chat');
    navigate({ pathname, search: params.toString() ? `?${params}` : '' }, { replace: true });
    // So reage a URL nova (o link do e-mail), nao a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSignedIn, search]);

  if (!isSignedIn) return null;

  const enviar = async () => {
    if (texto.trim().length < 5) {
      toast({ title: r.shortTitle, description: r.shortDesc });
      return;
    }

    setEnviando(true);
    try {
      const token = await getToken({ skipCache: true });
      const res = await fetch(buildApiUrl('/api/reports'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(
          opiniao
            ? { message: texto.trim(), route: pathname, kind: 'feedback' }
            : {
                message: texto.trim(),
                route: pathname,
                analysisId,
                context: coletarContexto(),
              },
        ),
      });

      if (res.status === 429) {
        // O limite é de 5 por hora. Dizer isso é melhor do que "erro 429":
        // quem está frustrado precisa saber que o primeiro relato chegou.
        toast({ title: r.rateTitle, description: r.rateDesc });
        return;
      }
      if (!res.ok) {
        track('report_send_failed', { status: res.status, kind: opiniao ? 'feedback' : 'problem' });
        throw new Error(`${res.status}`);
      }

      const { id } = await res.json();
      const tamanho = texto.trim().length;
      setTexto('');
      setAberto(false);
      if (opiniao) {
        track('feedback_sent', { length: tamanho, surface: 'bubble' });
        toast({ title: t.feedback.thanks });
        return;
      }
      toast({
        title: r.sentTitle,
        description: r.sentDesc.replace('{id}', String(id).slice(0, 8)),
      });
    } catch (erro) {
      // Falha de rede (sem status) tambem deixa rastro.
      if (!(erro instanceof Error) || !/^\d{3}$/.test(erro.message)) track('report_send_failed', { status: 0, kind: opiniao ? 'feedback' : 'problem' });
      toast({
        title: r.failTitle,
        description: erro instanceof Error ? `${r.failDesc} (${erro.message})` : r.failDesc,
        variant: 'destructive',
      });
    } finally {
      setEnviando(false);
    }
  };

  if (!aberto) {
    const rotulo = naoLidas > 0 ? `${r.bubble} (${t.chat.unread.replace('{n}', String(naoLidas))})` : r.bubble;
    return (
      <button
        ref={bolhaRef}
        type="button"
        onClick={() => abrirChat('bubble')}
        data-covering={sobreAcao ? 'true' : undefined}
        tabIndex={sobreAcao ? -1 : undefined}
        className={`tk-chat-bubble fixed bottom-4 right-4 z-40 flex h-11 w-11 items-center justify-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-floating)] text-xs text-[var(--text-dim)] backdrop-blur transition-[opacity,color,border-color] hover:border-[var(--border-heavy)] hover:text-[var(--text-primary)] md:h-auto md:w-auto md:px-3.5 md:py-2 ${sobreAcao ? 'pointer-events-none opacity-0' : ''}`}
        aria-label={rotulo}
      >
        <MessageCircle className="h-5 w-5 md:hidden" aria-hidden />
        <span className="hidden md:inline">{r.bubble}</span>
        {naoLidas > 0 ? (
          <span key="unread" className="absolute -right-1 -top-1 min-w-[18px] rounded-full md:static bg-[var(--inverse-bg)] px-1.5 text-center text-[11px] font-semibold leading-[18px] text-[var(--inverse-fg)]">
            {String(naoLidas)}
          </span>
        ) : null}
      </button>
    );
  }

  return (
    <div className="tk-chat-panel fixed bottom-4 right-4 z-[90] flex max-h-[min(640px,calc(100dvh-2rem))] w-[min(400px,calc(100vw-1.25rem))] flex-col rounded-[22px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 pb-4 shadow-[0_30px_70px_rgba(10,10,15,0.22)]">
      <div className="mb-3.5 flex shrink-0 items-center gap-2">
        <div className="flex flex-1 rounded-[11px] bg-[var(--fill-2)] p-[3px]" role="tablist">
          {(['chat', 'feedback', 'problem'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={modo === m}
              onClick={() => (m === 'chat' ? abrirChat('tab') : setModo(m))}
              className={`flex-1 rounded-[9px] px-1.5 py-2 text-xs font-semibold leading-tight transition-colors ${
                modo === m ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-[0_1px_4px_rgba(10,10,15,0.12)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {m === 'chat' ? r.tabChat : m === 'problem' ? r.button : r.tabOpinion}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setAberto(false)}
          className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[10px] bg-[var(--fill-2)] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
          aria-label={r.close}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {modo === 'chat' ? (
        <SupportChat key="chat" thread={conversa} />
      ) : (
      <RewardGate key={modo} enabled={opiniao} source={/\/analysis\//.test(pathname) ? 'result' : 'home'} onSent={() => setAberto(false)}>

      <div key="report" className="px-1">
      <div className="mb-2.5">
        <h2 className="text-[15px] font-bold text-[var(--text-primary)]">{opiniao ? t.feedback.title : r.title}</h2>
      </div>

      <textarea
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        maxLength={2000}
        rows={4}
        autoFocus
        placeholder={opiniao ? t.feedback.placeholder : r.placeholder}
        className="min-h-[110px] w-full resize-none rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 py-3 text-base leading-snug text-[var(--text-primary)] placeholder:text-[var(--text-ghost)] focus:border-[var(--border-heavy)] focus:outline-none"
      />

      <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-faint)]">
        {opiniao ? t.feedback.subtitle : r.context.replace('{analysis}', analysisId ? r.contextAnalysis : '')}
      </p>

      <div className="mt-2.5 flex gap-1.5">
        <button type="button" onClick={() => setAberto(false)} disabled={enviando} className="h-11 flex-1 rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-50">
          {r.cancel}
        </button>
        <button type="button" onClick={enviar} disabled={enviando} className="h-11 flex-[2] rounded-[12px] bg-[var(--inverse-bg)] text-[13px] font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-50">
          <span key={enviando ? 'sending' : 'send'}>{enviando ? r.sending : r.send}</span>
        </button>
      </div>
      </div>
      </RewardGate>
      )}
    </div>
  );
}

/**
 * Aba de opiniao (modelo Chat.dc.html): com a oferta de 3 analises valendo, o envio e o
 * do bonus (`POST /api/feedback`, mesma regra e mesmos eventos do card); sem ela, a
 * opiniao comum (`POST /api/reports`). Origem pela tela: resultado ou inicio.
 */
function RewardGate({ enabled, source, onSent, children }: { enabled: boolean; source: 'home' | 'result'; onSent: () => void; children: ReactNode }) {
  const { feedbackRewardAvailable } = useAnalysisLimit();
  if (enabled && feedbackRewardAvailable) return <div className="px-1"><FeedbackRewardBubble source={source} onSent={onSent} /></div>;
  return <>{children}</>;
}

export default ReportProblemButton;
