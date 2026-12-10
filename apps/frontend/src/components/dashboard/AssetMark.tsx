import { useState } from 'react';
import { assetMark } from '@/lib/asset-symbol';

/**
 * Simbolo do ativo nas linhas (My Trades, Vigiando, inicio): o mesmo do card de
 * compartilhar (`lib/asset-symbol.ts`). Decorativo: o nome do ativo segue ao lado.
 */
export default function AssetMark({ symbol, size = 20 }: { symbol: string | null | undefined; size?: number }) {
  const mark = assetMark(symbol ?? '');
  const [failed, setFailed] = useState(false);
  const circle = 'block shrink-0 overflow-hidden rounded-full bg-[var(--fill-2)] object-cover';

  if (mark.kind === 'initials' || failed) {
    const text = mark.kind === 'initials' ? mark.text : String(symbol ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
    return (
      <span
        aria-hidden="true"
        data-testid="asset-mark"
        className="grid shrink-0 place-items-center rounded-full bg-[var(--fill-2)] font-semibold text-[var(--text-secondary)]"
        style={{ width: size, height: size, fontSize: Math.max(7, Math.round(size * 0.34)) }}
      >
        {text}
      </span>
    );
  }

  if (mark.kind === 'pair') {
    const d = Math.round(size * 0.86);
    return (
      <span aria-hidden="true" data-testid="asset-mark" className="relative block shrink-0" style={{ width: Math.round(d * 1.6), height: size }}>
        <img src={mark.icons[0]} alt="" onError={() => setFailed(true)} className={`${circle} absolute left-0`} style={{ width: d, height: d, top: (size - d) / 2 }} />
        <img
          src={mark.icons[1]}
          alt=""
          onError={() => setFailed(true)}
          className={`${circle} absolute right-0 ring-[1.5px] ring-[var(--bg-card)]`}
          style={{ width: d, height: d, top: (size - d) / 2 }}
        />
      </span>
    );
  }

  return <img src={mark.icons[0]} alt="" aria-hidden="true" data-testid="asset-mark" onError={() => setFailed(true)} className={circle} style={{ width: size, height: size }} />;
}
