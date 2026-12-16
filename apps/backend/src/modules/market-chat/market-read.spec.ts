import {
  atrSeries,
  closedBars,
  evaluate,
  nearestLevels,
  overview,
  positionSize,
  roundStep,
  startOfUtcWeek,
  swingKind,
  swings,
  trend,
  volatilityRegime,
  type Bar,
} from './market-read';

const H = 3_600_000;
const D = 24 * H;
/** Serie fixa: preco linear com oscilacao de 4 velas; high/low = close +- 1. */
function series(n: number, stepMs: number, start: number, from: number, slope: number): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const c = from + slope * i + (i % 4 === 0 ? 3 : i % 4 === 2 ? -3 : 0);
    return [start + i * stepMs, c - slope, c + 1, c - 1, c] as Bar;
  });
}

const NOW = Date.UTC(2026, 11, 16, 15, 7); // quarta 16/12/2026 15:07 UTC

describe('market-read', () => {
  it('ATR(14) por media simples do true range', () => {
    const bars: Bar[] = Array.from({ length: 20 }, (_, i) => [i, 10, 12, 8, 10] as Bar);
    const s = atrSeries(bars);
    expect(s[13]).toBeNull();
    expect(s[14]).toBe(4);
    expect(s[19]).toBe(4);
  });

  it('tendencia: alta, baixa, lateral e velas insuficientes', () => {
    expect(trend(series(260, H, 0, 100, 1)).direcao).toBe('alta');
    expect(trend(series(260, H, 0, 1000, -1)).direcao).toBe('baixa');
    expect(trend(series(260, H, 0, 100, 0)).direcao).toBe('lateral');
    const short = trend(series(100, H, 0, 100, 1));
    expect(short).toEqual({ direcao: 'lateral', preco_vs_mm200_pct: null, inclinacao_mm50_pct: null, motivo: 'velas_insuficientes' });
    const up = trend(series(260, H, 0, 100, 1));
    // ultimo close 100+259 = 359 (i%4==3); MM200 das ultimas 200 = 100 + media(60..259) + media da oscilacao
    expect(up.preco_vs_mm200_pct).toBeGreaterThan(0);
  });

  it('so velas fechadas entram', () => {
    const bars = series(5, H, NOW - 4.5 * H, 100, 1);
    expect(closedBars(bars, '1h', NOW)).toHaveLength(4);
  });

  it('numeros redondos e swings', () => {
    expect(roundStep(2300)).toBe(2000);
    expect(roundStep(0.0071)).toBe(0.005);
    expect(roundStep(140)).toBe(100);
    const bars: Bar[] = [10, 11, 15, 11, 10, 9, 5, 9, 10].map((c, i) => [i, c, c, c, c] as Bar);
    expect(swings(bars)).toEqual({ altas: [15], baixas: [5] });
  });

  it('semana comeca na segunda UTC', () => {
    expect(new Date(startOfUtcWeek(NOW)).toISOString()).toBe('2026-12-14T00:00:00.000Z');
  });

  it('niveis mais proximos com distancia em % e ATR, sem repetir', () => {
    const lv = nearestLevels(
      [
        { tipo: 'a', preco: 105 },
        { tipo: 'b', preco: 90 },
        { tipo: 'c', preco: 105 },
        { tipo: 'd', preco: 99 },
        { tipo: 'e', preco: 130 },
        { tipo: 'f', preco: 111 },
      ],
      100,
      2,
    );
    expect(lv.map((l) => l.tipo)).toEqual(['d', 'a', 'b', 'f']);
    expect(lv[1]).toEqual({ tipo: 'a', preco: 105, lado: 'acima', dist_pct: 5, dist_atr: 2.5 });
    expect(lv[0].lado).toBe('abaixo');
  });

  it('regime de volatilidade pelo ATR do 1d contra a media de 20 dias', () => {
    const calm: Bar[] = Array.from({ length: 40 }, (_, i) => [i * D, 100, 101, 99, 100] as Bar);
    expect(volatilityRegime(calm, 100).regime).toBe('normal');
    const wild = calm.concat(Array.from({ length: 14 }, (_, i) => [(40 + i) * D, 100, 110, 90, 100] as Bar));
    const r = volatilityRegime(wild, 100);
    expect(r.regime).toBe('alta');
    expect(r.atr_1d).toBe(20);
  });

  it('visao geral: hoje, semana, mes e tendencias', () => {
    const m15 = series(61, 15 * 60_000, Date.UTC(2026, 11, 16), 100, 0.1);
    const h4 = series(300, 4 * H, NOW - 300 * 4 * H, 50, 0.2);
    const d1 = series(300, D, Date.UTC(2026, 11, 16) - 299 * D, 20, 0.3);
    const w1 = series(250, 7 * D, startOfUtcWeek(NOW) - 249 * 7 * D, 10, 0.4);
    const o = overview('BTCUSDT', { m15, h4, d1, w1, nowMs: NOW });
    expect(o.preco).toBe(m15[60][4]);
    expect(o.hoje?.abertura).toBe(m15[0][1]);
    expect(o.tendencia['4h'].direcao).toBe('alta');
    expect(o.tendencia['1w'].direcao).toBe('alta');
    expect(o.mes).not.toBeNull();
    expect(o.hora_utc).toBe('2026-12-16 15:07');
  });

  it('avaliacao: 4 niveis, faixa do dia e tempo grafico', () => {
    const m15 = series(61, 15 * 60_000, Date.UTC(2026, 11, 16), 100, 0.1);
    const tf = series(300, H, NOW - 299 * H, 80, 0.07);
    const d1 = series(60, D, Date.UTC(2026, 11, 16) - 59 * D, 90, 0.2);
    const w1 = series(20, 7 * D, startOfUtcWeek(NOW) - 19 * 7 * D, 90, 0.5);
    const e = evaluate('ETHUSDT', '1h', { tf, m15, d1, w1, nowMs: NOW });
    expect(e.tempo_grafico).toBe('1h');
    expect(e.niveis).toHaveLength(4);
    for (const l of e.niveis) expect(l.dist_pct).toBeCloseTo(((l.preco - e.preco) / e.preco) * 100, 1);
    expect(e.faixa_do_dia?.posicao_pct).toBeGreaterThanOrEqual(0);
    expect(e.faixa_do_dia?.posicao_pct).toBeLessThanOrEqual(100);
  });

  it('lote: risco fixo da conta entre entrada e stop', () => {
    expect(positionSize('BTCUSDT', 100000, 98000, 10000, 1)).toEqual({
      ativo: 'BTCUSDT',
      entrada: 100000,
      stop: 98000,
      conta: 10000,
      risco_pct: 1,
      risco_valor: 100,
      distancia_stop_pct: 2,
      quantidade: 0.05,
      valor_posicao: 5000,
      alavancagem_necessaria: 0.5,
    });
    expect(positionSize('X', 1, 1, 100, 1)).toEqual({ erro: 'entrada_igual_ao_stop' });
    expect(positionSize('X', 1, 0.9, 100, 0)).toEqual({ erro: 'valores_invalidos' });
  });

  it('topo abaixo do preco vira antigo topo (suporte); fundo acima vira antigo fundo (resistencia)', () => {
    expect(swingKind('topo', 99, 100)).toBe('antigo_topo');
    expect(swingKind('topo', 101, 100)).toBe('topo_recente');
    expect(swingKind('fundo', 101, 100)).toBe('antigo_fundo');
    expect(swingKind('fundo', 99, 100)).toBe('fundo_recente');
  });
});
