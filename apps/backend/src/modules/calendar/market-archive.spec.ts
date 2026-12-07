import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ARCHIVE_RULES,
  UPSERT_EVENT_SQL,
  archiveCalendar,
  gdeltUrl,
  parseGdelt,
  parseVerdicts,
  readCalendarWeek,
  resetMarketArchiveForTest,
  runMarketArchiveVolta,
  type ArchiveDeps,
} from './market-archive';
import type { CalendarQueryResult, EconomicEvent } from './calendar.service';

const NOW = new Date('2026-12-07T15:20:30Z');
const REF_MS = Math.floor(NOW.getTime() / 60_000) * 60_000 - 7 * 24 * 3_600_000;
const minutesFromRef = (iso: string) => Math.round((new Date(iso).getTime() - REF_MS) / 60_000);

const usdCpi: EconomicEvent = {
  title: 'CPI m/m', country: 'USD', date: '2026-12-10T08:30:00-05:00', time: '', impact: 'High',
  forecast: '0.3%', previous: '0.2%', minutesUntil: minutesFromRef('2026-12-10T13:30:00Z'),
};
const eurEvent: EconomicEvent = {
  title: 'ECB Press Conference', country: 'EUR', date: '', time: '', impact: 'High', minutesUntil: minutesFromRef('2026-12-11T13:45:00Z'),
};

/** Calendario falso: todo par com USD devolve o mesmo CPI (como o servico real). */
function fakeCalendar(degraded = false) {
  const calls: { symbol: string; ref: Date; window: number }[] = [];
  return {
    calls,
    getEventsForSymbol: async (symbol: string, ref: Date = new Date(), window = 24): Promise<CalendarQueryResult> => {
      calls.push({ symbol, ref, window });
      const events = [usdCpi, ...(symbol.includes('EUR') ? [eurEvent] : [])];
      return { events, degraded };
    },
  };
}

function gdeltBody(titles: string[]) {
  return JSON.stringify({
    articles: titles.map((title, i) => ({
      url: `https://news.example.com/${i}`, title, seendate: '20261207T150000Z', domain: 'news.example.com', language: 'English',
    })),
  });
}

const response = (status: number, body: string) =>
  ({ ok: status >= 200 && status < 300, status, text: async () => body, json: async () => JSON.parse(body) }) as unknown as Response;

/** Banco falso: guarda SQL e parametros; a reserva da hora e o gasto do dia sao configuraveis. */
function fakeDb(opts: { claimed?: number; spent?: number; failOn?: RegExp } = {}) {
  const exec: { sql: string; params: unknown[] }[] = [];
  return {
    exec,
    $executeRawUnsafe: jest.fn(async (sql: string, ...params: unknown[]) => {
      if (opts.failOn?.test(sql)) throw new Error('db down');
      exec.push({ sql, params });
      if (/VALUES \(\$1, 'crypto', 'pending'\)/.test(sql)) return opts.claimed ?? 3;
      return 1;
    }),
    $queryRawUnsafe: jest.fn(async () => [{ spent: opts.spent ?? 0 }]),
  };
}

function deps({ db, ...over }: Partial<Omit<ArchiveDeps, 'db'>> & { db: ReturnType<typeof fakeDb> }): ArchiveDeps & { log: jest.Mock } {
  return {
    db: db as unknown as ArchiveDeps['db'],
    calendar: fakeCalendar(),
    fetch: jest.fn(async (_url: string, _init?: RequestInit) => response(200, '{}')),
    now: () => NOW,
    sleep: async () => undefined,
    anthropicKey: '',
    log: jest.fn(),
    ...over,
  } as ArchiveDeps & { log: jest.Mock };
}

const savedRows = (db: ReturnType<typeof fakeDb>) =>
  db.exec.filter((e) => e.sql.includes('UPDATE "tickrify"."MarketBriefing"')).map((e) => ({
    assetClass: e.params[1], risk: e.params[2], reason: e.params[3], summary: e.params[4], headlines: JSON.parse(String(e.params[5])), model: e.params[6], costUsd: e.params[7],
  }));

beforeEach(() => resetMarketArchiveForTest());

describe('arquivo do calendario', () => {
  it('le so pelo metodo publico, cobre a semana e nao repete o mesmo evento de varios pares', async () => {
    const cal = fakeCalendar();
    const { events } = await readCalendarWeek(cal, NOW);
    expect(cal.calls.length).toBe(7);
    expect(cal.calls.every((c) => c.window === 14 * 24 && c.ref.getTime() === REF_MS)).toBe(true);
    expect(events).toHaveLength(2);
    const cpi = events.find((e) => e.currency === 'USD')!;
    expect(cpi.eventAt.toISOString()).toBe('2026-12-10T13:30:00.000Z');
    expect(cpi).toMatchObject({ title: 'CPI m/m', impact: 'High', forecast: '0.3%', previous: '0.2%' });
    expect(events.find((e) => e.currency === 'EUR')).toMatchObject({ forecast: null, previous: null });
  });

  it('grava com chave moeda + titulo + horario e ON CONFLICT (sem duplicar entre voltas)', async () => {
    const db = fakeDb();
    const result = await archiveCalendar(db as any, fakeCalendar(), NOW);
    expect(result.events).toBe(2);
    expect(UPSERT_EVENT_SQL).toContain('ON CONFLICT ("currency", "title", "eventAt") DO UPDATE');
    expect(db.exec.map((e) => e.params.slice(0, 3).map(String))).toEqual([
      ['USD', 'CPI m/m', new Date('2026-12-10T13:30:00Z').toString()],
      ['EUR', 'ECB Press Conference', new Date('2026-12-11T13:45:00Z').toString()],
    ]);
  });
});

describe('manchetes do GDELT', () => {
  it('pede a ultima hora, em ingles, em ordem de data', () => {
    const url = new URL(gdeltUrl('crypto'));
    expect(url.origin + url.pathname).toBe('https://api.gdeltproject.org/api/v2/doc/doc');
    expect(url.searchParams.get('timespan')).toBe('60min');
    expect(url.searchParams.get('query')).toContain('sourcelang:english');
    expect(url.searchParams.get('sort')).toBe('datedesc');
  });

  it('tira repetidas, corta em 5 e recusa corpo que nao e JSON (aviso de limite)', () => {
    const r = parseGdelt(gdeltBody(['A', 'a', 'B', 'C', 'D', 'E', 'F']));
    expect('headlines' in r && r.headlines.map((h) => h.title)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect('headlines' in r && r.headlines[0]).toEqual({ title: 'A', source: 'news.example.com', url: 'https://news.example.com/0', seenAt: '2026-12-07T15:00:00.000Z' });
    expect(parseGdelt('Please limit requests to one every 5 seconds')).toEqual({ error: 'gdelt_bad_response' });
    expect(parseGdelt('{}')).toEqual({ headlines: [] });
  });

  it('so aceita classe pedida, risco do enum e resumo nao vazio', () => {
    const text = 'x {"classes":[{"class":"crypto","risk":"high","summary":"Exchange hack."},{"class":"usd_gold","risk":"low","summary":"Calm."},{"class":"us_equities","risk":"extreme","summary":"?"}]}';
    expect(parseVerdicts(text, ['crypto', 'us_equities'])).toEqual({ crypto: { risk: 'high', summary: 'Exchange hack.' } });
    expect(parseVerdicts('nada', ['crypto'])).toBeNull();
  });
});

describe('volta do boletim', () => {
  it('sem manchete = risco null com motivo, nunca "normal", e o modelo nem e chamado', async () => {
    const db = fakeDb();
    const fetch = jest.fn(async (_url: string, _init?: RequestInit) => response(200, '{}'));
    const d = deps({ db, fetch, anthropicKey: 'sk-test' });
    const out = await runMarketArchiveVolta(d);
    expect(out.ran).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls.every(([url]) => String(url).startsWith('https://api.gdeltproject.org/'))).toBe(true);
    expect(savedRows(db).map((r) => [r.assetClass, r.risk, r.reason])).toEqual([
      ['crypto', null, 'no_headlines'],
      ['us_equities', null, 'no_headlines'],
      ['usd_gold', null, 'no_headlines'],
    ]);
  });

  it('classifica so as classes com manchete, numa chamada, e grava o custo dividido', async () => {
    const db = fakeDb();
    const fetch = jest.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes('anthropic')) {
        return response(200, JSON.stringify({
          content: [{ type: 'text', text: '{"classes":[{"class":"crypto","risk":"high","summary":"Exchange hacked."},{"class":"usd_gold","risk":"low","summary":"Dollar flat."}]}' }],
          usage: { input_tokens: 1000, output_tokens: 200 },
        }));
      }
      return response(200, url.includes('nasdaq') ? '{}' : gdeltBody(['Big news']));
    });
    const sleep = jest.fn(async () => undefined);
    const out = await runMarketArchiveVolta(deps({ db, fetch, sleep, anthropicKey: 'sk-test' }));
    const modelCalls = fetch.mock.calls.filter(([url]) => String(url).includes('anthropic'));
    expect(modelCalls).toHaveLength(1);
    const body = JSON.parse(String((modelCalls[0][1] as RequestInit).body));
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.max_tokens).toBe(ARCHIVE_RULES.maxOutputTokens);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.messages[0].content).toContain('class crypto');
    expect(body.messages[0].content).not.toContain('us_equities');
    expect(sleep).toHaveBeenCalledWith(ARCHIVE_RULES.gdeltSpacingMs);
    expect(out.costUsd).toBeCloseTo((1000 * 0.1 + 200 * 0.5) / 1e6, 12);
    const rows = savedRows(db);
    expect(rows.map((r) => [r.assetClass, r.risk, r.reason])).toEqual([
      ['crypto', 'high', null],
      ['us_equities', null, 'no_headlines'],
      ['usd_gold', 'low', null],
    ]);
    expect(rows[0].costUsd).toBeCloseTo(out.costUsd / 2, 12);
    expect(rows[0].headlines[0].title).toBe('Big news');
  });

  it('teto de custo do dia: corta a chamada e grava cost_cap, manchetes guardadas', async () => {
    const db = fakeDb({ spent: ARCHIVE_RULES.dailyCostCapUsd - ARCHIVE_RULES.worstCallUsd / 2 });
    const fetch = jest.fn(async (_url: string, _init?: RequestInit) => response(200, gdeltBody(['Headline'])));
    const d = deps({ db, fetch, anthropicKey: 'sk-test' });
    await runMarketArchiveVolta(d);
    expect(fetch.mock.calls.some(([url]) => String(url).includes('anthropic'))).toBe(false);
    expect(savedRows(db).every((r) => r.risk === null && r.reason === 'cost_cap' && r.headlines.length === 1)).toBe(true);
    expect(d.log.mock.calls.some(([, m]) => /\[briefing\] volta: .*custo=US\$ 0\.000000/.test(m))).toBe(true);
  });

  it('sem chave da Anthropic: risco null no_model_key', async () => {
    const db = fakeDb();
    await runMarketArchiveVolta(deps({ db, fetch: jest.fn(async (_url: string, _init?: RequestInit) => response(200, gdeltBody(['H']))) }));
    expect(savedRows(db).map((r) => r.reason)).toEqual(['no_model_key', 'no_model_key', 'no_model_key']);
  });

  it('erro contido: GDELT 429, rede caindo, modelo fora e banco fora nunca lancam', async () => {
    const db = fakeDb();
    const fetch = jest.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes('anthropic')) throw new Error('socket hang up');
      if (url.includes('bitcoin')) return response(429, 'Please limit requests');
      if (url.includes('nasdaq')) throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
      return response(200, gdeltBody(['H']));
    });
    const calendar = { getEventsForSymbol: jest.fn(async () => { throw new Error('ff down'); }) };
    const d = deps({ db, fetch, calendar, anthropicKey: 'sk-test' });
    const out = await runMarketArchiveVolta(d);
    expect(out.events).toBeNull();
    expect(savedRows(db).map((r) => [r.assetClass, r.risk, r.reason])).toEqual([
      ['crypto', null, 'gdelt_http_429'],
      ['us_equities', null, 'gdelt_timeout'],
      ['usd_gold', null, 'model_network'],
    ]);
    expect(d.log.mock.calls.some(([level, m]) => level === 'warn' && m.includes('arquivo do calendario falhou'))).toBe(true);

    const broken = fakeDb({ failOn: /CREATE TABLE/ });
    resetMarketArchiveForTest();
    const d2 = deps({ db: broken });
    await expect(runMarketArchiveVolta(d2)).resolves.toMatchObject({ ran: false });
    expect(d2.log).toHaveBeenCalledWith('warn', expect.stringContaining('[briefing] volta falhou'));
  });

  it('a hora ja reservada por outra instancia nao roda de novo', async () => {
    const db = fakeDb({ claimed: 0 });
    const fetch = jest.fn();
    const out = await runMarketArchiveVolta(deps({ db, fetch: fetch as any }));
    expect(out.ran).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('isolamento do motor', () => {
  it('o arquivo nao importa nada do motor, dos leitores, dos prompts nem do worker de analise', () => {
    const src = readFileSync(join(__dirname, 'market-archive.ts'), 'utf8');
    const imports = [...src.matchAll(/^import[^;]*from '([^']+)';/gm)].map((m) => m[1]);
    expect(imports.sort()).toEqual(['../ai/model-cost', './calendar.service', '@prisma/client'].sort());
    // model-cost.ts e so a tabela de preco: sem import nenhum.
    const cost = readFileSync(join(__dirname, '../ai/model-cost.ts'), 'utf8');
    expect(cost).not.toMatch(/^import /m);
  });

  it('nenhum arquivo do caminho de analise importa o arquivo (a analise nao le)', () => {
    const root = join(__dirname, '../..');
    const files = [
      'modules/ai/ai.adapter.ts', 'modules/ai/ai.service.ts', 'modules/ai/vision-model.ts', 'modules/ai/engine-contract.ts',
      'common/utils/signal-decision.ts', 'common/utils/entry-engine.ts', 'common/utils/plan-engine.ts', 'modules/calendar/calendar.service.ts',
    ];
    for (const f of files) expect(readFileSync(join(root, f), 'utf8')).not.toContain('market-archive');
  });
});
