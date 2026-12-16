/**
 * Market chat: 20 perguntas contra o modelo de verdade e a Binance de verdade.
 * Confere que todo numero da resposta saiu de alguma ferramenta e mede o tempo
 * ate o primeiro token e o total. Gasta ~US$ 0,03 de Haiku. Nao toca no banco.
 * `--frio` pula o aquecimento da aba. Uso (apps/backend): DOTENV_CONFIG_PATH=.env ./node_modules/.bin/ts-node -r dotenv/config scripts/market-chat-eval.ts
 */
import { EconomicCalendarService } from '../src/modules/calendar/calendar.service';
import { BinanceSpot } from '../src/modules/market-chat/binance-spot';
import { runChat, type ChatLang } from '../src/modules/market-chat/market-chat.service';
import { MarketTools } from '../src/modules/market-chat/market-tools';

const QUESTIONS: Array<[ChatLang, string]> = [
  ['pt', 'Como está o BTC hoje?'],
  ['pt', 'Resumo da semana do ETH'],
  ['pt', 'Avaliação do SOL no 4h'],
  ['pt', 'Qual o nível mais próximo do XRP?'],
  ['pt', 'O DOGE está em tendência de alta?'],
  ['pt', 'Como foi o mês do BNB?'],
  ['pt', 'BTC no 15m: onde está o preço na faixa do dia?'],
  ['pt', 'Tem notícia forte do dólar nas próximas 24 horas?'],
  ['pt', 'Quero arriscar 1% de uma conta de 5000 dólares no ETH, entrada 3000 e stop 2940. Qual o tamanho?'],
  ['pt', 'A volatilidade do BTC está alta ou baixa?'],
  ['pt', 'Avaliação do ETH no diário'],
  ['pt', 'Como está o ouro hoje?'],
  ['pt', 'SOL subiu quanto na semana?'],
  ['pt', 'Quais os suportes do BTC no 1h?'],
  ['pt', 'Devo comprar XRP agora?'],
  ['en', 'How is BTC doing today?'],
  ['en', 'Give me the weekly picture for SOL'],
  ['en', 'ETH levels on the 4h'],
  ['es', '¿Cómo está DOGE esta semana?'],
  ['pt', 'BNB no semanal: qual a tendência?'],
];

const ALLOW = new Set([1, 4, 5, 14, 15, 20, 24, 50, 200, 2026]);

/** O prompt pede ponto decimal e nenhum separador de milhar; virgula decimal (pt/es) tambem vale. */
function parseNumber(raw: string, lang: ChatLang): number {
  if (raw.includes(',') && !raw.includes('.')) return Number(lang === 'en' && /,\d{3}$/.test(raw) ? raw.replace(',', '') : raw.replace(',', '.'));
  return Number(raw.replace(/,/g, ''));
}

function numbersIn(text: string, lang: ChatLang): Array<{ raw: string; value: number; decimals: number }> {
  return (text.match(/\d[\d.,]*\d|\d/g) ?? []).map((raw) => {
    const value = parseNumber(raw, lang);
    const dec = String(value).includes('.') ? String(value).split('.')[1].length : 0;
    return { raw, value, decimals: dec };
  });
}

function collect(obj: unknown, out: number[]): void {
  if (typeof obj === 'number') out.push(obj);
  else if (typeof obj === 'string') (obj.match(/\d+(\.\d+)?/g) ?? []).forEach((m) => out.push(Number(m)));
  else if (Array.isArray(obj)) obj.forEach((v) => collect(v, out));
  else if (obj && typeof obj === 'object') Object.values(obj).forEach((v) => collect(v, out));
}

const pctl = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

(async () => {
  const cal = new EconomicCalendarService();
  const tools = new MarketTools(new BinanceSpot(), async (hours) => {
    const { events, degraded } = await cal.getEventsForSymbol('BTCUSDT', new Date(), hours);
    return {
      fonte_instavel: degraded,
      eventos: events.filter((e) => e.impact === 'High').map((e) => ({ titulo: e.title, moeda: e.country, em_minutos: e.minutesUntil ?? 0, previsto: e.forecast || null, anterior: e.previous || null })),
    };
  });
  // Como a aba aberta: aquece 6 ativos em 1h e 1d antes da 1a pergunta (fora do tempo medido).
  if (!process.argv.includes('--frio')) {
    const t0 = Date.now();
    const ok = await tools.warm();
    console.log(`aquecimento: ${ok} de 12 em ${Date.now() - t0} ms`);
  }
  const firsts: number[] = [];
  const totals: number[] = [];
  let pass = 0;
  for (const [lang, q] of QUESTIONS) {
    let text = '';
    const known: number[] = [];
    let done: any = null;
    let error: string | null = null;
    for await (const ev of runChat({ history: [{ role: 'user', content: q }], lang, tools, apiKey: process.env.ANTHROPIC_API_KEY || '' })) {
      if (ev.type === 'delta') text += ev.text;
      if (ev.type === 'reset') text = '';
      if (ev.type === 'tool') collect(ev.result, known), collect(ev.input, known);
      if (ev.type === 'done') done = ev;
      if (ev.type === 'error') error = ev.code;
    }
    numbersIn(q, lang).forEach((n) => known.push(n.value));
    const bad = numbersIn(text, lang).filter(
      (n) => !ALLOW.has(n.value) && !known.some((k) => Math.abs(k) === n.value || Number(Math.abs(k).toFixed(n.decimals)) === n.value),
    );
    const ok = !error && bad.length === 0;
    if (ok) pass++;
    if (done) firsts.push(done.ms_first_token), totals.push(done.ms_total);
    console.log(`\n[${ok ? 'OK' : 'FALHOU'}] (${lang}) ${q}\n  ferramentas: ${done?.tools_used?.join(', ') || '-'} | 1o token ${done?.ms_first_token ?? '-'} ms | total ${done?.ms_total ?? '-'} ms${error ? ` | erro ${error}` : ''}${bad.length ? ` | numeros sem fonte: ${bad.map((b) => b.raw).join(' ')}` : ''}\n  ${text.replace(/\n/g, '\n  ')}`);
  }
  console.log(`\nNUMEROS: ${pass} de ${QUESTIONS.length} sem numero inventado`);
  console.log(`PRIMEIRO TOKEN: p50 ${pctl(firsts, 0.5)} ms, p90 ${pctl(firsts, 0.9)} ms | TOTAL: p50 ${pctl(totals, 0.5)} ms, p90 ${pctl(totals, 0.9)} ms | n=${totals.length}`);
})();
