import { useState } from 'react';
import { useLanguage } from '@/lib/i18n/LanguageContext';

/**
 * A pergunta de atribuicao: "como voce encontrou a Tickrify?".
 *
 * POR QUE ISTO EXISTE (arquivo novo justificado)
 * Em 09/2026 chegaram os tres primeiros assinantes pagos e **nao foi possivel
 * dizer de onde vieram**. Nao por falta de ferramenta, mas porque as tres que
 * existem furam no mesmo lugar:
 *  - o PostHog so inicializa apos o aceite de cookies, entao quem recusa o
 *    banner e invisivel do primeiro clique ao pagamento;
 *  - `$initial_utm_source` e `$initial_referring_domain` vem VAZIOS neste
 *    projeto, ou seja nao existe primeiro toque, so o UTM do evento solto;
 *  - UTM morre no primeiro retorno direto, e quem pesquisa antes de comprar
 *    sempre volta pelo menos uma vez.
 * Uma pergunta de um clique nao tem nenhum desses furos: nao depende de
 * cookie, de parametro na URL nem de o visitante voltar pelo mesmo caminho.
 *
 * DECISOES QUE NAO SAO ARBITRARIAS
 * 1. Card no fluxo, nao modal. Bloquear o painel para cobrar uma resposta
 *    trocaria dado de atribuicao por atrito no produto, e o produto e que
 *    sustenta a assinatura.
 * 2. Escolher e enviar (modelo AppStates.dc.html, 09/12/2026): um toque marca a
 *    opcao e "Send" grava. Um passo so, sem campo obrigatorio.
 * 3. Lista fechada, um unico texto livre curto e opcional. Alem de facilitar
 *    a agregacao, mantem o campo aberto irrelevante como superficie de ataque.
 * 4. Dispensar nao grava nada. Resposta falsa e pior que ausencia de resposta,
 *    porque entra na contagem e ninguem desconfia.
 */

const OPCOES = [
  { id: 'chatgpt', chave: 'chatgpt' },
  { id: 'other_ai', chave: 'otherAi' },
  { id: 'google', chave: 'google' },
  { id: 'social', chave: 'social' },
  { id: 'community', chave: 'community' },
  { id: 'friend', chave: 'friend' },
  { id: 'ad', chave: 'ad' },
  { id: 'other', chave: 'other' },
] as const;

interface AcquisitionSurveyProps {
  /** Grava a resposta. Deve engolir o erro: isto nunca pode quebrar o painel. */
  onAnswer: (payload: { source: string; detail?: string }) => Promise<void>;
  /** Esconde o card nesta sessao, sem gravar nada. */
  onDismiss: () => void;
}

const AcquisitionSurvey = ({ onAnswer, onDismiss }: AcquisitionSurveyProps) => {
  const { t } = useLanguage();
  const u = t.acq;

  const [escolha, setEscolha] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [respondido, setRespondido] = useState(false);

  const responder = async (source: string, detail?: string) => {
    if (enviando) return;
    setEnviando(true);
    try {
      await onAnswer({ source, ...(detail ? { detail } : {}) });
    } finally {
      // Agradece mesmo se a gravacao falhar: a pessoa fez a parte dela, e um
      // erro de rede nosso nao e problema dela.
      setRespondido(true);
      setEnviando(false);
    }
  };

  if (respondido) {
    return (
      <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5">
        <p className="text-sm text-[var(--text-secondary)]">{u.thanks}</p>
      </div>
    );
  }

  return (
    <form
      className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-5 py-[18px]"
      onSubmit={(evento) => {
        evento.preventDefault();
        if (!escolha) return;
        void responder(escolha, escolha === 'other' ? detalhe.trim().slice(0, 120) || undefined : undefined);
      }}
    >
      <p className="text-[17px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">{u.title}</p>
      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{u.subtitle}</p>

      <div className="mt-3.5 flex flex-wrap gap-2" role="radiogroup" aria-label={u.title}>
        {OPCOES.map((opcao) => (
          <button
            key={opcao.id}
            type="button"
            role="radio"
            aria-checked={escolha === opcao.id}
            disabled={enviando}
            onClick={() => setEscolha(opcao.id)}
            className={`rounded-full border px-3.5 py-2 text-[13px] font-semibold transition-colors disabled:opacity-50 ${
              escolha === opcao.id
                ? 'border-transparent bg-[var(--inverse-bg)] text-[var(--inverse-fg)]'
                : 'border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--fill-2)]'
            }`}
          >
            {u[opcao.chave]}
          </button>
        ))}
      </div>

      {escolha === 'other' ? (
        <input
          key="detail"
          type="text"
          value={detalhe}
          maxLength={120}
          autoFocus
          aria-label={u.otherPlaceholder}
          onChange={(evento) => setDetalhe(evento.target.value)}
          placeholder={u.otherPlaceholder}
          className="mt-3 w-full rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2 text-base text-[var(--text-primary)] outline-none focus:border-[var(--text-primary)]"
        />
      ) : null}

      <div className="mt-3.5 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-[10px] px-3 py-2 text-[13px] font-semibold text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
        >
          {u.dismiss}
        </button>
        <button
          type="submit"
          disabled={enviando || !escolha}
          className="rounded-[10px] bg-[var(--inverse-bg)] px-3.5 py-2 text-[13px] font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {u.send}
        </button>
      </div>
    </form>
  );
};

export default AcquisitionSurvey;
