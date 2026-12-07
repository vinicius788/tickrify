import { CLASSE_ATIVO, Chip, Estado, Painel, TIPO_ENTRADA, Tabela, dataHora, pct, rFmt, useAdminQuery, type Tom } from '@/components/admin/AdminUi';

type Stats = {
  analyses: number;
  clearPct: number | null;
  closedTrades: number;
  win: number;
  loss: number;
  timeout: number;
  meanR: number | null;
  decision: 'keep' | 'disable' | 'wait';
  verdict: string;
};
type Report = {
  since: string | null;
  total: Stats;
  byEntry: { entry: string; stats: Stats }[];
  byClass: { assetClass: string; stats: Stats }[];
  agreement: { agreement: string; count: number }[];
  decidedBy: { decidedBy: string; count: number }[];
  withoutMajorityPct: number | null;
  readerFailures: { label: string; seen: number; failures: number; topError: string | null }[];
  byRules: { rules: string | null; stats: Stats }[];
  noCandles: { reason: string; count: number }[];
  /** Fila do rastreador; null = consulta falhou. */
  tracker: { pending: number; overdue: number; oldestHours: number | null; byLane: Record<string, number>; lastReasons: Record<string, number> } | null;
  /** Arquivo de noticias e calendario (so grava, a analise nao le); null = job ainda nao rodou. */
  archive: Archive | null;
};
type Archive = {
  latest: { assetClass: string; hourAt: string; risk: 'high' | 'normal' | 'low' | null; reason: string | null; summary: string | null; headlines: { title: string; source: string; url: string; seenAt: string }[] }[];
  events: number;
  lastEventSeenAt: string | null;
  costTodayUsd: number;
};

const RAIA: Record<string, string> = { crypto: 'cripto', fx: 'forex/metal', index: 'índice', b3: 'B3', free: 'sem velas' };

/** Aviso do rastreador: pendente com a janela fechada há mais de 24h. */
function AvisoRastreador({ t }: { t: NonNullable<Report['tracker']> }) {
  if (t.overdue === 0) return null;
  const raias = Object.entries(t.byLane).map(([k, v]) => `${RAIA[k] ?? k} ${v}`).join(', ');
  const motivos = Object.entries(t.lastReasons).map(([k, v]) => `${k} ${v}`).join(', ');
  return (
    <Painel titulo="Rastreador atrasado" nota="Análises com a janela fechada há mais de 24h e ainda sem resultado. O R por trade abaixo fica incompleto até a fila andar.">
      <p className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-soft)]">
        <Chip tom="ruim">{`${t.overdue} atrasadas`}</Chip>
        <span>{`${t.pending} pendentes (${raias}). Mais antiga: ${t.oldestHours ?? '-'}h.`}</span>
        {motivos ? <span>{`Últimas recusas: ${motivos}.`}</span> : null}
      </p>
    </Painel>
  );
}

const CLASSE_BOLETIM: Record<string, string> = { crypto: 'Cripto', us_equities: 'Ações dos EUA', usd_gold: 'Dólar e ouro' };
const TOM_RISCO: Record<string, Tom> = { high: 'ruim', normal: 'aviso', low: 'ok' };

/** Ultimo boletim por classe e eventos do calendario arquivados. So leitura, nada disto vai para a analise. */
function ArquivoNoticias({ a }: { a: Archive }) {
  return (
    <Painel
      titulo="Arquivo de notícias e calendário"
      nota={`Só grava, a análise não lê. ${a.events} eventos do calendário arquivados${a.lastEventSeenAt ? ` (último em ${dataHora(a.lastEventSeenAt)})` : ''}. Custo de hoje: US$ ${a.costTodayUsd.toFixed(4)}. Manchetes: GDELT Project (gdeltproject.org).`}
    >
      {a.latest.length === 0 ? (
        <p className="text-sm text-[var(--text-soft)]">Nenhum boletim ainda.</p>
      ) : (
        <ul className="space-y-3 text-sm text-[var(--text-soft)]">
          {a.latest.map((b) => (
            <li key={b.assetClass}>
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-[var(--text-primary)]">{CLASSE_BOLETIM[b.assetClass] ?? b.assetClass}</span>
                <span className="tk-meta">{dataHora(b.hourAt)}</span>
                {b.risk ? <Chip tom={TOM_RISCO[b.risk]}>{b.risk}</Chip> : <Chip tom="neutro">{`sem risco: ${b.reason ?? '-'}`}</Chip>}
              </span>
              {b.summary ? <span className="block">{b.summary}</span> : null}
              {b.headlines.length > 0 ? (
                <ul className="mt-1 space-y-0.5 text-xs text-[var(--text-faint)]">
                  {b.headlines.map((h) => (
                    <li key={h.url} className="break-words">
                      <a href={h.url} target="_blank" rel="noopener noreferrer nofollow" className="underline">{h.title}</a>
                      <span>{` (${h.source}, ${dataHora(h.seenAt)})`}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Painel>
  );
}

const MOTIVO_SEM_VELAS: Record<string, string> = {
  symbol_timeout: 'Leitura do ativo passou do tempo',
  symbol_unreadable: 'Ativo ilegível no print',
  timeframe_unreadable: 'Tempo gráfico ilegível',
  timeout: 'Etapa de dados passou do tempo',
  error: 'Erro na etapa de dados',
  provider_quota: 'Cota do Twelve Data',
  source_unavailable: 'Fonte de velas fora do ar',
  provider_unconfigured: 'Fonte sem chave',
  unsupported_asset: 'Ativo sem fonte de velas',
  stale_withheld: 'Print antigo, velas retidas',
  market_closed: 'Índice com a CME fechada',
  price_unreadable: 'Índice sem preço legível no print',
  not_recorded: 'Motivo não registrado',
};
const TOM: Record<Stats['decision'], Tom> = { keep: 'ok', disable: 'ruim', wait: 'aviso' };
const COLUNAS = [
  { rotulo: '' }, { rotulo: 'Análises', direita: true }, { rotulo: 'Operação clara', direita: true },
  { rotulo: 'Trades fechados', direita: true }, { rotulo: 'W/L/T', direita: true }, { rotulo: 'R por trade', direita: true }, { rotulo: 'Regra' },
];

function Linha({ rotulo, s, forte }: { rotulo: string; s: Stats; forte?: boolean }) {
  return (
    <tr className={`border-t border-[var(--border-subtle)] ${forte ? 'font-medium text-[var(--text-primary)]' : ''}`}>
      <td className="whitespace-nowrap py-1.5 pr-3">{rotulo}</td>
      <td className="py-1.5 pr-3 text-right tabular-nums">{s.analyses}</td>
      <td className="py-1.5 pr-3 text-right tabular-nums">{pct(s.clearPct)}</td>
      <td className="py-1.5 pr-3 text-right tabular-nums">{s.closedTrades}</td>
      <td className="py-1.5 pr-3 text-right tabular-nums">{`${s.win}/${s.loss}/${s.timeout}`}</td>
      <td className="py-1.5 pr-3 text-right tabular-nums">{rFmt(s.meanR)}</td>
      <td className="py-1.5"><Chip tom={TOM[s.decision]}>{s.verdict}</Chip></td>
    </tr>
  );
}

/** Aba "Motor": o motor novo por tipo de entrada e classe de ativo, com a regra do projeto. So leitura (`GET admin/engine`). */
export default function MotorPainel() {
  const query = useAdminQuery<Report>('engine', 60_000);
  const data = query.data;
  const totalVotos = data ? data.agreement.reduce((sum, a) => sum + a.count, 0) : 0;

  return (
    <section className="space-y-4">
      <Estado query={query} />
      {data?.tracker ? <AvisoRastreador t={data.tracker} /> : null}
      {data?.archive ? <ArquivoNoticias a={data.archive} /> : null}
      {data && data.total.analyses === 0 ? <p className="text-sm text-[var(--text-faint)]">Ainda não há análise do motor novo (com votos dos leitores).</p> : null}
      {data && data.total.analyses > 0 ? (
        <>
          <Painel titulo="Regra do projeto" nota={`Só análises do motor novo (result.engine.vote)${data.since ? `, desde ${dataHora(data.since)}` : ''}. R por trade é o do rastreador, líquido de spread.`}>
            <p className="text-sm text-[var(--text-soft)]">
              Precisa de n &gt;= 30 trades fechados para decidir. Mantém com R &gt;= -0,05R. Alerta em -0,15R ou pior. Entre os dois, espera.
            </p>
          </Painel>

          <Painel titulo="Por tipo de entrada" nota="Agora, recuo, rompimento ou esperar, como o código escolheu.">
            <Tabela colunas={COLUNAS}>
              <Linha rotulo="Todas" s={data.total} forte />
              {data.byEntry.map((e) => (
                <Linha key={e.entry} rotulo={TIPO_ENTRADA[e.entry] ?? e.entry} s={e.stats} />
              ))}
            </Tabela>
          </Painel>

          <Painel titulo="Por versão das regras" nota="Valor gravado em result.engine.rules. Sem valor = antes de existir o registro. Para comparar antes e depois de uma mudança.">
            <Tabela colunas={[{ rotulo: 'Regras' }, ...COLUNAS.slice(1)]}>
              {data.byRules.map((g) => (
                <Linha key={g.rules ?? 'sem'} rotulo={g.rules ?? 'sem registro'} s={g.stats} />
              ))}
            </Tabela>
          </Painel>

          <div className="grid gap-4 xl:grid-cols-3">
            <Painel titulo="Por classe de ativo" className="xl:col-span-2">
              <Tabela colunas={COLUNAS}>
                {data.byClass.map((c) => (
                  <Linha key={c.assetClass} rotulo={CLASSE_ATIVO[c.assetClass] ?? c.assetClass} s={c.stats} />
                ))}
              </Tabela>
            </Painel>

            <div className="space-y-4">
              <Painel titulo="Concordância dos leitores" nota="Quantos leitores votaram igual.">
                <ul className="space-y-1 text-sm text-[var(--text-soft)]">
                  {data.agreement.map((a) => (
                    <li key={a.agreement} className="flex justify-between gap-3">
                      <span>{a.agreement}</span>
                      <span className="tabular-nums">{`${a.count} (${pct((100 * a.count) / totalVotos)})`}</span>
                    </li>
                  ))}
                </ul>
              </Painel>

              <Painel titulo="Quem decidiu o voto" nota={`Sem maioria: ${pct(data.withoutMajorityPct)} das análises.`}>
                <ul className="space-y-1 text-sm text-[var(--text-soft)]">
                  {data.decidedBy.map((a) => (
                    <li key={a.decidedBy} className="flex justify-between gap-3">
                      <span>{a.decidedBy}</span>
                      <span className="tabular-nums">{`${a.count} (${pct((100 * a.count) / totalVotos)})`}</span>
                    </li>
                  ))}
                </ul>
              </Painel>

              <Painel titulo="Falhas por leitor" nota="Leitor com status failed, pelo rótulo. Erro mais comum cortado em 80 caracteres.">
                {data.readerFailures.every((l) => l.failures === 0) ? (
                  <p className="text-sm text-[var(--text-soft)]">Nenhuma.</p>
                ) : (
                  <ul className="space-y-1 text-sm text-[var(--text-soft)]">
                    {data.readerFailures.filter((l) => l.failures > 0).map((l) => (
                      <li key={l.label}>
                        <span className="flex justify-between gap-3"><span>{l.label}</span><span className="tabular-nums">{`${l.failures} de ${l.seen}`}</span></span>
                        {l.topError ? <span className="block break-words text-xs text-[var(--text-faint)]">{l.topError}</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </Painel>

              <Painel titulo="Análises sem velas, por motivo">
                {data.noCandles.length === 0 ? (
                  <p className="text-sm text-[var(--text-soft)]">Nenhuma.</p>
                ) : (
                  <ul className="space-y-0.5 text-sm text-[var(--text-soft)]">
                    {data.noCandles.map((item) => (
                      <li key={item.reason} className="flex justify-between gap-3">
                        <span>{MOTIVO_SEM_VELAS[item.reason] ?? item.reason}</span>
                        <span className="tabular-nums">{item.count}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Painel>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
