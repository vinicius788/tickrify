import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ChartCandle } from '@/lib/api';

/**
 * Grafico de candles do "Analisar pelo grafico" (02/12/2026). Canvas puro, sem
 * biblioteca (nada novo no lockfile). Arrastar move, roda do mouse ou pinca dao
 * zoom. `capture()` desenha a MESMA janela visivel numa imagem 1280x720 de fundo
 * claro, com ativo, tempo e eixo de precos legiveis: e essa imagem que vai pelo
 * envio de sempre, como um print. O motor nao sabe a diferenca.
 */
export type CandleChartHandle = { capture: () => Promise<Blob | null> };

type Palette = { bg: string; grid: string; text: string; muted: string; up: string; down: string; last: string };

const MIN_VISIBLE = 20;
const AXIS_W = 72;
const TIME_H = 24;
const TOP = 36;

/** Paleta da imagem que vai ao motor: fixa e clara, igual em qualquer tema da tela. */
const EXPORT_PALETTE: Palette = { bg: '#ffffff', grid: '#eef0f3', text: '#131722', muted: '#6a7280', up: '#089981', down: '#f23645', last: '#2962ff' };

function cssPalette(el: HTMLElement): Palette {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    bg: v('--bg-solid', '#0b0e11'),
    grid: v('--border-subtle', 'rgba(255,255,255,0.06)'),
    text: v('--text-primary', '#e6e8eb'),
    muted: v('--text-secondary', '#8a9099'),
    up: v('--signal-buy', '#00c27a'),
    down: v('--signal-sell', '#ff4444'),
    last: v('--text-primary', '#e6e8eb'),
  };
}

export function priceDecimals(price: number): number {
  if (price >= 1000) return 2;
  if (price >= 10) return 3;
  if (price >= 1) return 4;
  if (price >= 0.01) return 5;
  return 8;
}

/** Passo "redondo" do eixo de precos (1, 2 ou 5 x 10^n) para ~6 linhas. */
export function niceStep(range: number, lines = 6): number {
  if (!(range > 0)) return 1;
  const raw = range / lines;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / pow;
  return (unit < 1.5 ? 1 : unit < 3.5 ? 2 : unit < 7.5 ? 5 : 10) * pow;
}

function timeLabel(ms: number, timeframe: string): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (timeframe === '1h' || timeframe === '4h') return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:00`;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function draw(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  candles: ChartCandle[],
  view: { visible: number; offset: number },
  p: Palette,
  title: string,
  timeframe: string,
) {
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, w, h);
  const end = Math.max(0, candles.length - view.offset);
  const start = Math.max(0, end - view.visible);
  const slice = candles.slice(start, end);
  const plotW = w - AXIS_W;
  const plotH = h - TIME_H - TOP;
  ctx.font = '600 15px Geist, system-ui, sans-serif';
  ctx.fillStyle = p.text;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(title, 12, 18);
  if (slice.length === 0) return;
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of slice) {
    lo = Math.min(lo, c[3]);
    hi = Math.max(hi, c[2]);
  }
  const pad = (hi - lo) * 0.06 || hi * 0.001 || 1;
  lo -= pad;
  hi += pad;
  const y = (price: number) => TOP + ((hi - price) / (hi - lo)) * plotH;
  const decimals = priceDecimals(hi);

  // Linhas e eixo de precos (a IA le o eixo digito a digito: numeros grandes e nitidos).
  const step = niceStep(hi - lo);
  // O numero do eixo que cairia embaixo da etiqueta do ultimo preco some: dois numeros
  // sobrepostos confundem quem le o eixo (a IA inclusive).
  const lastY = y(slice[slice.length - 1][4]);
  ctx.font = '12px Geist, system-ui, sans-serif';
  ctx.lineWidth = 1;
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    const yy = Math.round(y(v)) + 0.5;
    ctx.strokeStyle = p.grid;
    ctx.beginPath();
    ctx.moveTo(0, yy);
    ctx.lineTo(plotW, yy);
    ctx.stroke();
    if (Math.abs(yy - lastY) < 18) continue;
    ctx.fillStyle = p.muted;
    ctx.textAlign = 'left';
    ctx.fillText(v.toFixed(decimals), plotW + 8, yy);
  }

  // Candles: o espaco de cada um vem da janela visivel, nao do total.
  const slot = plotW / view.visible;
  const body = Math.max(1, slot * 0.68);
  const x0 = plotW - slice.length * slot;
  slice.forEach((c, i) => {
    const [, o, hh, l, cl] = c;
    const cx = x0 + i * slot + slot / 2;
    const color = cl >= o ? p.up : p.down;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(Math.round(cx) + 0.5, y(hh));
    ctx.lineTo(Math.round(cx) + 0.5, y(l));
    ctx.stroke();
    const top = y(Math.max(o, cl));
    const bh = Math.max(1, Math.abs(y(o) - y(cl)));
    ctx.fillRect(cx - body / 2, top, body, bh);
  });

  // Ultimo preco: linha tracejada e etiqueta no eixo.
  const last = slice[slice.length - 1][4];
  const ly = Math.round(y(last)) + 0.5;
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = p.last;
  ctx.beginPath();
  ctx.moveTo(0, ly);
  ctx.lineTo(plotW, ly);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = p.last;
  ctx.fillRect(plotW + 2, ly - 10, AXIS_W - 4, 20);
  ctx.fillStyle = p.bg;
  ctx.font = '600 12px Geist, system-ui, sans-serif';
  ctx.fillText(last.toFixed(decimals), plotW + 8, ly);

  // Eixo do tempo: ~6 marcas.
  ctx.font = '11px Geist, system-ui, sans-serif';
  ctx.fillStyle = p.muted;
  ctx.textAlign = 'center';
  const every = Math.max(1, Math.round(slice.length / 6));
  for (let i = every - 1; i < slice.length; i += every) {
    ctx.fillText(timeLabel(slice[i][0], timeframe), x0 + i * slot + slot / 2, h - TIME_H / 2);
  }
}

const CandleChart = forwardRef<CandleChartHandle, { candles: ChartCandle[]; symbol: string; timeframe: string; height?: number }>(
  ({ candles, symbol, timeframe, height = 360 }, ref) => {
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [width, setWidth] = useState(0);
    const [view, setView] = useState({ visible: 80, offset: 0 });
    const pointers = useRef(new Map<number, number>());
    const drag = useRef<{ x: number; offset: number; pinch: number | null; visible: number } | null>(null);
    const title = `${symbol} · ${timeframe}`;

    const clamp = useCallback(
      (next: { visible: number; offset: number }) => {
        const visible = Math.min(Math.max(MIN_VISIBLE, Math.round(next.visible)), Math.max(MIN_VISIBLE, candles.length));
        const offset = Math.min(Math.max(0, Math.round(next.offset)), Math.max(0, candles.length - MIN_VISIBLE));
        return { visible, offset };
      },
      [candles.length],
    );

    useEffect(() => {
      const el = wrapRef.current;
      if (!el) return;
      const measure = () => setWidth(Math.floor(el.clientWidth) || 640);
      measure();
      // Navegador sem ResizeObserver (antigo, ou o jsdom dos testes): basta o resize da janela.
      if (typeof ResizeObserver === 'undefined') {
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
      }
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    // Ativo ou tempo novo: volta para a ponta direita com a janela padrao.
    useEffect(() => setView((v) => clamp({ visible: v.visible, offset: 0 })), [symbol, timeframe, clamp]);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas || width <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(ctx, width, height, candles, view, cssPalette(canvas), title, timeframe);
    }, [candles, view, width, height, title, timeframe]);

    useImperativeHandle(
      ref,
      () => ({
        capture: () =>
          new Promise<Blob | null>((resolve) => {
            const out = document.createElement('canvas');
            out.width = 1280;
            out.height = 720;
            const ctx = out.getContext('2d');
            if (!ctx) return resolve(null);
            draw(ctx, 1280, 720, candles, view, EXPORT_PALETTE, `${title} · Tickrify`, timeframe);
            out.toBlob((blob) => resolve(blob), 'image/png');
          }),
      }),
      [candles, view, title, timeframe],
    );

    const slot = () => (width - AXIS_W) / view.visible || 1;
    const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      pointers.current.set(e.pointerId, e.clientX);
      const xs = [...pointers.current.values()];
      drag.current = { x: e.clientX, offset: view.offset, pinch: xs.length === 2 ? Math.abs(xs[0] - xs[1]) : null, visible: view.visible };
    };
    const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!drag.current || !pointers.current.has(e.pointerId)) return;
      pointers.current.set(e.pointerId, e.clientX);
      const xs = [...pointers.current.values()];
      if (xs.length === 2 && drag.current.pinch) {
        const dist = Math.abs(xs[0] - xs[1]) || 1;
        setView(clamp({ visible: drag.current.visible * (drag.current.pinch / dist), offset: view.offset }));
        return;
      }
      setView(clamp({ visible: view.visible, offset: drag.current.offset + (e.clientX - drag.current.x) / slot() }));
    };
    const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
      pointers.current.delete(e.pointerId);
      drag.current = null;
    };
    const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
      setView(clamp({ visible: view.visible * (e.deltaY > 0 ? 1.12 : 0.89), offset: view.offset }));
    };

    return (
      <div ref={wrapRef} className="w-full overflow-hidden rounded-xl border border-[var(--border-subtle)]">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={title}
          data-testid="candle-chart"
          style={{ width: '100%', height, touchAction: 'none', display: 'block' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
        />
      </div>
    );
  },
);
CandleChart.displayName = 'CandleChart';

export default CandleChart;
