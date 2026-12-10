import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { plainPrice } from '@/lib/trading-ui';
import { track } from '@/lib/analytics';

interface CopyPriceProps {
  /** Valor do preco; copia com as casas do texto da tela, sem milhar nem moeda. */
  value: number | null | undefined;
  /** Preco ja formatado para a tela. */
  text: string;
  className?: string;
  /** Qual preco e (entry, stop, tp1...): vai no evento price_copied, nunca o valor. */
  field?: string;
  /** 'icon': so o botao quadrado de copiar, visivel (Key levels do Analysis.dc.html); o preco fica ao lado como texto. */
  variant?: 'text' | 'icon';
}

const FEEDBACK_MS = 1400;

/**
 * Preco de plano que copia o numero da tela com um clique (ou Enter/Espaco).
 * Sem valor numerico valido, vira so texto.
 */
export function CopyPrice({ value, text, className = '', field = 'price', variant = 'text' }: CopyPriceProps) {
  const { t } = useLanguage();
  const r = t.analysis.result;
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return variant === 'icon' ? null : <span className={className}>{text}</span>;
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(plainPrice(value, text));
    } catch {
      return;
    }
    track('price_copied', { field });
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), FEEDBACK_MS);
  };

  return (
    <span className="relative inline-block">
      <button
        type="button"
        aria-label={`${r.copyPrice}: ${text}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void copy();
        }}
        className={variant === 'icon'
          ? `inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-md border border-[var(--border-subtle)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-1)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-secondary)] ${className}`
          : `cursor-pointer rounded-sm text-inherit tabular-nums transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-secondary)] ${className}`}
      >
        {variant === 'icon'
          ? (copied ? <Check key="done" className="h-3 w-3" aria-hidden="true" /> : <Copy key="copy" className="h-3 w-3" aria-hidden="true" />)
          : <span key="price">{text}</span>}
      </button>
      {copied ? (
        <span
          key="copied"
          role="status"
          className="pointer-events-none absolute bottom-full right-0 z-10 mb-1 whitespace-nowrap rounded border border-[var(--border-subtle)] bg-[var(--bg-overlay)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)]"
        >
          {r.copied}
        </span>
      ) : null}
    </span>
  );
}

interface PriceTemplateProps {
  /** Frase com marcadores como {price}; os demais marcadores ja devem estar trocados. */
  template: string;
  prices: Record<string, { value: number | null | undefined; text: string }>;
}

/** Monta uma frase da i18n trocando cada marcador de preco por um CopyPrice. */
export function PriceTemplate({ template, prices }: PriceTemplateProps) {
  const parts = template.split(/(\{\w+\})/);
  return (
    <>
      {parts.map((part, i) => {
        const hit = part.startsWith('{') ? prices[part.slice(1, -1)] : undefined;
        return hit
          ? <CopyPrice key={`p${i}`} value={hit.value} text={hit.text} field={part.slice(1, -1)} />
          : <span key={`t${i}`}>{part}</span>;
      })}
    </>
  );
}
