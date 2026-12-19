import { messageText, translatedAnnotation } from '@/lib/i18n/messages';
import { LOCALES, formatNumber, type Language } from '@/lib/i18n';
import { definirAnaliseAtual } from '@/lib/breadcrumbs';
import { useState, useEffect, type ReactNode } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import {
  Bookmark,
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  Info,
  MessageCircle,
  History,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import { useEconomicCalendar } from '@/hooks/useEconomicCalendar';
import { useMarketContext } from '@/hooks/useMarketContext';
import { PositionSizingCalculator } from './PositionSizingCalculator';
import { AnalysisEvidencePanel } from './AnalysisEvidencePanel';
import { MarketResultCard } from './MarketResult';
import { WatchPlanActions, WatchPlanCard, isWatchLevels, isWatchPlan, watchPlanLevel, watchWindowOpen } from './WatchPlanCard';
import { WatchEntryLog } from './WatchEntryLog';
import { CopyPrice } from './CopyPrice';
import { ASK_ANALYSIS_EVENT } from './AnalysisQuestions';
import { breakevenWinRate, readerVetoLabel } from '@/lib/trading-ui';
import { WherePriceIs, type ReadModeData } from './ReadModePanel';
import { LevelMapCard, MapAlertButton, readZoneScenarios, StrongZonesCard, WatchOpenStatus, WatchOpenStatusLive } from './PendingLevels';
import { ShareComposerButton } from './ShareCard';
import type { ClosedTrade, ReadShareData } from '@/lib/share-card';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardContent } from '@/components/ui/card';
import type { AIAnalysisResponse, WatchEntry, WatchLevels } from '@/lib/api';
import { buildCodeSummaryText, buildQuickTop, isCodeSummary, type CodeSummaryTexts } from '@/lib/code-summary';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import {
  calcStopPercent,
  calcTPPercent,
  getRecommendationMeta,
  getScenarioMeta,
  normalizeConfluenceScore,
  resolveSignalState,
  signalStateTone,
  entrySide,
  forexPipSize,
  formatAssetPrice,
  historicalPrintOf,
  historicalPrintUiOf,
  isDataQualityReason,
  signalStateLabel,
} from '@/lib/trading-ui';
import { asRecord } from '@/lib/utils';
import { FollowSetupButton } from '@/components/dashboard/SetupAlertBar';
import { computeDirectionalRiskReward } from '@/lib/trade-plan';
import { useExpiryClock, watchPlanLabel, watchPlanStatus } from '@/lib/setups';

type EngineProfileName = 'conservative' | 'balanced' | 'aggressive';
const ENGINE_PROFILES: EngineProfileName[] = ['conservative', 'balanced', 'aggressive'];
const CANONICAL_STATES = ['NO_TRADE', 'WATCH', 'ARMED', 'ENTER_NOW'] as const;
const canonicalState = (value: unknown): (typeof CANONICAL_STATES)[number] | null =>
  (CANONICAL_STATES as readonly unknown[]).includes(value) ? (value as (typeof CANONICAL_STATES)[number]) : null;
const sideOf = (direction: unknown): 'buy' | 'sell' | null => (direction === 'long' ? 'buy' : direction === 'short' ? 'sell' : null);

interface AnalysisResultProps {
  analysisData: AIAnalysisResponse | null;
  uploadedImage: string | null;
  /** Print da versao anterior do setup (atualizacao): abas anterior/atual em cima do grafico. */
  previousPrint?: { url: string; version: number } | null;
  /**
   * Analise de exemplo fixa (SampleAnalyses): mesma tela, sem nada "de agora".
   * Calendario e contexto ao vivo seriam de hoje, nao do dia do grafico; o
   * card de compartilhar e o relato de problema sao de analise da pessoa.
   */
  sample?: boolean;
  /** Conta pode criar alerta de nivel (painel real, conta nao travada). */
  alertsEnabled?: boolean;
  /** Raiz do painel (`/dashboard` ou `/demo`) para o link do setup. */
  base?: string;
  /** Coluna da direita (visual de 07/12/2026): operacao e alertas, montados pelo DashboardPage. */
  aside?: ReactNode;
  /** Fim da coluna esquerda ("Was this read useful?", Analysis.dc.html). */
  leftFooter?: ReactNode;
  /** "Save" do modelo = o favorito de sempre (mesmo endpoint da estrela do My Trades). */
  favorite?: { on: boolean; toggle: () => void } | null;
  /** Trade da analise fechado (TP/Stop marcado): o composer abre em One trade; senao, em Read. */
  closedTrade?: ClosedTrade | null;
}

type MarketSession = { name: string; abbr: string; open: boolean };

function getOpenSessions(date: Date): MarketSession[] {
  const h = date.getUTCHours() + date.getUTCMinutes() / 60;
  const inRange = (start: number, end: number) =>
    start < end ? h >= start && h < end : h >= start || h < end;
  return [
    { name: 'Sydney',    abbr: 'SYD', open: inRange(22, 7)  },
    { name: 'Tóquio',    abbr: 'TKY', open: inRange(0,  9)  },
    { name: 'Londres',   abbr: 'LDN', open: inRange(7, 16)  },
    { name: 'Nova York', abbr: 'NY',  open: inRange(13, 22) },
  ];
}

function toNumber(value: unknown): number | null {
  if (value == null || (typeof value === 'string' && !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Fallbacks em PT que o backend persiste quando a IA não preenche um campo.
 * Para usuários em outros idiomas esses textos vazavam em português; aqui eles
 * viram "ausente" ('') para que cada seção use seu próprio fallback i18n
 * (notInformed / noAnalysis / noSummary / noPatterns) ou se oculte.
 * Cobre análises antigas já persistidas — não exige reprocessar nada.
 */
const BACKEND_PT_FALLBACKS = new Set([
  'Não informado',
  'Contexto de sessão não informado.',
  'Análise técnica indisponível.',
  'Indicadores não informados.',
  'Padrões não informados.',
  'Padrões identificados não informados.',
  'Validação estrutural não informada.',
  'Fatores de risco não informados.',
  'Sem justificativa para o lado oposto.',
  'Resumo executivo indisponível.',
  'Sem justificativa gerada.',
  'Analise gerada sem justificativa detalhada.',
]);

/**
 * Travessão fora do texto que o modelo escreve.
 *
 * O motor devolve "HTF bias — estrutura visível" e "3/3 aligned — strong
 * setup". O travessão é a assinatura mais reconhecível de texto gerado por IA,
 * e o produto inteiro já foi limpo dele: sem isto aqui, cada análise nova
 * reintroduz o que o site levou um dia para tirar.
 *
 * SÓ o travessão cercado de espaço vira vírgula. Hífen de intervalo de preço
 * (4230.20-4286.85) e de palavra composta (volume-confirmed) fica intocado —
 * confundir os dois foi exatamente o que quebrou a lista de riscos.
 */
export function softenDashes(text: string): string {
  return text.replace(/\s+[—–]\s+/g, ', ').replace(/\s*—\s*/g, ', ');
}

/**
 * Emoji fora do texto do modelo.
 *
 * O motor decora a saída: "🎯 Bullish OB/FVG confluence", "💧 Unswept
 * liquidity", "🕯️ Upper-wick rejection". Numa mesa de operação isso é ruído —
 * emoji renderiza diferente em cada sistema e denuncia texto gerado. O mesmo
 * argumento do travessão.
 *
 * Os marcadores do checklist (✅ ❌) NÃO passam por aqui: quem os consome é o
 * `parseStructureChecklist`, que roda ANTES e os converte em ✓/✕ na cor do
 * sistema. Ver a ordem em que os dois são chamados no componente.
 */
export function stripEmoji(text: string): string {
  // Em `replace` separados de propósito: juntar tudo num conjunto de caracteres
  // com o seletor de variação dentro dispara o no-misleading-character-class do
  // ESLint, e a regra tem razão — o conjunto passaria a casar meio grafema.
  return text
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\uFE0F\u200D]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+/gm, '')
    .trim();
}

/**
 * Funil ÚNICO de todo texto vindo do modelo antes de virar tela.
 *
 * Faz duas coisas: descarta os textos de fallback em português que o backend
 * ainda emite (ver BACKEND_PT_FALLBACKS) e tira o travessão. Todo campo de
 * prosa da análise passa por aqui — se um dia precisar de mais uma limpeza,
 * ela entra NESTA função, não espalhada por 15 chamadas.
 */
export function cleanModelText(value: unknown): string {
  const text = String(value || '').trim();
  if (BACKEND_PT_FALLBACKS.has(text)) {
    return '';
  }
  return stripEmoji(softenDashes(text));
}

/**
 * Parser da leitura em camadas do deep. O modelo escreve o executiveSummary
 * com blocos "Rótulo: texto" (um por linha, rótulo no idioma de saída).
 * Detecta esses blocos para renderizar cards estruturados; linhas sem rótulo
 * (ex.: o aviso final "a direção é uma hipótese") viram rodapé.
 * Se houver menos de 2 blocos, a UI cai no texto corrido de sempre —
 * análises quick e antigas continuam idênticas (zero risco de regressão).
 */
interface SummaryBlock {
  label: string;
  text: string;
}

/**
 * Rótulos canônicos que o modelo emite em inglês (contrato fixo do deep).
 * A interface traduz via i18n; rótulos desconhecidos (análises antigas) passam como vieram.
 */
const CANONICAL_DEEP_LABELS: Record<string, string> = {
  'READING': 'deepReading',
  'VOLATILITY': 'deepVolatility',
  'SCENARIOS': 'deepScenarios',
  'MULTI-TIMEFRAME': 'deepMtf',
  'MARKET PHASE': 'deepPhase',
  'VOLUME': 'deepVolume',
  'REVERSAL RISK': 'deepReversalRisk',
};

function localizeDeepLabel(label: string, dict: Record<string, string>): string {
  const key = CANONICAL_DEEP_LABELS[label.trim().toUpperCase()];
  return key && dict[key] ? dict[key] : label;
}

function parseSummaryBlocks(summary: string): { blocks: SummaryBlock[]; footer: string[] } {
  const blocks: SummaryBlock[] = [];
  const footer: string[] = [];
  for (const raw of String(summary || '').split(/\n+/)) {
    const line = raw.trim();
    if (!line) continue;
    // "Rótulo: texto" — rótulo curto (2-42 chars), opcionalmente numerado "1) "
    const m = line.match(/^(?:\d+\)\s*)?([^:：]{2,42})[:：]\s+(.+)$/);
    if (m && m[2]) {
      blocks.push({ label: m[1].trim(), text: m[2].trim() });
    } else {
      footer.push(line);
    }
  }
  return { blocks, footer };
}

function formatSignedPercentInLanguage(value: number | null, language: Language): string {
  if (value === null || !Number.isFinite(value)) {
    return 'N/A';
  }
  const signal = value >= 0 ? '+' : '';
  return `${signal}${formatNumber(value, language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

function formatPositivePercentInLanguage(value: number | null, language: Language): string {
  if (value === null || !Number.isFinite(value)) {
    return 'N/A';
  }
  return `+${formatNumber(Math.abs(value), language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

/**
 * Gatilho do plano condicional de um WAIT, lido do TEXTO do motor.
 *
 * No WAIT o motor deixa entry/stop/alvos em null e escreve o gatilho em prosa
 * ("If price closes above $X... becomes BUY"). Devolve `null` quando o texto
 * nao traz preco nenhum: sem nivel, nao ha plano para mostrar. O lado so e
 * dado quando o texto aponta UM lado; os dois ou nenhum = `neutral`. Nada e
 * extraido nem calculado: o que a tela mostra continua sendo o texto inteiro.
 */
export function classifyWaitTrigger(text: string | null): 'buy' | 'sell' | 'neutral' | null {
  if (!text || !/\d[\d.,]*\d/.test(text)) return null;
  // BUY/SELL/LONG/SHORT so em maiuscula: "long wick" e "short-term" sao prosa.
  const buy = /\b(BUY|LONG)\b/.test(text) || /\b(compra|achat|kauf)\b/i.test(text) || text.includes('買い');
  const sell = /\b(SELL|SHORT)\b/.test(text) || /\b(venda|venta|vente|verkauf)\b/i.test(text) || text.includes('売り');
  return buy === sell ? 'neutral' : buy ? 'buy' : 'sell';
}

/**
 * Quebra um campo do modelo em itens de lista.
 *
 * NÃO quebra em vírgula nem em ponto-e-vírgula, que era o que a versão
 * anterior fazia (`/[\n;,]/`). O modelo escreve prosa, não CSV: "Bullish
 * OB/FVG confluence at 4240.50-4255.95, preferred long limit zone" virava dois
 * itens, um deles começando com letra minúscula no meio da frase. Conferido na
 * tela em 25/08/2026.
 *
 * Quebra no marcador que o modelo de fato usa: emoji no início do item (ele
 * decora cada padrão com um), quebra de linha, bullet ou numeração. O emoji é
 * usado como fronteira e depois descartado pelo `cleanModelText`.
 */
export function splitItems(text: unknown): string[] {
  const raw = String(text || '').trim();
  if (!raw) {
    return [];
  }

  const porEmoji = raw.split(/\s*(?=\p{Extended_Pictographic}\uFE0F?\s)/u);
  const partes = porEmoji.length > 1 ? porEmoji : raw.split(/\r?\n+/);

  return partes
    .flatMap((parte) => parte.split(/(?=(?:^|\s)\d{1,2}\s*[).\]]\s+)/g))
    .map((parte) =>
      parte
        .replace(/^\s*[•*▪]\s*/, '')
        .replace(/^\s*\d{1,2}\s*[).\]]\s*/, '')
        .replace(/^\s*[-–—]\s+/, '')
        .trim(),
    )
    .filter((parte) => parte.length > 0);
}

/**
 * Fatores de risco do modelo, virando lista.
 *
 * O QUE ESTAVA ERRADO (achado em produção, 25/08/2026)
 * A versão anterior quebrava o texto em `/[\n•-]+/`. O hífen ali dentro NÃO é
 * marcador de lista: ele parte qualquer palavra composta. "Late-stage trend"
 * virava "Late" + "stage trend"; "volume-confirmed" virava "volume" +
 * "confirmed". E o filtro seguinte, que descartava pedaço curto ou iniciado em
 * minúscula, APAGAVA a metade órfã. Na tela: um fator de risco começando no
 * meio da palavra e outro terminando no meio da frase.
 *
 * Pior: `riskFactors` chega como ARRAY, e o chamador passava tudo por
 * `String()` antes, o que junta os itens com vírgula. Os quatro riscos viravam
 * um parágrafo só e depois eram recortados em lugar errado.
 *
 * REGRAS AGORA
 * 1. Array é respeitado: cada elemento é um item.
 * 2. Quebra só onde há marcador de verdade: quebra de linha, bullet no início,
 *    ou numeração "1)" / "2." / "3]".
 * 3. NUNCA descarta texto. Fragmento que começa em minúscula é continuação e
 *    volta colado no item anterior. Perder metade de um aviso de risco é pior
 *    do que mostrar um item mal formatado.
 */
export function normalizeRiskFactorsForView(value: unknown): string[] {
  const chunks = Array.isArray(value)
    ? value.map((item) => String(item ?? ''))
    : [String(value ?? '')];

  const items: string[] = [];

  for (const chunk of chunks) {
    for (const line of chunk.split(/\r?\n+/)) {
      // "1) ... 2) ..." na mesma linha: quebra ANTES do número, sem comê-lo.
      for (const part of line.split(/(?=(?:^|\s)\d{1,2}\s*[).\]]\s+)/g)) {
        const text = part
          .replace(/^\s*[•*▪]\s*/, '')
          .replace(/^\s*\d{1,2}\s*[).\]]\s*/, '')
          .replace(/^\s*[-–—]\s+/, '')
          .trim();

        if (!text) {
          continue;
        }

        if (items.length > 0 && /^[a-záéíóúãõàâêôç]/.test(text)) {
          items[items.length - 1] = `${items[items.length - 1]} ${text}`;
        } else {
          items.push(text);
        }
      }
    }
  }

  return items;
}

interface ChecklistItem {
  ok: boolean;
  warning?: boolean;
  notApplicable?: boolean;
  label: string;
  detail: string;
}

interface StructureChecklist {
  items: ChecklistItem[];
  score: string | null;
  scoreMismatch: boolean;
}

/**
 * O checklist de critérios, que o modelo devolve como UM parágrafo:
 *
 *   "✅ HTF bias, estrutura visível. ✅ Premium/Discount zone, entrada abaixo
 *    do meio. ❌ MTF inferido de um gráfico só. → 6/7 → BUY limit setup."
 *
 * Isto já É uma lista: sete critérios, cada um aprovado ou não, e um placar no
 * fim. Entregar como prosa com emoji joga no leitor o trabalho de separar o que
 * passou do que não passou — e num painel onde todo o resto é dado alinhado,
 * era o único bloco que parecia saída de chat.
 *
 * Virando estrutura, o passa/não-passa vai para a COR (verde/vermelho), que é a
 * mesma regra do resto do produto: cor é dado, nunca decoração.
 *
 * Se o formato do modelo mudar e a leitura render menos de dois critérios, o
 * chamador volta a mostrar o parágrafo cru. Parser nunca some com texto.
 */
// Checklist do motor v10 (26/10/2026): "C1 PASS ...; C2 Location: FAIL ...;
// ... 5/7 ARMED", sem emoji. Um rotulo curto pode vir entre o codigo e o veredito.
/**
 * Tira o estado ou a direcao que o modelo escreveu no checklist, em qualquer
 * criterio, com ou sem placar: "→ SELL", "→ 5/7 → BUY limit setup",
 * "6/7 WATCH", "4/7 passes → HOLD-WATCH" e uma palavra de estado solta no fim
 * (". WATCH"). O placar n/7 fica. A palavra solta so conta em maiusculas,
 * para nao cortar texto comum ("buyers", "sell-side").
 */
const MODEL_STATE = '(?:NO[_ ]TRADE|WATCH|ARMED|ENTER[_ ]NOW|WAIT|HOLD(?:-WATCH)?|BUY|SELL)';
const ARROW_STATE = new RegExp(`\\s*(?:→|->)\\s*${MODEL_STATE}(?![\\w-])[^|;\\n]*`, 'giu');
const SCORE_STATE = new RegExp(`(\\b[0-7]\\s*/\\s*7\\b(?:\\s*passes)?)\\s*[,:-]?\\s*${MODEL_STATE}(?![\\w-])[^|;\\n]*`, 'giu');
const BARE_STATE = new RegExp(`([.,;])\\s*${MODEL_STATE}(?![\\w-])\\.?\\s*$`, 'u');

/** Frases em que o modelo manda operar (6 idiomas). So para a tela, quando o codigo decidiu NO_TRADE. */
const MODEL_ACTION = new RegExp(
  [
    String.raw`\b(?:buy|sell)(?:ing)?\s+(?:at|on|from|near|limit|stop|if|when|after|above|below|the)\b`,
    String.raw`\b(?:enter|entering|entry)\s+(?:a\s+)?(?:long|short|at|on|near|from|if|when|after|above|below|only|the\s+trade)\b`,
    String.raw`\bgo(?:ing)?\s+(?:long|short)\b`,
    String.raw`\b(?:long|short)\s+(?:entry|setup|position|trade|from|at|near|if)\b`,
    String.raw`\b(?:place|set)\s+(?:a|an|the)?\s*(?:limit|stop|buy|sell|order)\b`,
    String.raw`\blimit\s+(?:buy|sell|order)\b`,
    String.raw`\bwatch\s+(?:for\s+)?(?:a\s+|the\s+)?(?:long|short|buy|sell|entry|\d)`,
    String.raw`\b(?:compra|comprar|venda|vender)\s+(?:em|no|na|a|perto|se|quando|acima|abaixo|ap[oó]s|limit)\b`,
    String.raw`\bentrada\s+(?:em|no|na|de\s+compra|de\s+venda|long|short)\b`,
    String.raw`\bentrar\s+(?:em|no|na|comprado|vendido|long|short)\b`,
    String.raw`\b(?:compra|comprar|venta|vender)\s+(?:en|cerca|si|cuando|por)\b`,
    String.raw`\b(?:acheter|achat|vendre|vente)\s+(?:à|a|au|près|si|quand|sur)\b`,
    String.raw`\b(?:kaufen|kauf|verkaufen|verkauf)\s+(?:bei|über|unter|wenn|ab)\b`,
    String.raw`\beinstieg\s+(?:bei|über|unter|ab)\b`,
    String.raw`\b(?:buy|sell)\s+(?:now|immediately|at\s+market)\b`,
    String.raw`\b(?:buy|sell)ing\s+now\b`,
    String.raw`\b(?:comprar|vender|compra|venda|compre|venda)\s+(?:agora|ahora|ya|já)\b`,
    String.raw`\b(?:acheter|vendre|achat|vente)\s+(?:maintenant|immédiatement|tout\s+de\s+suite)\b`,
    String.raw`\b(?:jetzt|sofort)\s+(?:kaufen|verkaufen)\b`,
    String.raw`\b(?:kaufen|verkaufen)\s+(?:jetzt|sofort)\b`,
    String.raw`今すぐ(?:買|売|購入|エントリー)`,
    String.raw`\d\s*(?:付近)?で?の?(?:買い|売り|エントリー)`,
    String.raw`(?:買い|売り)(?:エントリー|注文|を検討|を狙)`,
  ].join('|'),
  'iu',
);

export function stripContradictingActions(text: string): string {
  return text
    .split('\n')
    .map((line) => line.split(/(?<=[.!?])\s+|(?<=[。！？])/u).filter((sentence) => !MODEL_ACTION.test(sentence)).join(' ').trim())
    .filter(Boolean)
    .join('\n');
}

export function stripModelState(text: string): string {
  return text.replace(ARROW_STATE, '').replace(SCORE_STATE, '$1').replace(BARE_STATE, '$1').trim();
}

const PASS_FAIL_ITEM = /\bC([1-7])\b([^;|\n]{0,30}?)\b(PASS|FAIL)\b\s*[:,-]?\s*/giu;
const PASS_FAIL_TAIL = /[\s.;,]*\b([0-7])\s*\/\s*7\b\s*[:,-]?\s*([^\n]*?)\.?\s*$/u;

function parsePassFailChecklist(text: string): StructureChecklist | null {
  const matches = [...text.matchAll(PASS_FAIL_ITEM)];
  if (new Set(matches.map((m) => m[1])).size !== 7) return null;
  let score: string | null = null;
  const items: ChecklistItem[] = matches.map((m, i) => {
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index ?? text.length : text.length;
    let detail = text.slice(start, end);
    if (i === matches.length - 1) {
      const tail = detail.match(PASS_FAIL_TAIL);
      if (tail && typeof tail.index === 'number') {
        // O estado escrito pelo modelo ("6/7 WATCH") fica de fora: a tela so mostra o do codigo.
        score = `${tail[1]}/7`;
        detail = detail.slice(0, tail.index);
      }
    }
    const label = m[2].replace(/[:\s-]+$/u, '').trim();
    return {
      ok: m[3].toUpperCase() === 'PASS',
      notApplicable: false,
      label: label ? `C${m[1]} ${label}` : `C${m[1]}`,
      detail: detail.replace(/[\s;,|]+$/u, '').replace(/\.$/, '').trim(),
    };
  });
  const reported = (score as string | null)?.match(/^([0-7])\/7$/);
  const scoreMismatch = reported != null && Number(reported[1]) !== items.filter((item) => item.ok).length;
  return { items, score: scoreMismatch ? null : score, scoreMismatch };
}

export function parseStructureChecklist(text: string): StructureChecklist {
  if (!text) {
    return { items: [], score: null, scoreMismatch: false };
  }
  const v10 = parsePassFailChecklist(text);
  if (v10) return v10;

  let rest = text;
  let score: string | null = null;

  // Cauda "→ 6/7 → BUY limit setup."
  const tail = rest.match(/→\s*(\d+\s*\/\s*\d+)\s*(?:passes)?\s*(?:→\s*(.+?))?\s*$/i);
  if (tail && typeof tail.index === 'number') {
    score = tail[1].replace(/\s+/g, '');
    rest = rest.slice(0, tail.index).trim();
  }

  const items: ChecklistItem[] = [];

  // O modelo usa "| N/A ..." para critérios sem dado. Preserve o item como
  // não avaliável; não o cole ao ❌ anterior nem pinte de reprovação.
  const separated = rest.replace(/\|\s*(N\/A)\b/giu, ' ⚪ $1');
  for (const raw of separated.split(/(?=[✅❌✔✖⚠⚪])/u)) {
    const chunk = raw.trim();
    const marker = chunk.charAt(0);
    if (!chunk || !'✅❌✔✖⚠⚪'.includes(marker)) {
      continue;
    }

    const body = chunk.slice(1).replace(/^\uFE0F/, '').trim().replace(/\s*\|\s*$/, '').replace(/\.$/, '');
    if (!body) {
      continue;
    }

    // Rótulo curto + explicação. O separador exige ESPAÇO depois, senão o "R:R"
    // seria cortado no próprio dois-pontos.
    const split = body.match(/^(.{2,40}?)\s*[:,]\s+(.+)$/s);

    items.push({
      ok: marker === '✅' || marker === '✔',
      notApplicable: marker === '⚪',
      ...(marker === '⚠' ? { warning: true } : {}),
      label: split ? split[1].trim() : '',
      detail: split ? split[2].trim() : body,
    });
  }

  // Só confira quando os sete itens aparecem: uma resposta antiga pode trazer
  // um resumo parcial, com placar do checklist completo.
  const reported = score?.match(/^([0-7])\/7$/);
  const scoreMismatch = items.length === 7 && reported != null &&
    Number(reported[1]) !== items.filter((item) => item.ok).length;
  return { items, score: scoreMismatch ? null : score, scoreMismatch };
}

const PHONE_QUERY = '(max-width: 767px)';

const AnalysisResult = ({ analysisData, uploadedImage, previousPrint = null, sample = false, alertsEnabled = false, base = '/dashboard', aside = null, leftFooter = null, favorite = null, closedTrade = null }: AnalysisResultProps) => {
  // Diz ao botão de reportar problema qual análise está na tela. Sem isto o
  // relato chega sem o id e vira caça ao tesouro no histórico do usuário.
  useEffect(() => {
    definirAnaliseAtual(sample ? null : analysisData?.id ?? null);
    return () => definirAnaliseAtual(null);
  }, [analysisData?.id, sample]);

  const { t, language } = useLanguage();
  const formatSignedPercent = (value: number | null) => formatSignedPercentInLanguage(value, language);
  const formatPositivePercent = (value: number | null) => formatPositivePercentInLanguage(value, language);

  const r = t.analysis.result;
  const sessionLabels: Record<string, string> = {
    SYD: t.analysis.sessions.sydney,
    TKY: t.analysis.sessions.tokyo,
    LDN: t.analysis.sessions.london,
    NY: t.analysis.sessions.newYork,
  };
  const [allEvents, setAllEvents] = useState(false);
  const [printTab, setPrintTab] = useState<'current' | 'previous'>('current');
  // No trade e Watch abrem pelo topo curto; o resto da leitura fica fechado (16/12/2026).
  const [fullOpen, setFullOpen] = useState(false);
  useEffect(() => setFullOpen(false), [analysisData?.id]);
  // Celular: o topo curto sobe para logo abaixo do veredito, antes do grafico (16/12/2026).
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(PHONE_QUERY);
    const sync = () => setIsPhone(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  // Entrada registrada pelo trader neste WATCH; segue a analise aberta na tela.
  const [watchEntry, setWatchEntry] = useState<WatchEntry | null>(analysisData?.watchEntry ?? null);
  // "I entered" do Vigiando abre o resultado em #your-trade: rola ate o registro da entrada.
  useEffect(() => {
    if (typeof window === 'undefined' || window.location.hash !== '#your-trade') return;
    const timer = window.setTimeout(() => document.getElementById('your-trade')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 400);
    return () => window.clearTimeout(timer);
  }, [analysisData?.id]);
  useEffect(() => {
    setWatchEntry(analysisData?.watchEntry ?? null);
  }, [analysisData?.id, analysisData?.watchEntry]);

  // ⚠️ ESTES DOIS HOOKS PRECISAM FICAR ACIMA DO `return` DE BAIXO.
  //
  // Bug real corrigido em 19/08/2026: eles eram chamados lá embaixo, DEPOIS do
  // `if (!analysisData) return ...`. Isso muda a QUANTIDADE de hooks entre um
  // render e outro — e o React exige que ela seja idêntica sempre. Na primeira
  // vez que este componente renderizasse sem análise e depois com análise (ou
  // vice-versa) sem desmontar no meio, o React quebraria com "Rendered more
  // hooks than during the previous render". Hoje isso não acontece porque o pai
  // não monta este componente sem dados — ou seja, era uma mina esperando uma
  // mudança de renderização no dashboard.
  //
  // Os dois hooks já tratam símbolo nulo internamente (`if (!symbol ...) return`),
  // então no caminho sem análise eles não disparam requisição nenhuma. O símbolo
  // de verdade continua sendo calculado mais abaixo, para exibição.
  const simboloParaContexto = (() => {
    if (!analysisData || sample) return null;
    // Mesma origem do `symbol` calculado mais abaixo, só que resistente a
    // analysisData nulo. Não reaproveita aquela variável de propósito: ela é
    // declarada depois do early return e usa 'UNKNOWN' como último recurso —
    // e 'UNKNOWN' é justamente o valor que os dois hooks tratam como "não busque".
    const resposta = asRecord(analysisData.fullResponse);
    const bloco = asRecord(resposta.analysis);
    return (
      String(bloco.symbol || bloco.ticker || bloco.asset || resposta.symbol || resposta.ticker || '')
        .trim() || null
    );
  })();
  const { events: calEvents, loading: calLoading, unreliable: calUnreliable } = useEconomicCalendar(simboloParaContexto);
  const { data: liveMarket } = useMarketContext(simboloParaContexto);
  const watchExpires = Date.parse(analysisData?.watch?.expiresAt ?? '');
  const now = useExpiryClock(watchExpires);
  // Exemplos e testes montam a tela fora do roteador: ali a trilha e so texto.
  const inRouter = useInRouterContext();
  // Aba de perfil nos niveis (visual de 07/12/2026); null = o perfil da propria conta.
  const [profileTab, setProfileTab] = useState<EngineProfileName | null>(null);

  if (!analysisData) {
    return (
      <Card className="surface-terminal-elevated rounded-[18px]">
        <CardContent className="space-y-4 p-6">
          <Alert className="border-[var(--signal-hold-border)] bg-[var(--signal-hold-bg)]">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>{r.demoTitle}</AlertTitle>
            <AlertDescription>
              {r.demoDesc}
            </AlertDescription>
          </Alert>
          <div className="text-sm text-[var(--text-secondary)]">
            {t.interfaceExtras.emptyResult}
          </div>
        </CardContent>
      </Card>
    );
  }

  const fullResponse = asRecord(analysisData.fullResponse);
  const analysis = { ...asRecord(fullResponse.analysis) };
  const messages = asRecord(fullResponse.displayMessages);
  const analysisMessages = asRecord(analysis.displayMessages);
  const displayReasoning = translatedAnnotation(t, language, translatedAnnotation(t, language, analysisData.reasoning ?? '', messages.stalePrint), messages.drawingReferences);
  for (const field of ['reasoning', 'executiveSummary', 'technicalAnalysis']) {
    analysis[field] = translatedAnnotation(t, language, String(analysis[field] ?? ''), messages.stalePrint);
  }
  analysis.reasoning = translatedAnnotation(t, language, String(analysis.reasoning ?? ''), messages.drawingReferences);
  analysis.multiTimeframeAlignment = translatedAnnotation(t, language, String(analysis.multiTimeframeAlignment ?? ''), analysisMessages.multiTimeframePrefix);
  const marketStructure = asRecord(analysis.marketStructure);
  const symbol = String(
    analysis.symbol || analysis.ticker || analysis.asset || fullResponse.symbol || fullResponse.ticker || 'UNKNOWN',
  ).trim() || 'UNKNOWN';
  const timeframe = String(analysis.timeframe || analysis.period || fullResponse.timeframe || 'UNKNOWN').trim() || 'UNKNOWN';
  const formatPrice = (value: number | null) => formatAssetPrice(value, symbol, LOCALES[language]);

  const recommendationMeta = getRecommendationMeta(analysisData.recommendation);
  const scenarioMeta = getScenarioMeta(analysisData.bias || marketStructure.bias, analysisData.recommendation);
  // Rotulo principal = estado do copiloto. A direcao fica como cenario.
  const signalState = resolveSignalState(
    fullResponse.signalState,
    analysisData.recommendation,
    analysis.entryType,
    analysis.alternativeScenario,
  );
  const stateTone = signalStateTone(signalState, analysisData.recommendation);
  const stateActive = signalState === 'ENTER_NOW' || signalState === 'ARMED';
  const watchPlan = isWatchPlan(fullResponse.watchPlan) ? fullResponse.watchPlan : null;
  const continuation = fullResponse.continuation as { status?: unknown; direction?: unknown; level?: unknown; reason?: unknown } | null | undefined;
  const continuationStatus = typeof continuation?.status === 'string' ? r.continuationStatus[continuation.status as keyof typeof r.continuationStatus] : undefined;
  const continuationLine =
    continuationStatus && typeof continuation?.level === 'number' && (continuation.direction === 'long' || continuation.direction === 'short')
      ? (continuation.direction === 'long' ? r.continuationBuy : r.continuationSell)
          .replace('{level}', formatPrice(continuation.level))
          .replace('{status}', continuationStatus)
      : null;
  // Niveis do WATCH calculados pelo motor (desde 03/11/2026). undefined: analise
  // antiga ou sem velas reais (alvos do modelo, como antes); null: o motor
  // rejeitou a geometria no nivel do WATCH (sem alvos nem R na tela).
  const watchLevels: WatchLevels | null | undefined = isWatchLevels(fullResponse.watchLevels)
    ? fullResponse.watchLevels
    : signalState === 'WATCH' && fullResponse.dataMode === 'real_data' && 'watchLevels' in fullResponse ? null : undefined;
  const levelsEstimated = fullResponse.dataMode === 'print';
  const pendingEntry = fullResponse.pendingEntry === true && isWatchLevels(fullResponse.watchLevels);
  // Print velho vira historico na tela (17/11/2026); motivos do mercado antes dos de dados.
  const historicalPrint = historicalPrintOf(fullResponse);
  const marketReasonsFirst = historicalPrintUiOf(fullResponse);
  const entryWarnings = Array.isArray(fullResponse.entryWarnings) ? fullResponse.entryWarnings.filter((item) => [2, 7, 8, 9, 10, 11, 12].includes(item)) : [];
  // WATCH com plano: cartao unico. Analise antiga sem plano segue no desenho anterior.
  const watchLayout = signalState === 'WATCH' && watchPlan !== null;
  const watchClosed = watchLayout && !watchWindowOpen(analysisData.watch, now);

  const detectedSession = String(analysis.detectedSession || fullResponse.detectedSession || '').trim() || null;
  const sessionNote =
    cleanModelText(analysis.sessionNote) || cleanModelText(fullResponse.sessionNote) || null;

  // Preço 0/negativo nunca é válido — significa "não informado" (ex.: HOLD sem
  // plano de trade). Trata como ausente para exibir "N/A" em vez de "$0.00000".
  const positivePriceOrNull = (v: number | null): number | null =>
    v !== null && v > 0 ? v : null;
  const currentPrice = positivePriceOrNull(toNumber(analysis.currentPrice));
  const entry = positivePriceOrNull(toNumber(analysis.entry));
  const stopLoss = positivePriceOrNull(toNumber(analysis.stopLoss));
  const takeProfit1 = positivePriceOrNull(toNumber(analysis.takeProfit1));
  const takeProfit2 = positivePriceOrNull(toNumber(analysis.takeProfit2));

  const stopPercent = entry !== null && stopLoss !== null ? calcStopPercent(entry, stopLoss) : null;
  const takeProfit1Percent = entry !== null && takeProfit1 !== null ? calcTPPercent(entry, takeProfit1) : null;
  const takeProfit2Percent = entry !== null && takeProfit2 !== null ? calcTPPercent(entry, takeProfit2) : null;

  // Distância em pips (apenas forex), preservando décimos nas cotações fracionárias. null em outros mercados.
  const pipSize = forexPipSize(symbol);
  const pipsBetween = (a: number | null, b: number | null): number | null =>
    pipSize && a !== null && b !== null ? Math.round((Math.abs(a - b) / pipSize) * 10) / 10 : null;
  const stopPips = pipsBetween(entry, stopLoss);
  const tp1Pips = pipsBetween(entry, takeProfit1);
  const tp2Pips = pipsBetween(entry, takeProfit2);

  const confluenceRaw = toNumber(analysis.confluenceScore);
  const confluence = confluenceRaw !== null ? normalizeConfluenceScore(confluenceRaw) : null;

  // v7.0 new fields
  const invalidationLevel = toNumber(analysis.invalidationLevel);
  const invalidationNote = String(analysis.invalidationNote || '').trim() || null;
  const entryType = String(analysis.entryType || '').trim() || null;
  const entryCondition = String(analysis.entryCondition || '').trim() || null;
  const partialExitStrategy = String(analysis.partialExitStrategy || '').trim() || null;
  // 0 = "não preenchido" — trata como ausente para nunca exibir chips "0%"
  // (vale para probabilidades e para o plano de saída em análises HOLD).
  const positiveOrNull = (v: number | null): number | null => (v !== null && v > 0 ? v : null);
  const tp1ClosePercent = positiveOrNull(toNumber(analysis.tp1ClosePercent));
  const tp2ClosePercent = positiveOrNull(toNumber(analysis.tp2ClosePercent));
  const breakevenTrigger = String(analysis.breakevenTrigger || '').trim() || null;
  const tradeTone = recommendationMeta.tone;
  const rrTp1 = computeDirectionalRiskReward(entry, stopLoss, takeProfit1, tradeTone);
  const rrTp2 = computeDirectionalRiskReward(entry, stopLoss, takeProfit2, tradeTone);
  const invalidTradePlan = (tradeTone === 'buy' || tradeTone === 'sell') &&
    entry !== null && stopLoss !== null &&
    ((takeProfit1 !== null && rrTp1 === null) || (takeProfit2 !== null && rrTp2 === null));
  const hasStructuredExit = tp1ClosePercent !== null || tp2ClosePercent !== null || breakevenTrigger !== null;
  const alternativeScenario = String(analysis.alternativeScenario || '').trim() || null;
  const trendStrength = String(analysis.trendStrength || '').trim() || null;
  const trendStrengthNote = String(analysis.trendStrengthNote || '').trim() || null;
  const marketRegime = String(analysis.marketRegime || '').trim().toLowerCase() || null;
  const marketRegimeNote = String(analysis.marketRegimeNote || '').trim() || null;
  const multiTimeframeAlignment = String(analysis.multiTimeframeAlignment || '').trim() || null;
  const evidence = asRecord(fullResponse.evidence);
  const unverifiedMtfAlignment = Boolean(multiTimeframeAlignment) && evidence.version === 1 &&
    evidence.additionalChartsDelivered === 0;

  // R/R por alvo, calculado direto dos níveis (consistente e funciona em análises antigas).
  // Sem plano direcional verificável, não mostra razão fornecida só em texto.
  // O número principal é o do TP1 (30/09/2026): é o alvo que a /accuracy mede.
  // Era o do TP2, e quem lia "R/R 2.1" ao lado de um acerto medido no TP1
  // multiplicava as duas coisas e superestimava o resultado.
  const riskReward = invalidTradePlan || tradeTone === 'hold' ? null : rrTp1 ?? rrTp2;
  // R/R baixo (< 1.5) = vermelho + aviso; >= 2 verde; entre = amarelo.
  const riskRewardLabel = riskReward !== null && rrTp1 === null ? r.rrTp1Label.replace('TP1', 'TP2') : r.rrTp1Label;
  const riskRewardLow = riskReward !== null && riskReward < 1.5;
  const riskRewardTone = riskReward === null
    ? 'text-[var(--text-secondary)]'
    : riskReward < 1.5
      ? 'text-[var(--signal-sell)]'
      : riskReward >= 2
        ? 'text-[var(--signal-buy)]'
        : 'text-[var(--signal-hold)]';

  const timestamp = new Date(analysisData.createdAt);
  const openSessions = getOpenSessions(timestamp);
  const hasLiveMarket = !!liveMarket && (
    liveMarket.fundingRatePercent !== null ||
    liveMarket.openInterest !== null ||
    liveMarket.longShortRatio !== null ||
    liveMarket.fearGreedValue !== null
  );

  // #3 — Leitura automática do contexto ao vivo (não muda o sinal; só interpreta os dados).
  const liveReadings: string[] = [];
  if (liveMarket) {
    const f = liveMarket.fundingRatePercent;
    if (f !== null) {
      if (f >= 0.03) liveReadings.push(r.live.fundingHigh);
      else if (f <= -0.01) liveReadings.push(r.live.fundingNeg);
    }
    const ls = liveMarket.longShortRatio;
    if (ls !== null) {
      if (ls >= 2) liveReadings.push(r.live.crowdLong);
      else if (ls <= 0.6) liveReadings.push(r.live.crowdShort);
    }
    const fg = liveMarket.fearGreedValue;
    if (fg !== null) {
      if (fg <= 25) liveReadings.push(r.live.fearExtreme);
      else if (fg >= 75) liveReadings.push(r.live.greedExtreme);
    }
  }
  const formattedTimestamp = timestamp.toLocaleString(LOCALES[language], {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const imageUrl =
    analysisData.annotated_image_url ||
    fullResponse.annotated_image_url ||
    analysisData.original_image_url ||
    fullResponse.original_image_url ||
    analysisData.imageUrl ||
    uploadedImage ||
    null;


  // Selo de encaixe com a estratégia do usuário (Tarefa 4 do backend).
  // `strategyFit`/`strategyFitReason` vêm no TOPO do `fullResponse` (irmãos de
  // `analysis`/`recommendation`, não dentro de `analysis`) — ver
  // `strategyFitProps` em `ai.adapter.ts`. Nulos quando o usuário não tem
  // perfil de estratégia; nesse caso o selo simplesmente não aparece.
  //
  // TRAVA 1, camada de apresentação: o selo é renderizado AO LADO do veredito
  // (dentro do mesmo header, junto do chip de convicção), nunca no lugar dele,
  // e `recommendationMeta`/`convictionTier` abaixo não leem `strategyFit` em
  // nenhum momento. Um WAIT com `strategyFit: 'ideal'` continua WAIT.
  const strategyFitValue = String(fullResponse.strategyFit || '').trim().toLowerCase();
  const strategyFit =
    strategyFitValue === 'ideal' || strategyFitValue === 'good' || strategyFitValue === 'poor' || strategyFitValue === 'conflict'
      ? (strategyFitValue as 'ideal' | 'good' | 'poor' | 'conflict')
      : null;
  // Vem do modelo: precisa do MESMO funil de limpeza de emoji/travessão que
  // todo o resto do texto gerado, senão o selo vira a única parte da tela com
  // emoji sobrevivendo.
  const strategyFitReason = cleanModelText(fullResponse.strategyFitReason);
  const STRATEGY_FIT_LABEL: Record<'ideal' | 'good' | 'poor' | 'conflict', string> = {
    ideal: r.strategyFitIdeal,
    good: r.strategyFitGood,
    poor: r.strategyFitPoor,
    conflict: r.strategyFitConflict,
  };

  // O validador rebaixou para NO_TRADE: a prosa do modelo ainda fala do plano recusado.
  const downgradeNote = signalState === 'NO_TRADE'
    ? (analysisData.fullResponse?.validatorNotes ?? []).find((note): note is { from?: string; to?: string; reason: string } => typeof note === 'object' && note.to === 'NO_TRADE' && note.from !== 'NO_TRADE')
    : undefined;
  const downgradedToNoTrade = downgradeNote !== undefined;
  const finalDecisionReasons = r.finalDecisionReasons as Record<string, string>;
  const finalDecision = downgradeNote
    ? r.finalDecision.replace('{reason}', finalDecisionReasons[downgradeNote.reason] ?? r.finalDecisionReasons.other)
    : null;
  /** So na tela: tira da prosa do modelo o que contradiz a decisao final. */
  const modelProse = (text: string) => (downgradedToNoTrade ? stripContradictingActions(text) : text);
  const technicalAnalysis =
    modelProse(cleanModelText(analysis.technicalAnalysis) || cleanModelText(analysis.reasoning) || cleanModelText(displayReasoning)) ||
    r.noAnalysis;
  const modelSummary = modelProse(cleanModelText(analysis.executiveSummary) || cleanModelText(analysis.technicalSummary));
  // Motor novo: o resumo e escrito pelo codigo; a prosa do modelo so vai ao painel tecnico.
  const codeSummary = isCodeSummary(fullResponse.codeSummary) ? fullResponse.codeSummary : null;
  const codeSummaryView = codeSummary ? buildCodeSummaryText(codeSummary, r.codeSummary as CodeSummaryTexts, formatPrice) : null;
  // Nenhum leitor bateu com a decisao final (engine.displayReader null, 25/11/2026): so o resumo do codigo, sem prosa nem checklist do modelo.
  const proseHidden = codeSummaryView !== null && asRecord(fullResponse.engine).displayReader === null;
  const executiveSummary = codeSummaryView
    ? codeSummaryView.text
    : downgradedToNoTrade ? modelSummary || r.downgradedSummary : modelSummary;
  const strongRead = asRecord(asRecord(fullResponse.engine).vote).strongRead === true;
  const breakoutPlan = codeSummary
    ? codeSummary.action.endsWith('_breakout')
    : watchPlan?.triggerType === 'breakout_close' && isWatchLevels(fullResponse.watchLevels);
  // Etiqueta do WATCH (17/12/2026): a direcao do plano condicional; "Aguardar" so quando o motor
  // recusou os niveis (watchLevels null). Analise antiga sem o campo segue com a direcao.
  const watchLabel = watchLayout ? watchPlanLabel(watchPlan?.direction, breakoutPlan, watchLevels !== null) : null;
  const watchStatus = watchLayout && analysisData.watch ? watchPlanStatus(analysisData.watch, now) : null;
  const watchZone = watchPlan
    ? (watchPlan.zoneLow === watchPlan.zoneHigh ? formatPrice(watchPlan.zoneLow) : r.watch.zoneRange.replace('{low}', formatPrice(watchPlan.zoneLow)).replace('{high}', formatPrice(watchPlan.zoneHigh)))
    : null;
  const whyNotOpposite = cleanModelText(analysis.whyNotOpposite);
  // Checklist e paragrafo de reserva sem o estado ou a direcao que o modelo
  // escreveu ("6/7 WATCH", "MTF 2/3 → SELL"): a tela so mostra a decisao do codigo.
  const structureValidation = stripModelState(cleanModelText(analysis.structureValidation));
  // A ORDEM importa: o checklist precisa dos marcadores ✅/❌ para saber o que
  // passou, e o cleanModelText remove emoji. Então ele lê a versão que ainda
  // tem os marcadores (ja sem o estado do modelo), e o parágrafo de reserva usa a versão limpa.
  const parsedChecklist = parseStructureChecklist(
    structureValidation ? stripModelState(softenDashes(String(analysis.structureValidation).trim())) : '',
  );
  // C6 (geometria) com os niveis do motor, nunca o calculo do modelo: no WATCH,
  // os que valeriam ao destravar no nivel; no ENTER_NOW de analise com o campo
  // novo, os do sinal. Analise antiga segue com o texto do modelo.
  const geometryLevels = signalState === 'WATCH' && watchLevels
    ? { ...watchLevels, text: r.watch.geometryWatch }
    : signalState === 'ENTER_NOW' && 'watchLevels' in fullResponse && entry !== null && stopLoss !== null && takeProfit1 !== null && entry !== stopLoss
      ? { entry, stopLoss, takeProfit1, tp1R: Math.abs(takeProfit1 - entry) / Math.abs(entry - stopLoss), text: r.watch.geometryEnter }
      : null;
  const geometryDetail = geometryLevels
    ? geometryLevels.text
        .replace('{entry}', formatPrice(geometryLevels.entry))
        .replace('{stop}', formatPrice(geometryLevels.stopLoss))
        .replace('{tp1}', formatPrice(geometryLevels.takeProfit1))
        .replace('{r}', formatNumber(geometryLevels.tp1R, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }))
    : watchLevels === null ? r.watch.targetsRejected : null;
  const checklist = geometryDetail
    ? {
        ...parsedChecklist,
        items: parsedChecklist.items.map((item) => (/^C6\b/.test(item.label) ? { ...item, detail: geometryDetail } : item)),
      }
    : parsedChecklist;

  // Linhas da estrutura de mercado. Montadas em dado, não em <p> soltos: assim
  // a coluna de rótulos alinha igual à dos Operation Levels, e um campo vazio
  // some da grade em vez de imprimir "Not informed" no meio da leitura.
  const structureRows: Array<{ key: string; label: string; value: string; tone?: string }> = [
    { key: 'bias', label: t.analysis.bias, value: t.scenarioLabels[scenarioMeta.label] },
    { key: 'structure', label: t.analysis.structure, value: cleanModelText(marketStructure.lastStructure) },
    { key: 'bos', label: 'BOS / CHoCH', value: cleanModelText(marketStructure.breakOfStructure) },
    { key: 'zone', label: t.analysis.priceZone, value: cleanModelText(marketStructure.priceZone) },
    { key: 'ob', label: 'Order Block', value: cleanModelText(marketStructure.orderBlock) },
    {
      key: 'trend',
      label: t.analysis.trendStrength,
      value: trendStrength
        ? [
            trendStrength === 'strong'
              ? t.analysis.strongTrend
              : trendStrength === 'weak'
                ? t.analysis.weakTrend
                : t.analysis.moderateTrend,
            trendStrengthNote,
          ]
            .filter(Boolean)
            .join(', ')
        : '',
      tone: trendStrength === 'strong' ? 'buy' : trendStrength === 'weak' ? 'sell' : 'hold',
    },
    {
      key: 'regime',
      label: t.analysis.marketRegime,
      value: marketRegime
        ? [
            marketRegime === 'trending'
              ? t.analysis.regimeTrending
              : marketRegime === 'volatile'
                ? t.analysis.regimeVolatile
                : t.analysis.regimeRanging,
            marketRegimeNote,
          ]
            .filter(Boolean)
            .join(', ')
        : '',
      tone: marketRegime === 'trending' ? 'buy' : marketRegime === 'volatile' ? 'sell' : 'hold',
    },
    {
      key: 'mtf', label: t.analysis.mtfAlignment,
      value: unverifiedMtfAlignment ? t.analysis.mtfEvidenceWarning : cleanModelText(multiTimeframeAlignment),
      tone: unverifiedMtfAlignment ? 'hold' : undefined,
    },
  ].filter((row) => row.value.length > 0);

  const patternItems = splitItems(analysis.identifiedPatterns).map((item) => cleanModelText(translatedAnnotation(t, language, item, messages.stalePrint))).filter(Boolean);
  // Indicadores são PROSA, não lista: o prompt pede "no máximo 2 frases". A
  // versão anterior picava no ponto-e-vírgula e na vírgula, e o painel exibia
  // "supporting bullish momentum. Pure price action analysis is primary" como
  // se fosse um item próprio. Parágrafo é a leitura honesta do campo.
  const keyIndicatorsText = cleanModelText(analysis.keyIndicators);
  // Valor CRU de propósito: `cleanModelText` devolve string e achatava o
  // array de riscos numa linha só. A limpeza é aplicada item a item depois.
  const riskItems = normalizeRiskFactorsForView(analysis.riskFactors)
    .map((item) => cleanModelText(translatedAnnotation(t, language, item, messages.stalePrint)))
    .filter((item) => item.length > 0);

  // "What would change my mind": vira o WAIT/HOLD (o resultado mais comum do
  // motor) em orientação acionável — composto SÓ de campos que o motor já
  // devolve hoje (nenhuma mudança de prompt; regra: motor só muda com medição).
  // Use the same canonical action as the header, including legacy WAIT aliases.
  const isWaitVerdict = recommendationMeta.tone === 'hold';
  // Quando o gatilho traz preco, o card vira "No entry yet. Here is the plan:"
  // e o gatilho ganha o lado (ver `classifyWaitTrigger`). Sem preco, fica o
  // card antigo, com o titulo antigo.
  const triggerLabel = (text: string, fallback: string) => {
    const side = classifyWaitTrigger(text);
    if (side === null) return fallback;
    return side === 'buy' ? r.planBuyTrigger : side === 'sell' ? r.planSellTrigger : r.planTrigger;
  };
  // Cartao "What would change my mind" do modelo, em todo veredito fora do layout do Watch
  // (que tem o proprio): entrada, onde a leitura morre, alternativo, por que nao o outro lado.
  const changeItems: Array<{ key: 'entry' | 'dies' | 'alt' | 'why'; label: string; text: string }> = [];
  if (!invalidTradePlan) {
    const entryShown = entryCondition ? modelProse(entryCondition) : null;
    const alternativeShown = alternativeScenario ? modelProse(alternativeScenario) : null;
    // Com entrada ativa, a condicao ja aparece nos niveis-chave: aqui so no WAIT.
    if (entryShown && isWaitVerdict) changeItems.push({ key: 'entry', label: triggerLabel(entryShown, r.flipEntry), text: entryShown });
    if (invalidationLevel !== null && invalidationLevel > 0) {
      changeItems.push({ key: 'dies', label: r.flipInvalidation, text: `${formatPrice(invalidationLevel)}${invalidationNote ? `: ${invalidationNote}` : ''}` });
    } else if (invalidationNote) {
      changeItems.push({ key: 'dies', label: r.flipInvalidation, text: invalidationNote });
    }
    if (alternativeShown) changeItems.push({ key: 'alt', label: isWaitVerdict ? triggerLabel(alternativeShown, r.flipAlt) : r.flipAlt, text: alternativeShown });
    if (whyNotOpposite) changeItems.push({ key: 'why', label: r.flipWhyNot, text: whyNotOpposite });
  }

  /**
   * Dados do card compartilhável.
   *
   * A LEITURA vem do executiveSummary quando existe. No deep ele é escrito em
   * blocos "RÓTULO: texto" (um por linha) — jogar isso cru na imagem colocaria
   * os rótulos do modelo dentro do card, então aqui pega-se o bloco READING
   * (ou o primeiro) e usa-se só o texto.
   *
   * NÃO reaproveita a variável `technicalAnalysis`: ela já embute o fallback
   * traduzido (`r.noAnalysis`), e o card não deve exibir texto de interface.
   *
   * O card existe para TODO veredito, WAIT incluído.
   */
  const shareRead = (() => {
    if (codeSummaryView) return codeSummaryView.headline;
    if (executiveSummary) {
      const { blocks } = parseSummaryBlocks(executiveSummary);
      if (blocks.length >= 2) {
        const reading = blocks.find((b) => b.label.trim().toUpperCase() === 'READING');
        return (reading || blocks[0]).text;
      }
      return executiveSummary;
    }
    return (
      cleanModelText(analysis.technicalAnalysis) ||
      cleanModelText(analysis.reasoning) ||
      cleanModelText(displayReasoning)
    );
  })();

  // Modo leitura: a leitura, onde o preco esta e a acao, em toda analise.
  const biasKey = String(analysisData.bias || marketStructure.bias || '').trim().toLowerCase();
  const readReason = (() => {
    const first = (executiveSummary || cleanModelText(analysis.technicalAnalysis)).split(/(?<=[.!?])\s/)[0] ?? '';
    return first.length > 220 ? `${first.slice(0, 219).trimEnd()}…` : first;
  })();
  const engineContract = asRecord(asRecord(fullResponse.engine).contract);
  const readMode: ReadModeData = {
    state: signalState,
    bias: biasKey === 'bullish' || biasKey === 'bearish' ? biasKey : 'neutral',
    strength: trendStrength === 'strong' || trendStrength === 'moderate' || trendStrength === 'weak' ? trendStrength : null,
    reason: readReason,
    location: analysisData.fullResponse?.location ?? null,
    currentPrice,
    dataMode: analysisData.fullResponse?.dataMode ?? null,
    levels: { entry, stopLoss, takeProfit1, takeProfit2 },
    watchPlan,
    watchReach: analysisData.fullResponse?.watchReach ?? null,
    directionTimeframe: analysisData.fullResponse?.candleBias?.timeframes?.direction ?? null,
    noTradeReason: typeof engineContract.no_trade_reason === 'string' ? messageText(t, language, engineContract.no_trade_reason_code, engineContract.no_trade_reason_params, engineContract.no_trade_reason) : readReason || null,
  };

  const zoneScenarios = readZoneScenarios(fullResponse.zoneScenarios);
  const shareData: ReadShareData = {
    symbol,
    timeframe,
    scenario: scenarioMeta.label,
    action: recommendationMeta.label,
    state: signalState,
    read: shareRead,
    // A prosa sai no idioma pedido na analise (o da interface); o card e so em ingles.
    readIsEnglish: language === 'en',
    trendStrength: trendStrength === 'strong' || trendStrength === 'moderate' || trendStrength === 'weak' ? trendStrength : null,
    date: timestamp,
    watchPlan: watchLabel ? { label: watchLabel, status: watchStatus } : null,
    zone: zoneScenarios?.zones[0]?.side ?? null,
  };

  // Perfil de risco da conta nesta analise (so quando o motor gravou e nao e o padrao).
  const riskProfile = fullResponse.riskProfile;
  const riskProfileLabel = riskProfile === 'conservative' || riskProfile === 'aggressive'
    ? r.riskProfile.label.replace('{profile}', riskProfile === 'aggressive' ? r.riskProfile.aggressive : r.riskProfile.conservative)
    : null;
  // Niveis do plano para o texto das zonas (alem do stop / alem do alvo 1).
  const zonePlanLevels = signalState === 'ENTER_NOW' && entry !== null && stopLoss !== null && takeProfit1 !== null
    ? { entry, stop: stopLoss, tp1: takeProfit1 }
    : signalState === 'WATCH' && watchLevels
      ? { entry: watchLevels.entry, stop: watchLevels.stopLoss, tp1: watchLevels.takeProfit1 }
      : null;
  // No agressivo o R/R pode ser baixo: diz a taxa de acerto minima para empatar.
  const breakEvenLevels = riskProfile !== 'aggressive'
    ? null
    : signalState === 'ENTER_NOW' && entry !== null && stopLoss !== null && takeProfit1 !== null
      ? { entry, stop: stopLoss, tp1: takeProfit1 }
      : signalState === 'WATCH' && watchLevels
        ? { entry: watchLevels.entry, stop: watchLevels.stopLoss, tp1: watchLevels.takeProfit1 }
        : null;
  const breakEvenText = (() => {
    if (!breakEvenLevels || breakEvenLevels.entry === breakEvenLevels.stop) return null;
    const rr = Math.abs(breakEvenLevels.tp1 - breakEvenLevels.entry) / Math.abs(breakEvenLevels.entry - breakEvenLevels.stop);
    if (!Number.isFinite(rr) || rr <= 0) return null;
    return r.riskProfile.breakEven
      .replace('{rr}', formatNumber(rr, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }))
      .replace('{pct}', String(Math.ceil(100 / (1 + rr))));
  })();

  // Tudo o que o WATCH escreve sai daqui: numeros do servidor, frases do codigo.
  const watchText = (() => {
    if (!watchLayout || !watchPlan) return null;
    const w = r.watch;
    const long = watchPlan.direction === 'long';
    // "$4,260.00" (e o milhar com espaco de alguns idiomas) nunca quebra.
    const money = (value: number) => formatPrice(value).replace(/ /g, '\u00a0');
    const zone = watchPlan.zoneLow === watchPlan.zoneHigh
      ? money(watchPlan.zoneLow)
      : w.zoneRange.replace('{low}', money(watchPlan.zoneLow)).replace('{high}', money(watchPlan.zoneHigh));
    const insideZone = currentPrice !== null && currentPrice >= watchPlan.zoneLow && currentPrice <= watchPlan.zoneHigh;
    // Preco dentro da zona: "espere o recuo ate a zona" seria contraditorio.
    const headline = insideZone
      ? w.inZoneWait.replace('{level}', money(long ? watchPlan.zoneLow : watchPlan.zoneHigh))
      : [
        currentPrice !== null ? w.noEntryAt.replace('{price}', money(currentPrice)) : '',
        (long ? w.waitPullback : w.waitRally).replace('{zone}', zone),
      ].filter(Boolean).join(' ');

    const clauses = cleanModelText(watchPlan.trigger).split(/;\s*/).filter(Boolean);
    const conditional = clauses.find((clause) => /\b(only if|only after|once|if)\b/i.test(clause));
    const raw = clauses.length > 1 && conditional ? conditional : cleanModelText(watchPlan.trigger);
    const condition = raw ? `${raw[0].toUpperCase()}${raw.slice(1).replace(/\.$/, '')}.` : null;

    const target1Price = watchLevels ? watchLevels.takeProfit1 : watchPlan.target1;
    const failed = checklist.items
      .filter((item) => !item.ok && !item.notApplicable)
      .map((item) => item.label.match(/^C([1-7])\b/)?.[1])
      .flatMap((code) => {
        if (code === '7') {
          return currentPrice !== null
            ? [w.criteria.c7.replace('{price}', money(currentPrice)).replace('{target}', money(target1Price))]
            : [w.criteria.c7NoPrice];
        }
        const text = code ? (w.criteria as Record<string, string>)[`c${code}`] : undefined;
        return text ? [text] : [];
      });
    const risks = riskItems
      .flatMap((item) => item.split(/;\s*/))
      .map((item) => item.trim().replace(/\.$/, ''))
      .filter(Boolean)
      .map((item) => {
        const sentence = item.length > 110 ? item.split(/(?<=[.!?])\s/)[0] : item;
        return `${sentence[0].toUpperCase()}${sentence.slice(1)}`;
      });

    const cancelled = (long ? w.cancelBelow : w.cancelAbove)
      .replace('{tf}', timeframe === 'UNKNOWN' ? '' : timeframe)
      .replace('{price}', money(watchPlan.invalidation))
      .replace(/[ \t]{2,}/g, ' ');
    const invalidationDigits = String(watchPlan.invalidation);
    const opposite = (alternativeScenario ? cleanModelText(alternativeScenario) : '')
      .split(/(?<=[.!?。])\s+/)
      .filter((sentence) => sentence && !sentence.replace(/,/g, '').includes(invalidationDigits) && !/invalidat/i.test(sentence));
    const oppositeLine = opposite[0] ? `${opposite[0][0].toLowerCase()}${opposite[0].slice(1).replace(/\.$/, '')}` : null;
    return {
      headline,
      condition,
      whyWait: (marketReasonsFirst
        ? [...failed, ...risks.filter((item) => !isDataQualityReason(item)), ...risks.filter((item) => isDataQualityReason(item))]
        : [...failed, ...risks]).slice(0, 3),
      cancelled,
      oppositeLine,
      planBRepeats: opposite.length <= 1,
    };
  })();
  // Fora da validade do plano, um evento nao afeta esta analise.
  const eventInPlan = (minutesUntil: number | null | undefined) =>
    !watchLayout || (!watchClosed && (!Number.isFinite(watchExpires) || (minutesUntil ?? 0) * 60_000 <= watchExpires - now));

  // Ordem pendente: o preco da limit e o que a cancela (mesma regra do runLimitOrder).
  const pendingInvalidation = watchPlan?.invalidation ?? (invalidationLevel !== null && invalidationLevel > 0 ? invalidationLevel : null);
  const pendingTarget = watchPlan?.target1 ?? takeProfit1;

  const isDemo = Boolean(analysisData.isDemo);
  // "I entered" num WATCH: so na analise real da propria conta (nunca exemplo ou demo).
  const entryLogFor = !sample && !isDemo && analysisData.id ? analysisData.id : null;
  const clarity = t.productClarity;
  // Presentation only: reuse stored evidence, never infer a new signal or level.
  // Preview the first stored paragraph; the complete reading stays in the technical panel.
  const readingReason = shareRead.split(/\n+/).find((line) => line.trim()) || '';
  const readingInvalidation = positivePriceOrNull(invalidationLevel) ?? watchPlan?.invalidation ?? null;
  const readingRisk = readingInvalidation !== null
    ? `${formatPrice(readingInvalidation)}${invalidationNote ? `: ${cleanModelText(invalidationNote)}` : ''}`
    : cleanModelText(invalidationNote) || riskItems[0];

  // WAIT keeps the original explanation → plan → technical reading order.
  // Its clarity guide follows the full reading; active entries retain the header guide.
  // Com o resumo logo acima, "Why this read" so aparece se disser outra coisa.
  const whyRepeatsSummary = readingReason.trim() !== '' && executiveSummary.includes(readingReason.trim());
  // Risco que e so um preco repete o stop (ja na faixa do plano e nos niveis): sai.
  const riskIsBarePrice = /^[\s$€£¥0-9.,]+$/.test(String(readingRisk ?? "").trim());
  const showRisk = !watchLayout && !riskIsBarePrice;
  const readingGuide = !invalidTradePlan ? (
    <div aria-label={clarity.readingGuide} className="space-y-3 text-sm">
      {!whyRepeatsSummary || showRisk ? (
    <dl key="guide" className="space-y-3">
      {!whyRepeatsSummary && (
        <div key="why">
          <dt className="tabular-nums text-xs font-medium text-[var(--text-secondary)]">{clarity.why}</dt>
          <dd className="mt-1 whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">{readingReason || clarity.reasonMissing}</dd>
        </div>
      )}
      {showRisk && (
        <div key="risk">
          <dt className="tabular-nums text-xs font-medium text-[var(--text-secondary)]">{clarity.risk}</dt>
          <dd className="mt-1 whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">{readingRisk || clarity.riskMissing}</dd>
        </div>
      )}
    </dl>
      ) : null}
      {/* Aviso do momento da analise (18/12): rodape cinza do card, sem titulo, para nao ler como conselho. */}
      <p key="time-note" data-testid="analysis-time-note" className="text-xs leading-relaxed text-[var(--text-faint)]">
        {stateActive ? <span key="state">{`${signalState === 'ARMED' ? clarity.pendingEntry : clarity.entryNow} `}</span> : null}
        <span key="review">{clarity.reviewConditions}</span>
      </p>
    </div>
  ) : null;

  /** A leitura (executiveSummary). No WAIT sobe para logo abaixo do plano. */
  const summaryBlock = (
    <div className="space-y-3">
    {breakoutPlan && !codeSummary && watchPlan && watchLevels ? (
      <p data-testid="breakout-line" className="text-sm font-medium leading-relaxed text-[var(--text-primary)]">
        {(watchPlan.direction === 'long' ? r.codeSummary.breakoutAbove : r.codeSummary.breakoutBelow)
          .replace('{entry}', formatPrice(watchLevels.entry))
          .replace('{level}', formatPrice(watchPlan.direction === 'long' ? watchPlan.zoneLow : watchPlan.zoneHigh))}
      </p>
    ) : null}
    <div>
      {finalDecision && <p data-testid="final-decision" className="mb-2 text-sm font-semibold leading-relaxed text-[var(--text-primary)]">{finalDecision}</p>}
      <h4 className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)]">{t.analysis.executiveSummary}</h4>
      {(() => {
        const { blocks, footer } = parseSummaryBlocks(executiveSummary);
        if (blocks.length < 2) {
          // Texto corrido (análise quick ou formato antigo) — render original.
          return (
            <p className="whitespace-pre-wrap text-base font-medium leading-relaxed text-[var(--text-primary)]">
              {executiveSummary || r.noSummary}
            </p>
          );
        }
        return (
          <div className="space-y-2">
            {blocks.map((b, i) => (
              <div
                key={i}
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
              >
                <p className="mb-0.5 tabular-nums text-xs font-medium text-[var(--signal-buy)]">
                  {localizeDeepLabel(b.label, t.analysis as unknown as Record<string, string>)}
                </p>
                <p className="text-sm leading-relaxed text-[var(--text-primary)]">{b.text}</p>
              </div>
            ))}
            {footer.length > 0 && (
              <p className="pt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                {footer.join(' ')}
              </p>
            )}
          </div>
        );
      })()}
    </div>
    {proseHidden ? (
      <p key="readers-disagreed" data-testid="readers-disagreed" className="text-sm leading-relaxed text-[var(--text-secondary)]">
        <span>{r.codeSummary.readersDisagreed}</span>
      </p>
    ) : null}
    </div>
  );

  // Leituras independentes: so as que votaram (motor pelas velas, result.engine.readers).
  const engineRecord = asRecord(fullResponse.engine);
  const readerRows = (Array.isArray(engineRecord.readers) ? engineRecord.readers : [])
    .map((row) => asRecord(row))
    .filter((row) => row.status === 'used');
  const agreementMatch = /^(\d+)\/(\d+)$/.exec(String(asRecord(engineRecord.vote).agreement ?? ''));
  const stateDotColor = (state: string | null, side: 'buy' | 'sell' | null) =>
    state === 'ENTER_NOW' || state === 'ARMED'
      ? side === 'sell' ? 'var(--signal-sell)' : 'var(--signal-buy)'
      : state === 'WATCH' ? 'var(--signal-hold)' : 'var(--text-faint)';
  // Os tres perfis gravados pelo motor (result.riskProfiles); sem os tres, sem abas.
  const profileRecords = asRecord(fullResponse.riskProfiles);
  const profilesAvailable = !isWaitVerdict && !invalidTradePlan && ENGINE_PROFILES.every((key) => canonicalState(asRecord(profileRecords[key]).state) !== null);
  const ownProfile: EngineProfileName = riskProfile === 'conservative' || riskProfile === 'aggressive' ? riskProfile : 'balanced';
  const activeProfile = profileTab ?? ownProfile;
  const profileName = (key: EngineProfileName) => r.riskProfile[key];

  // Rodape escuro do grafico: so o que ja esta gravado; sem plano, sem rodape.
  const rr1 = rrTp1 !== null && rrTp1 > 0 ? rrTp1 : null;
  const stripEnter = stateActive && !historicalPrint && !invalidTradePlan && !isWaitVerdict && entry !== null && stopLoss !== null && takeProfit1 !== null;
  const stripWatch = watchLayout && !watchClosed && !historicalPrint && isWatchLevels(watchLevels) ? watchLevels : null;
  const fmt1 = (n: number) => formatNumber(n, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });
  const verdictDot = watchClosed || historicalPrint
    ? 'var(--panel-muted)'
    : stateTone === 'buy' ? 'var(--on-panel-buy)' : stateTone === 'sell' ? 'var(--on-panel-sell)' : signalState === 'WATCH' ? 'var(--on-panel-warn)' : 'var(--panel-muted)';
  const realCandles = fullResponse.dataMode === 'real_data';
  const showAsk = !sample && alertsEnabled && Boolean(analysisData.id) && analysisData.status === 'completed';
  // Seguir e "I'm in this trade" so na analise real da conta, com o plano vivo. Seguir vale nos tres
  // veredictos (Enter now, Watch e No trade), como no modelo.
  const followable = alertsEnabled && !sample && !isDemo && !historicalPrint && Boolean(analysisData.id) && analysisData.status === 'completed';
  const tradeAnchor = alertsEnabled && !sample && !isDemo && !historicalPrint && Boolean(analysisData.id) && analysisData.status === 'completed' && (stripEnter || (watchLayout && !watchClosed));
  // O gatilho do lado (entrada valida quando / cenario alternativo); sem gatilho, o cartao nao aparece.
  const sideItem = !watchLayout && isWaitVerdict && !watchClosed && !historicalPrint
    ? changeItems.find((item) => item.key === 'entry') ?? changeItems.find((item) => item.key === 'alt') ?? null
    : null;
  const sideChange = sideItem?.text ?? null;
  // O gatilho vai para a coluna direita; o bloco da esquerda fica com o resto, sem repetir.
  const leftChangeItems = sideItem ? changeItems.filter((item) => item !== sideItem) : changeItems;
  const watchActionsFor = alertsEnabled && !sample && !isDemo && !historicalPrint && analysisData.id ? String(analysisData.id) : null;
  const actionBtn = 'inline-flex items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-2.5 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]';

  // Topo curto (16/12/2026): No trade e Watch aberto em 2 linhas, so com o que o motor gravou.
  const quickTop = !historicalPrint && (signalState === 'NO_TRADE' || (watchLayout && !watchClosed))
    ? buildQuickTop(
      {
        state: signalState === 'NO_TRADE' ? 'NO_TRADE' : 'WATCH',
        codeSummary,
        watchPlan: signalState === 'NO_TRADE' ? null : watchPlan,
        watchEntry: stripWatch?.entry ?? null,
        watchHeadline: watchText?.headline ?? null,
        currentPrice,
        // So o motivo do contrato do motor; a prosa do modelo fica na analise completa.
        fallbackReason: typeof engineContract.no_trade_reason === 'string' ? readMode.noTradeReason : null,
      },
      r.codeSummary.reasons as Record<string, string>,
      r.quick,
      formatPrice,
    )
    : null;
  const quickAlertsFor = alertsEnabled && !sample && !isDemo && analysisData.id && analysisData.status === 'completed' ? String(analysisData.id) : null;
  const phoneTop = isPhone && quickTop !== null;
  const quickTopSection = quickTop ? (
            <section key="quick" data-testid="quick-top" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]">
              <p data-testid={signalState === 'WATCH' ? 'watch-headline' : 'quick-reason'} className="text-base font-semibold leading-relaxed text-[var(--text-primary)]">{quickTop.reason}</p>
              {quickTop.next ? <p key="next" data-testid="quick-next" className="mt-1 text-sm leading-relaxed tabular-nums text-[var(--text-secondary)]">{quickTop.next}</p> : null}
              {quickAlertsFor && quickTop.levels.length > 0 ? (
                <div key="alerts" data-testid="quick-alerts" className="mt-3 flex flex-wrap items-center gap-3">
                  {/* Watch: o alerta automatico do plano (createWatchAlert), ligado ou com o botao; No trade: alerta de preco nos niveis. */}
                  {quickTop.levels.map((level) => level.kind === 'watch' ? (
                    <WatchPlanActions key={`watch-${level.price}`} analysisId={quickAlertsFor} level={level.price} price={formatPrice(level.price)} base={base} />
                  ) : (
                    <MapAlertButton key={`turn-${level.price}`} analysisId={quickAlertsFor} level={level.price} format={formatPrice} />
                  ))}
                </div>
              ) : null}
            </section>
  ) : null;
  const wrapFull = (content: ReactNode) => quickTop ? (
    <section key="full" data-testid="full-analysis" className="flex flex-col gap-3.5">
      <button
        type="button"
        aria-expanded={fullOpen}
        data-testid="full-analysis-toggle"
        onClick={() => setFullOpen((open) => !open)}
        className="flex w-full items-center justify-between gap-2 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-[18px] py-3.5 text-left text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
      >
        <span>{r.quick.viewFull}</span>
        <ChevronDown className={`h-4 w-4 flex-none text-[var(--text-secondary)] transition-transform ${fullOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {fullOpen ? <div key="body" className="flex flex-col gap-3.5">{content}</div> : null}
    </section>
  ) : content;

  // No trade (11/12/2026): a coluna direita tem pouco (o gatilho e o alerta) e acabava muito antes
  // da esquerda. Os votos dos leitores e os dados usados passam para a direita.
  const noTradeLayout = isWaitVerdict && !watchLayout;
  const readersCard = readerRows.length > 1 ? (
    <section key="readers" data-testid="readers-card" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">{r.readersTitle}</h3>
        {agreementMatch ? (
          <span key="agreed" className="text-xs tabular-nums text-[var(--text-faint)]">
            {r.readersAgreed.replace('{agree}', agreementMatch[1]).replace('{total}', agreementMatch[2])}
          </span>
        ) : null}
      </div>
      <ul className="mt-2.5 flex flex-col gap-1.5">
        {readerRows.map((row, index) => {
          const state = canonicalState(row.state);
          const side = sideOf(row.direction);
          const veto = readerVetoLabel(row.veto, r.readerVeto);
          return (
            <li key={index} className="flex items-start gap-3 rounded-[12px] bg-[var(--bg-base)] p-3">
              <span className="inline-flex flex-none items-center gap-1.5 rounded-full bg-[var(--bg-card)] px-[9px] py-1 text-xs font-semibold text-[var(--text-primary)]">
                <span aria-hidden="true" className="h-[7px] w-[7px] rounded-full" style={{ background: stateDotColor(state, side) }} />
                {r.readerN.replace('{n}', String(index + 1))}
                {state ? <span key="state" className="font-normal text-[var(--text-secondary)]">{signalStateLabel(t.analysis, state, side)}</span> : null}
              </span>
              {veto ? <span key="veto" className="text-[13px] leading-relaxed text-[var(--text-secondary)]">{veto}</span> : null}
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;
  // Com o topo curto (16/12/2026), os cards que so detalham moram na analise completa:
  // a coluna lateral nunca fica mais comprida que a principal.
  const watchSizingCard = watchLayout && watchPlan && !watchClosed && isWatchLevels(watchLevels) ? (
    <PositionSizingCalculator key="watch-sizing" entry={watchLevels.entry} stopLoss={watchLevels.stopLoss} variant="card" />
  ) : null;
  const watchChangesCard = watchLayout && watchText && !watchClosed ? (
          <section key="watch-changes" data-testid="watch-changes" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
                <p className="text-[11px] font-medium text-[var(--text-secondary)]">{r.sideChangeTitle}</p>
                <dl className="mt-1.5 space-y-1.5 text-sm leading-relaxed">
                  <div key="cancel">
                    <dt className="inline font-semibold text-[var(--text-primary)]">{r.watch.cancelledIf}</dt>
                    <dd className="ml-1 inline text-[var(--text-primary)]/85">{watchText.cancelled}</dd>
                  </div>
                  {watchText.oppositeLine ? (
                    <div key="opposite">
                      <dt className="inline font-semibold text-[var(--text-primary)]">{r.watch.opposite}</dt>
                      <dd className="ml-1 inline text-[var(--text-primary)]/85">{watchText.oppositeLine}</dd>
                    </div>
                  ) : null}
                </dl>
              </section>
  ) : null;
  const inputsCard = (
    <section data-testid="inputs-card" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]">
      <h3 className="text-sm font-semibold text-[var(--text-primary)]">{t.analysis.evidenceTitle}</h3>
      <div className="mt-2.5"><AnalysisEvidencePanel evidence={fullResponse.evidence} /></div>
    </section>
  );

  const sideChangeCard = isWaitVerdict && !watchClosed && !historicalPrint && sideChange ? (
          <section key="side-change" data-testid="side-change" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
            <p className="text-[11px] font-medium text-[var(--text-secondary)]">{r.sideChangeTitle}</p>
            <p className="mt-1.5 text-sm font-semibold leading-relaxed text-[var(--text-primary)]">{sideChange}</p>
            {signalState === 'NO_TRADE' ? <p key="note" className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">{r.sideNoTradeNote}</p> : null}
            {followable ? (
              <FollowSetupButton key="follow" analysisId={String(analysisData.id)} recommendation="WAIT" className="mt-3.5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--inverse-bg)] px-4 py-2.5 text-[13px] font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60" />
            ) : null}
          </section>
        ) : null;
  const levelMapCard = signalState === 'NO_TRADE' && (analysisData.fullResponse?.aiLevel || (analysisData.fullResponse?.dataMode === 'real_data' && analysisData.fullResponse.levelMap)) ? (
        <LevelMapCard
          levelMap={analysisData.fullResponse?.dataMode === 'real_data' ? analysisData.fullResponse.levelMap ?? null : null}
          aiLevel={analysisData.fullResponse?.aiLevel ?? null}
          analysisId={analysisData.id ?? null}
          alerts={alertsEnabled && !sample}
          formatPrice={formatPrice}
        />
      ) : null;
  // Analise completa fechada (16/12/2026): sem coluna lateral. O que nao e detalhe (niveis do Watch,
  // seu trade, alertas do setup) fica numa grade logo abaixo do topo curto; aberta, volta a lateral.
  const sideInMain = quickTop !== null && !fullOpen;
  const asideContent = (
    <>
        {/* Coluna direita do No trade e do Watch (Analysis.dc.html): o gatilho que mudaria a leitura e,
            no lugar do "Send a new chart later" do modelo, o Follow setup que ja existe (09/12). */}
        {quickTop ? null : sideChangeCard}
        {/* Coluna direita do Watch (ResultWatch.dc.html, 11/12/2026), como no Enter now: Key levels
            com copiar, Position size e Your trade ("I entered this plan"), depois o que mudaria
            a leitura e o alerta do nivel. */}
        {watchLayout && watchPlan && watchText && !watchClosed ? (
          <WatchPlanCard
            key="watch-plan"
            plan={watchPlan}
            levels={watchLevels}
            currentPrice={currentPrice}
            symbol={symbol}
            formatPrice={formatPrice}
            estimated={levelsEstimated}
            pending={pendingEntry}
            targetMoved={fullResponse.targetMoved === true && isWatchLevels(fullResponse.watchLevels)}
            watch={analysisData.watch}
            reach={analysisData.fullResponse?.watchReach ?? null}
            quality={analysisData.fullResponse?.watchQuality ?? null}
            condition={watchText.condition}
            closed={false}
            now={now}
          />
        ) : null}
        {watchSizingCard && !quickTop ? watchSizingCard : null}
        {watchLayout && watchPlan && !watchClosed && entryLogFor && isWatchLevels(watchLevels) ? (
          <section key="watch-trade" id="your-trade" data-testid="watch-your-trade" className="scroll-mt-4 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
            <p className="text-sm font-semibold text-[var(--text-primary)]">{t.trade.title}</p>
            <WatchEntryLog analysisId={entryLogFor} plan="level" levels={watchLevels} entry={watchEntry} onChange={setWatchEntry} formatPrice={formatPrice} base={base} />
          </section>
        ) : null}
        {/* Watch: "What changes the plan" vira o "What would change it" da coluna direita (Analysis.dc.html). */}
        {watchChangesCard && !quickTop ? watchChangesCard : null}
        {/* Alerta do nivel do Watch na coluna direita, como o "Alerts for this setup" do modelo (09/12). */}
        {watchLayout && watchPlan && !watchClosed && watchActionsFor && !(quickAlertsFor && quickTop?.levels.length) ? (
          <section key="watch-alerts" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
            <p className="text-sm font-semibold text-[var(--text-primary)]">{t.alerts.setupTitle}</p>
            <WatchPlanActions analysisId={watchActionsFor} level={watchPlanLevel(watchPlan)} price={formatPrice(watchPlanLevel(watchPlan))} base={base} />
          </section>
        ) : null}
        {/* Card de niveis so em BUY/SELL. No WAIT ele contradizia o veredito
            (entrada, stop e alvos de um trade que a IA manda nao fazer) e alguem
            podia operar esses precos. O plano de gatilhos acima substitui. */}
        {/* Key levels do Analysis.dc.html, so em BUY/SELL. No WAIT ele contradizia o veredito
            (entrada, stop e alvos de um trade que a IA manda nao fazer) e alguem podia operar
            esses precos. Linha sem dado some. */}
        {!isWaitVerdict && (
        <section data-testid="levels-card" className="h-fit w-full rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-sm">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">{t.analysis.levels}</h3>
            {entryType ? <span key="etype" className="text-[11px] text-[var(--text-faint)]">{`${t.analysis.entryType}: ${entryType}`}</span> : null}
          </div>
          {levelsEstimated && (
            <p data-testid="levels-estimated" className="mt-1 text-xs text-[var(--text-secondary)]">{r.levelsEstimated}</p>
          )}
          {entryWarnings.length > 0 ? (
            <ul key="entry-warnings" className="mt-1.5 space-y-1">
              {entryWarnings.map((item) => (
                <li key={item} data-testid={`entry-warning-${item}`} className="flex items-start gap-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  <Info className="mt-0.5 h-3.5 w-3.5 flex-none text-[var(--text-faint)]" aria-hidden="true" />
                  <span>{item === 2 ? r.entryWarningLocation : item === 7 ? r.entryWarningRoom : item === 8 ? r.entryWarningLate : item === 9 ? r.entryWarningTrend : item === 10 ? r.entryWarningForex : r.entryWarningNextTarget}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {profilesAvailable ? (
            <div key="profile-tabs" role="tablist" aria-label={t.analysis.levels} className="mt-2.5 flex rounded-[11px] bg-[var(--fill-1)] p-[3px]">
              {ENGINE_PROFILES.map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={activeProfile === key}
                  onClick={() => setProfileTab(key)}
                  className={`flex-1 rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors ${activeProfile === key ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-faint)] hover:text-[var(--text-primary)]'}`}
                >
                  {profileName(key)}
                </button>
              ))}
            </div>
          ) : null}
          <div className="mt-1.5">
          {profilesAvailable && activeProfile !== ownProfile ? (() => {
            // Outro perfil: o que o motor decidiu para ele na mesma leitura (so leitura, a decisao da conta nao muda).
            const other = asRecord(profileRecords[activeProfile]);
            const state = canonicalState(other.state);
            const side = sideOf(other.direction);
            const rows: Array<[string, unknown]> = [[t.analysis.entry, other.entry], [t.analysis.stopLoss, other.stopLoss], ['TP1', other.takeProfit1], ['TP2', other.takeProfit2]];
            return (
              <div key="other-profile" data-testid="profile-levels" className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] p-3">
                <p className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: stateDotColor(state, side) }} />
                  {state ? signalStateLabel(t.analysis, state, side) : null}
                </p>
                {rows.map(([label, value]) => {
                  const price = positivePriceOrNull(toNumber(value));
                  return price === null ? null : (
                    <div key={label} className="flex items-center gap-2 border-t border-[var(--border-subtle)] px-1 pt-1.5">
                      <span className="text-[var(--text-secondary)]">{label}</span>
                      <span className="ml-auto tabular-nums font-semibold text-[var(--text-primary)]">{formatPrice(price)}</span>
                      <CopyPrice variant="icon" value={price} text={formatPrice(price)} field={label === 'TP1' ? 'tp1' : label === 'TP2' ? 'tp2' : label === t.analysis.entry ? 'entry' : 'stop'} />
                    </div>
                  );
                })}
              </div>
            );
          })() : (
            <>
            {signalState === 'ARMED' && entry !== null && !invalidTradePlan && (
              <div data-testid="pending-order" className="rounded-md border border-[var(--border-accent)] bg-[var(--bg-overlay)] p-3 text-xs">
                <p className="tabular-nums text-xs font-medium text-[var(--text-secondary)]">
                  {r.pending.title}
                </p>
                <p className="mt-1 tabular-nums text-sm font-semibold text-[var(--text-primary)]">
                  {r.pending.limitAt.replace('{price}', formatPrice(entry))}
                </p>
                <p className="mt-2 text-[var(--text-secondary)]">{r.pending.cancelIf}</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--text-primary)]/85">
                  {pendingInvalidation !== null && <li>{r.pending.cancelClose.replace('{price}', formatPrice(pendingInvalidation))}</li>}
                  {pendingTarget !== null && <li>{r.pending.cancelTarget.replace('{price}', formatPrice(pendingTarget))}</li>}
                  {watchPlan && <li>{r.pending.cancelExpiry.replace('{n}', String(watchPlan.validForCandles))}</li>}
                </ul>
              </div>
            )}

            <ul className="flex flex-col">
              {([
                ['current', t.analysis.currentPrice, currentPrice, null, 'text-[var(--text-secondary)]'],
                ['entry', t.analysis.entry, entry, null, 'text-[var(--text-primary)]'],
                ['stop', t.analysis.stopLoss, stopLoss, stopPercent === null ? null : `${formatSignedPercent(stopPercent)}${stopPips !== null ? ` · ${stopPips}p` : ''}`, 'text-[var(--signal-sell)]'],
                ['tp1', 'TP1', takeProfit1, takeProfit1Percent === null ? null : `${formatPositivePercent(takeProfit1Percent)}${tp1Pips !== null ? ` · ${tp1Pips}p` : ''}`, 'text-[var(--signal-buy)]'],
                ['tp2', 'TP2', takeProfit2, takeProfit2Percent === null ? null : `${formatPositivePercent(takeProfit2Percent)}${tp2Pips !== null ? ` · ${tp2Pips}p` : ''}`, 'text-[var(--signal-buy)]'],
              ] as const).map(([field, label, value, note, tone]) => value === null ? null : (
                <li key={field} className="flex items-center gap-2 border-b border-[var(--border-subtle)] py-2.5">
                  <span className={`flex-1 text-[13px] ${tone}`}>{label}</span>
                  <span className={`text-[15px] font-semibold tabular-nums ${tone}`}>{formatPrice(value)}</span>
                  {note ? <span key="note" className="ml-1 text-[11px] tabular-nums text-[var(--text-faint)]">{note}</span> : null}
                  <CopyPrice variant="icon" value={value} text={formatPrice(value)} field={field} className="ml-1" />
                </li>
              ))}
            </ul>

            {riskReward !== null ? (
              <div key="rr-grid" className="mt-2.5 grid grid-cols-2 gap-1.5">
                <div className="rounded-[10px] bg-[var(--bg-base)] px-3 py-2.5">
                  <p className="text-[11px] text-[var(--text-secondary)]">{riskRewardLabel}</p>
                  <p className={`text-base font-semibold tabular-nums ${riskRewardTone}`}>
                    {`${formatNumber(riskReward, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })} : 1`}
                  </p>
                  {!invalidTradePlan && tradeTone !== 'hold' && (rrTp1 !== null || rrTp2 !== null) && (
                    <p className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {[rrTp1 !== null ? `TP1 ${formatNumber(rrTp1, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })}` : null, rrTp2 !== null ? `TP2 ${formatNumber(rrTp2, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })}` : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                  {riskRewardLow && (
                    <p className="mt-0.5 text-[10px] font-semibold tabular-nums text-[var(--signal-sell)]">{r.rrBelowIdeal}</p>
                  )}
                </div>
                {riskReward > 0 ? (
                  <div key="be" className="rounded-[10px] bg-[var(--bg-base)] px-3 py-2.5">
                    <p className="text-[11px] text-[var(--text-secondary)]">{r.breakEvenAt}</p>
                    <p className="text-base font-semibold tabular-nums text-[var(--text-primary)]">{`${breakevenWinRate(riskReward)}%`}</p>
                  </div>
                ) : null}
              </div>
            ) : null}
            {/* Empate (02/12/2026): so conta, 1 / (1 + R). Ensina o que o R exige, sem prometer acerto. */}
            {riskReward !== null && riskReward > 0 ? (
              <p data-testid="breakeven-line" className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {r.breakeven
                  .replace('{r}', formatNumber(riskReward, language, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }))
                  .replace('{p}', String(breakevenWinRate(riskReward)))}
              </p>
            ) : null}

            <div className="mt-2.5 flex flex-col gap-1.5 text-[13px] leading-relaxed text-[var(--text-secondary)] empty:hidden">
              {/* Trava de coerencia: com R/R abaixo do ideal, nao exibir "entrar a mercado agora"
                  (contradiz o aviso). Mostra orientacao de aguardar recuo. */}
              {entryType && !invalidTradePlan && riskRewardLow && entryType.toLowerCase() === 'market' ? (
                <p key="caution" className="text-[var(--signal-hold)]">{r.entryCautionRRLow}</p>
              ) : entryCondition && !invalidTradePlan ? (
                <p key="condition">{entryCondition}</p>
              ) : null}
              {invalidationLevel !== null && invalidationLevel > 0 ? (
                <p key="inv">
                  <b className="font-semibold text-[var(--signal-sell)]">{`${t.analysis.invalidation}: `}</b>
                  <CopyPrice value={invalidationLevel} text={formatPrice(invalidationLevel)} field="invalidation" className="font-semibold tabular-nums text-[var(--signal-sell)]" />
                  {invalidationNote ? <span key="note">{` ${invalidationNote}`}</span> : null}
                </p>
              ) : null}
              {!proseHidden && (partialExitStrategy || hasStructuredExit) ? (
                <p key="partial">
                  <b className="font-semibold text-[var(--text-primary)]">{`${t.analysis.partialExit}: `}</b>
                  {partialExitStrategy ?? [tp1ClosePercent !== null ? `TP1 ${Math.round(tp1ClosePercent)}%` : null, tp2ClosePercent !== null ? `TP2 ${Math.round(tp2ClosePercent)}%` : null, breakevenTrigger ? `${t.analysis.breakeven}: ${breakevenTrigger}` : null].filter(Boolean).join(' · ')}
                </p>
              ) : null}
              {!proseHidden && alternativeScenario && !watchText?.planBRepeats ? (
                <p key="planb">
                  <b className="font-semibold text-[var(--text-primary)]">{`${t.analysis.planB}: `}</b>
                  {alternativeScenario}
                </p>
              ) : null}
              {sessionNote ? <p key="session" className="text-xs">{sessionNote}</p> : null}
            </div>

            {confluence ? (
              <div key="confluence" className="mt-2.5">
                <p className="text-[11px] font-semibold text-[var(--text-secondary)]">{t.analysis.confluence}</p>
                <span className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--fill-2)] px-[9px] py-[5px] text-xs font-semibold tabular-nums text-[var(--text-primary)]">{confluence.display}</span>
              </div>
            ) : null}
            </>
          )}
          </div>
        </section>
        )}
          {!isWaitVerdict && !invalidTradePlan && tradeTone !== 'hold' ? (
            <PositionSizingCalculator key="sizing" entry={entry} stopLoss={stopLoss} variant="card" />
          ) : null}
      {/* NO_TRADE com velas reais: os dois lados do preco, calculados pelo codigo. Analise antiga ou print: nada. */}
      {quickTop ? null : levelMapCard}

          {noTradeLayout && !quickTop ? readersCard : null}
          {noTradeLayout && !quickTop ? inputsCard : null}
          {/* Alertas do setup e o trade vindos do painel: com o topo curto fechado o alerta de um toque ja esta
              no topo, entao so voltam com a analise completa aberta. */}
          {sideInMain ? null : aside}
    </>
  );

  return (
    <div className="space-y-3.5">
      {/* ── Demo notice (subtle) ────────────────────────────────────── */}
      {isDemo && (
        <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-overlay)] px-4 py-2.5 text-xs text-[var(--text-secondary)]">
          <span>{r.demoBanner}</span>
          <a href="/dashboard/plans" className="ml-3 flex-shrink-0 font-semibold text-[var(--signal-buy)] hover:underline">
            {r.viewPlans}
          </a>
        </div>
      )}

      {historicalPrint ? (
        <div key="historical-print" role="status" data-testid="historical-print" className="rounded-xl border border-[var(--signal-hold-border)] bg-[var(--signal-hold-bg)] px-4 py-3 text-sm leading-relaxed text-[var(--text-primary)]">
          {historicalPrint.imagePrice !== null && historicalPrint.livePrice !== null
            ? t.analysis.historicalPrint
              .replace('{image}', formatPrice(historicalPrint.imagePrice))
              .replace('{live}', formatPrice(historicalPrint.livePrice))
            : t.analysis.historicalPrintNoPrices}
        </div>
      ) : null}

      <header className="flex flex-wrap items-end gap-2.5">
        <div className="mr-auto min-w-0">
          <div className="text-[13px] text-[var(--text-faint)]">
            {inRouter ? (
              <Link key="crumb" to={`${base}/trades`} className="hover:text-[var(--text-primary)]">{r.crumb}</Link>
            ) : (
              <span key="crumb">{r.crumb}</span>
            )}
          </div>
          <h1 className="tk-display mt-0.5 text-[28px] leading-tight">
            <span key="sym">{symbol}</span> <span key="tf" className="font-medium text-[var(--text-faint)]">{timeframe}</span>
          </h1>
        </div>
        {realCandles ? (
          <span key="real" className="inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-[13px] text-[var(--text-primary)]">
            <span className="h-[7px] w-[7px] rounded-full bg-[var(--signal-buy)]" />
            {r.realCandles}
          </span>
        ) : null}
      </header>

      {/* Grafico do Analysis.dc.html (09/12/2026): o print inteiro ocupa a area (object-contain,
          sem corte nem distorcao); veredito em vidro no canto, faixa do plano embaixo e o Ask
          abre por cima (data-ask-slot). Sem linhas do plano no print: nao se sabe onde ficam
          os precos na imagem da pessoa. */}
      <section
        data-testid="result-hero"
        data-ask-slot=""
        className={`relative overflow-hidden rounded-[24px] bg-[var(--chart-bg)] text-[var(--panel-fg)] shadow-[0_30px_70px_rgba(10,10,15,0.22)] ${phoneTop ? 'flex flex-col' : 'h-[540px] md:h-[620px]'}`}
      >
        <div key="chart-box" className={phoneTop ? 'relative order-last mt-3.5 h-[380px] flex-none' : 'contents'}>
        {imageUrl ? (
          <img
            key={printTab === 'previous' && previousPrint ? 'img-prev' : 'img'}
            src={String(printTab === 'previous' && previousPrint ? previousPrint.url : imageUrl)}
            alt={t.analysis.chartAnalyzed}
            className="absolute inset-0 h-full w-full object-contain"
          />
        ) : (
          <div key="noimg" className="absolute inset-0 flex items-center justify-center text-sm text-[var(--panel-muted)]">
            {t.analysis.imageUnavailable}
          </div>
        )}
        </div>

        {previousPrint && imageUrl ? (
          <div key="print-tabs" role="tablist" aria-label={t.analysis.chartAnalyzed} className="absolute right-3.5 top-3.5 z-[3] flex gap-1 rounded-[10px] bg-[var(--chart-chip)] p-[3px]">
            {(['current', 'previous'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={printTab === tab}
                onClick={() => setPrintTab(tab)}
                className={`rounded-lg px-2.5 py-[5px] text-xs transition-colors ${printTab === tab ? 'bg-[var(--panel-fg)] font-semibold text-[var(--chart-bg)]' : 'text-[var(--panel-muted)] hover:text-[var(--panel-fg)]'}`}
              >
                {tab === 'current'
                  ? <span key="c">{t.analysis.printCurrent}</span>
                  : <span key="p">{t.analysis.printPrevious.replace('{n}', String(previousPrint.version))}</span>}
              </button>
            ))}
          </div>
        ) : null}

        <div className={`z-[3] rounded-[18px] border border-[var(--chart-glass-ring)] bg-[var(--chart-glass)] px-[18px] py-4 backdrop-blur-[14px] ${phoneTop ? `relative mx-3.5 ${previousPrint && imageUrl ? 'mt-14' : 'mt-3.5'}` : `absolute left-3.5 max-w-[360px] max-md:right-3.5 max-md:max-w-none ${previousPrint && imageUrl ? 'top-14 md:top-3.5' : 'top-3.5'}`}`}>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--panel-muted)]">
            <span key="sym" className="tabular-nums">{symbol} {timeframe}</span>
            {strongRead ? <span key="strong-dot" aria-hidden="true">·</span> : null}
            {strongRead ? <span key="strong" data-testid="strong-read" title={r.codeSummary.strongReadNote}>{r.codeSummary.strongRead}</span> : null}
          </div>
          <div
            data-testid="signal-state"
            data-closed={watchClosed ? 'true' : undefined}
            className="mt-2 flex items-center gap-2.5"
          >
            <span aria-hidden="true" className="h-3 w-3 flex-none rounded-full" style={{ background: verdictDot }} />
            <span
              key={watchLayout && !historicalPrint ? `watch-${watchClosed ? watchStatus : watchLabel}` : 'state'}
              data-testid={watchLayout && !historicalPrint ? 'watch-headline-label' : undefined}
              className="text-[26px] font-bold leading-none tracking-[-0.05em] md:text-[32px]"
              style={watchLayout && !historicalPrint && !watchClosed && watchLabel && watchLabel !== 'wait' ? { color: watchLabel.startsWith('buy') ? 'var(--on-panel-buy-soft)' : 'var(--on-panel-sell-soft)' } : undefined}
            >
              {historicalPrint
                ? t.analysis.historicalPrintChip
                : watchLayout && watchLabel
                  ? (watchLabel === 'wait' ? t.pending.planLabel.wait : watchClosed ? t.pending.planStatus[watchStatus ?? 'unavailable'] : t.pending.planLabel[watchLabel])
                  : codeSummary ? r.codeSummary.label[codeSummary.action] : signalStateLabel(t.analysis, signalState, entrySide(watchPlan, analysisData.recommendation))}
            </span>
          </div>
          {watchLayout && !historicalPrint && watchLabel && watchLabel !== 'wait' ? (
            <div key="watch-plan-sub" data-testid="watch-plan-sub" className="mt-1.5 flex flex-col gap-0.5 text-[13px] leading-snug text-[var(--panel-fg)]">
              {watchClosed ? <span key="dir" data-testid="watch-plan-dir" className="font-semibold">{t.pending.planLabel[watchLabel]}</span> : null}
              {watchZone ? <span key="zone" data-testid="watch-plan-zone" className="tabular-nums">{t.pending.planZone.replace('{zone}', watchZone)}</span> : null}
              {!watchClosed ? (
                alertsEnabled && !sample && !isDemo && analysisData.id && analysisData.watch
                  ? <WatchOpenStatusLive key="live" analysisId={String(analysisData.id)} watch={analysisData.watch} now={now} />
                  : <WatchOpenStatus key="static" status={watchStatus} />
              ) : null}
            </div>
          ) : null}
          {watchText && !watchClosed && !quickTop ? <p key="watch" data-testid="watch-headline" className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-[var(--panel-fg)]">{watchText.headline}</p> : null}
          {isWaitVerdict && !watchLayout && !quickTop ? (
            // Explica o WAIT onde ele aparece: sem isto a pessoa le so a palavra e entende que a ferramenta nao respondeu.
            <p key="wait" className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-[var(--panel-muted)]">
              {/* No trade: o motivo do motor em uma linha (como "Readers disagreed" no modelo); sem motivo, a explicacao de sempre. */}
              {signalState === 'NO_TRADE' && typeof engineContract.no_trade_reason === 'string' && readMode.noTradeReason
                ? <span key="reason">{readMode.noTradeReason}</span>
                : <span key="explain">{signalState === 'WATCH' ? r.watchExplain : r.noTradeExplain}{changeItems.length > 0 ? ` ${r.waitExplainPlan}` : ''}</span>}
            </p>
          ) : null}
          <div className="mt-2.5 flex flex-wrap items-center gap-[5px] text-[11px] text-[var(--panel-fg)] empty:hidden">
            {!watchLayout ? (
              <span key="bias" className="rounded-full bg-[var(--chart-chip)] px-2 py-[3px]">
                {t.analysis.bias}: <strong className="font-semibold">{t.scenarioLabels[scenarioMeta.label]}</strong>
              </span>
            ) : null}
            {strategyFit ? (
              <span key="fit" title={r.strategyFitNote} className="rounded-full bg-[var(--chart-chip)] px-2 py-[3px]">
                {r.strategyFitTitle}: {STRATEGY_FIT_LABEL[strategyFit]}
              </span>
            ) : null}
            {riskProfileLabel ? <span key="profile" data-testid="risk-profile-label" className="rounded-full bg-[var(--chart-chip)] px-2 py-[3px]">{riskProfileLabel}</span> : null}
            {breakEvenText ? <span key="be" data-testid="risk-breakeven" className="rounded-full bg-[var(--chart-chip)] px-2 py-[3px] tabular-nums">{breakEvenText}</span> : null}
            {detectedSession ? <span key="session" className="rounded-full bg-[var(--chart-chip)] px-2 py-[3px] tabular-nums">{detectedSession.replace('_', ' ')}</span> : null}
          </div>
        </div>

        {phoneTop ? <div key="quick-phone" data-testid="quick-top-phone" className="relative z-[3] mx-3.5 mt-3.5">{quickTopSection}</div> : null}
        {/* Embaixo, dentro do grafico: a faixa do plano gravado. Sem plano, sem faixa. */}
        {stripEnter ? (
          <div key="strip-enter" data-testid="plan-strip" className="absolute inset-x-3 bottom-3 z-[3] grid grid-cols-[repeat(auto-fit,minmax(96px,1fr))] gap-2.5 rounded-2xl border border-[var(--chart-glass-ring)] bg-[var(--chart-glass)] px-3.5 py-3 tabular-nums backdrop-blur-[14px]">
            <div key="entry"><div className="text-[11px] font-medium text-[var(--panel-muted)]">{t.analysis.entry}</div><CopyPrice value={entry} text={formatPrice(entry)} field="entry" className="text-base font-semibold" /></div>
            <div key="stop"><div className="text-[11px] font-medium text-[var(--on-panel-sell)]">{t.analysis.stopLoss}</div><CopyPrice value={stopLoss} text={formatPrice(stopLoss)} field="stop" className="text-base font-semibold" /></div>
            <div key="tp1"><div className="text-[11px] font-medium text-[var(--on-panel-buy)]">TP1</div><CopyPrice value={takeProfit1} text={formatPrice(takeProfit1)} field="tp1" className="text-base font-semibold" /></div>
            {takeProfit2 !== null ? <div key="tp2"><div className="text-[11px] font-medium text-[var(--on-panel-buy)]">TP2</div><CopyPrice value={takeProfit2} text={formatPrice(takeProfit2)} field="tp2" className="text-base font-semibold" /></div> : null}
            {rr1 !== null ? <div key="rr"><div className="text-[11px] font-medium text-[var(--panel-muted)]">{r.rrTp1}</div><div className="text-base font-semibold">{fmt1(rr1)}</div></div> : null}
            {rr1 !== null ? <div key="be"><div className="text-[11px] font-medium text-[var(--panel-muted)]">{r.breakEvenAt}</div><div className="text-base font-semibold">{`${Math.ceil(100 / (1 + rr1))}%`}</div></div> : null}
          </div>
        ) : stripWatch ? (
          <div key="strip-watch" data-testid="plan-strip" className="absolute inset-x-3 bottom-3 z-[3] flex flex-wrap items-center gap-[18px] rounded-2xl border border-[var(--chart-glass-ring)] bg-[var(--chart-glass)] px-3.5 py-3 tabular-nums backdrop-blur-[14px]">
            <div><div className="text-[11px] text-[var(--panel-muted)]">{r.watchLevel}</div><CopyPrice value={stripWatch.entry} text={formatPrice(stripWatch.entry)} field="watch_level" className="text-lg font-semibold" /></div>
          </div>
        ) : null}
      </section>

      {/* Fileira de acoes do modelo: Follow setup, Save setup, I'm in this trade, Ask, Share card; "Read at" a direita. */}
      <div className="flex flex-wrap items-center gap-2">
        {followable ? (
          <FollowSetupButton key="follow" analysisId={String(analysisData.id)} recommendation={tradeTone === 'buy' ? 'BUY' : tradeTone === 'sell' ? 'SELL' : 'WAIT'} className={actionBtn} update={{ base }} />
        ) : null}
        {favorite ? (
          <button key="save" type="button" data-testid="favorite-button" aria-pressed={favorite.on} title={favorite.on ? t.trades.unfavorite : t.trades.favorite} onClick={favorite.toggle} className={actionBtn}>
            <Bookmark className={`h-3.5 w-3.5 ${favorite.on ? 'fill-current' : ''}`} />
            {favorite.on ? <span key="on">{r.saved}</span> : <span key="off">{r.save}</span>}
          </button>
        ) : null}
        {tradeAnchor ? (
          <button
            key="in"
            type="button"
            data-testid="in-trade-button"
            onClick={() => document.getElementById('your-trade')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
            className={actionBtn}
          >
            <span>{t.trade.markIn}</span>
          </button>
        ) : null}
        {showAsk ? (
          <button key="ask" type="button" data-testid="ask-chart-button" aria-label={t.askAnalysis.title} onClick={() => window.dispatchEvent(new Event(ASK_ANALYSIS_EVENT))} className={actionBtn}>
            <MessageCircle className="h-3.5 w-3.5" />
            <span>{r.askShort}</span>
          </button>
        ) : null}
        {/* Um composer so (09/12/2026): Read com a leitura; com o trade fechado, abre em One trade. Demo anonima nao compartilha. */}
        {!isDemo && !sample && (closedTrade || !invalidTradePlan) ? (
          <ShareComposerButton
            key="share"
            source="analysis"
            seed={closedTrade ? [closedTrade] : []}
            start={closedTrade ? { mode: 'single', id: closedTrade.id } : { mode: 'read' }}
            read={invalidTradePlan ? null : shareData}
            label={closedTrade ? t.analysis.share.shareResult : r.shareCard}
            className={actionBtn}
          />
        ) : null}
        <span key="time" className="ml-auto whitespace-nowrap text-xs tabular-nums text-[var(--text-faint)]">{r.readAt.replace('{time}', formattedTimestamp)}</span>
      </div>

      {invalidTradePlan && (
        <Alert className="border-[var(--signal-sell)] bg-[var(--signal-sell-bg)]" role="alert">
          <AlertTriangle className="h-4 w-4 text-[var(--signal-sell)]" />
          <AlertDescription className="font-semibold text-[var(--signal-sell)]">
            {r.invalidTradePlan}
          </AlertDescription>
        </Alert>
      )}

      {unverifiedMtfAlignment && (
        <Alert className="border-[var(--signal-hold-border)] bg-[var(--signal-hold-bg)]" role="alert">
          <AlertTriangle className="h-4 w-4 text-[var(--signal-hold)]" />
          <AlertDescription className="text-[var(--signal-hold)]">
            {t.analysis.mtfEvidenceWarning}
          </AlertDescription>
        </Alert>
      )}

      <div className="flex flex-col gap-3.5 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-3.5">
          {/* WATCH encerrado: o nivel e o desfecho no topo da coluna. Aberto, o plano e o Key levels
              da coluna direita (ResultWatch.dc.html, 11/12/2026). */}
          {watchLayout && watchPlan && watchText && watchClosed ? (
            <WatchPlanCard
              key="watch-plan"
              plan={watchPlan}
              levels={watchLevels}
              currentPrice={currentPrice}
              symbol={symbol}
              formatPrice={formatPrice}
              condition={watchText.condition}
              watch={analysisData.watch}
              closed
              now={now}
              footer={entryLogFor && isWatchLevels(watchLevels) ? (
                <WatchEntryLog analysisId={entryLogFor} plan="level" levels={watchLevels} entry={watchEntry} onChange={setWatchEntry} formatPrice={formatPrice} base={base} closed />
              ) : null}
            />
          ) : null}
          {quickTop && !phoneTop ? quickTopSection : null}
          {/* Zonas fortes e cenarios: logo abaixo do topo (etiqueta e topo curto), sem empurrar o topo. */}
          {zoneScenarios ? <StrongZonesCard key="zones" data={zoneScenarios} formatPrice={formatPrice} levels={zonePlanLevels} /> : null}
          {sideInMain ? (
            <div key="quick-side" data-testid="quick-side" className="grid gap-3.5 empty:hidden lg:grid-cols-2 lg:items-start">{asideContent}</div>
          ) : null}
          {wrapFull(<>
          {/* Resumo executivo do Analysis.dc.html: a leitura, a linha do codigo e os chips do plano
              anterior e da estrategia; o guia de leitura fecha o cartao. */}
          <section data-testid="summary-card" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]">
            {summaryBlock}
            {continuationLine || strategyFit ? (
              <div key="chips" className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                {continuationLine ? (
                  <span key="cont" className="inline-flex items-center gap-1.5 rounded-[12px] bg-[var(--fill-2)] px-2.5 py-[5px]">
                    <History className="h-[13px] w-[13px] flex-none" aria-hidden="true" />
                    <span data-testid="setup-continuation">
                      {continuationLine}
                      {typeof continuation?.reason === 'string' && continuation.reason.trim() ? ` · ${continuation.reason.trim().slice(0, 180)}` : ''}
                    </span>
                  </span>
                ) : null}
                {strategyFit ? (
                  <span key="fit" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--fill-2)] px-2.5 py-[5px]">
                    <SlidersHorizontal className="h-[13px] w-[13px]" aria-hidden="true" />
                    {r.strategyFitTitle}
                    <span aria-hidden="true">·</span>
                    <b className="font-semibold text-[var(--text-primary)]">{STRATEGY_FIT_LABEL[strategyFit]}</b>
                  </span>
                ) : null}
              </div>
            ) : null}
            {/* A nota da estrategia precisa ser lida, nao descoberta no hover. */}
            {strategyFit ? (
              <p key="fit-note" className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {strategyFitReason ? <span key="reason">{`${strategyFitReason} `}</span> : null}
                <span key="note">{r.strategyFitNote}</span>
              </p>
            ) : null}
            {readingGuide ? (
              <div key="why" data-testid="why-card" className="mt-3.5 border-t border-[var(--border-subtle)] pt-3.5">{readingGuide}</div>
            ) : null}
          </section>

          {noTradeLayout && !quickTop ? null : readersCard}

          {/* What would change my mind: entrada, onde a leitura morre, cenario alternativo e
              por que nao o outro lado, so com o que o motor gravou. Sem campo, sem cartao. */}
          {!watchLayout && leftChangeItems.length > 0 ? (
            <section
              key="change"
              data-testid="change-mind"
              className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]"
            >
              <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <span>{r.flipTitle}</span>
              </h3>
              <div className="mt-2.5 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2">
                {leftChangeItems.map((item) => (
                  <div key={item.key} className="rounded-[12px] bg-[var(--bg-base)] p-3">
                    <p className={`text-[11px] font-semibold ${item.key === 'dies' ? 'text-[var(--signal-sell)]' : 'text-[var(--text-secondary)]'}`}>{item.label}</p>
                    <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-primary)]">{item.text}</p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {watchLayout && watchPlan && watchText ? (
            <span key="why" className="contents">
          {!watchClosed && watchText.whyWait.length > 0 && <Card data-testid="watch-why-changes" className="surface-terminal rounded-[18px] fade-in-stagger" style={{ animationDelay: '50ms' }}>
            <CardContent className="p-5 md:p-6">
              {watchText.whyWait.length > 0 ? (
                <section key="why" data-testid="watch-why">
                  <h4 className="tk-display text-[15px] text-[var(--text-primary)]">{r.watch.whyWaitTitle}</h4>
                  <ul className="mt-2 space-y-1.5 text-sm leading-relaxed text-[var(--text-primary)]/85">
                    {watchText.whyWait.map((item) => (
                      <li key={item} className="flex items-start gap-2">
                        <span className="mt-[9px] h-1 w-1 flex-shrink-0 rounded-full bg-[var(--text-muted)]" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </CardContent>
          </Card>}

            </span>
          ) : null}
      {/* Painel tecnico na ordem do Analysis.dc.html; cada secao some sem dado. */}
      <section data-testid="technical-panel" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 pb-1 pt-1.5">
        <h3 className="flex items-center gap-2 px-1 pb-2.5 pt-3 text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">
          <Zap className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
          {t.analysis.technicalPanel}
        </h3>
        <Accordion
          type="multiple"
          defaultValue={['live-market', 'calendar', ...(!proseHidden ? ['market-structure'] : sample ? ['sessions'] : [])]}
          className="w-full border-t border-[var(--border-subtle)]"
        >
                {hasLiveMarket && liveMarket && (
                <AccordionItem value="live-market" className="border-[var(--border-subtle)]">
                    <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                      <span className="flex items-center gap-2">
                      {t.analysis.liveMarket.title}
                      </span>
                    </AccordionTrigger>
                    <AccordionContent>
                      <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                        {liveMarket.fundingRatePercent !== null && (
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-overlay)] p-2">
                            <p className="text-[var(--text-secondary)]">{t.analysis.liveMarket.fundingRate}</p>
                            <p className={`tabular-nums font-semibold ${liveMarket.fundingRatePercent >= 0 ? 'text-[var(--signal-buy)]' : 'text-[var(--signal-sell)]'}`}>
                              {`${liveMarket.fundingRatePercent >= 0 ? '+' : ''}${formatNumber(liveMarket.fundingRatePercent, language, { minimumFractionDigits: 4, maximumFractionDigits: 4, useGrouping: false })}%`}
                            </p>
                          </div>
                        )}
                        {liveMarket.longShortRatio !== null && (
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-overlay)] p-2">
                            <p className="text-[var(--text-secondary)]">{t.analysis.liveMarket.longShort}</p>
                            <p className="tabular-nums font-semibold text-[var(--text-primary)]">
                              {formatNumber(liveMarket.longShortRatio, language, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })}
                              {liveMarket.longAccountPercent !== null && liveMarket.shortAccountPercent !== null && (
                                <span className="ml-1 text-[10px] text-[var(--text-secondary)]">
                                  ({liveMarket.longAccountPercent}% / {liveMarket.shortAccountPercent}%)
                                </span>
                              )}
                            </p>
                          </div>
                        )}
                        {liveMarket.openInterest !== null && (
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-overlay)] p-2">
                            <p className="text-[var(--text-secondary)]">{t.analysis.liveMarket.openInterest}</p>
                            <p className="tabular-nums font-semibold text-[var(--text-primary)]">
                              {liveMarket.openInterest.toLocaleString(LOCALES[language], { maximumFractionDigits: 0 })}
                            </p>
                          </div>
                        )}
                        {liveMarket.fearGreedValue !== null && (
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-overlay)] p-2">
                            <p className="text-[var(--text-secondary)]">{t.analysis.liveMarket.fearGreed}</p>
                            <p className={`tabular-nums font-semibold ${liveMarket.fearGreedValue >= 55 ? 'text-[var(--signal-buy)]' : liveMarket.fearGreedValue <= 45 ? 'text-[var(--signal-sell)]' : 'text-[var(--signal-hold)]'}`}>
                              {liveMarket.fearGreedValue}
                              {liveMarket.fearGreedClassification && (
                                <span className="ml-1 text-[10px] text-[var(--text-secondary)]">{liveMarket.fearGreedClassification}</span>
                              )}
                            </p>
                          </div>
                        )}
                      </div>
                      {liveReadings.length > 0 && (
                        <ul className="mt-2 space-y-1 border-t border-[var(--border-subtle)] pt-2">
                          {liveReadings.map((r, i) => (
                            <li key={i} className="flex items-start gap-1.5 text-[11px] text-[var(--text-secondary)]">
                              <span className="mt-0.5 flex-shrink-0 text-[var(--signal-hold)]">▸</span>
                              <span>{r}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {liveMarket.binanceSymbol && (
                        <p className="mt-2 text-[10px] text-[var(--text-secondary)]">
                          Binance {liveMarket.binanceSymbol} · alternative.me
                        </p>
                      )}
                    </AccordionContent>
                  </AccordionItem>
                )}
                {!sample && (
                <AccordionItem value="calendar" className="border-[var(--border-subtle)]">
                    <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                      <span className="flex items-center gap-2">
                      {t.analysis.economicEvents}
                        {calEvents.some((e) => e.impact === 'High' && (e.minutesUntil ?? 999) <= 60 && eventInPlan(e.minutesUntil)) && (
                          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 tabular-nums text-xs font-medium text-[var(--tone-warn-2)]">
                            {r.calHighImpactBadge}
                          </span>
                        )}
                      </span>
                    </AccordionTrigger>
                    <AccordionContent>
                      {calLoading ? (
                        <p className="text-xs text-[var(--text-secondary)]">{r.calChecking}</p>
                      ) : calUnreliable ? (
                        // NUNCA mostrar o "✅ limpo" aqui: quando a fonte falhou,
                        // events==[] não significa "sem notícia", significa "não
                        // sabemos". Bug real encontrado em 25/08/2026 — a tela
                        // afirmava tranquilidade que o backend não tinha checado.
                        <p className="text-xs text-[var(--tone-warn-2)]">{r.calUnavailable}</p>
                      ) : calEvents.length === 0 ? (
                        <p className="text-xs text-[var(--text-secondary)] opacity-60">
                          {t.analysis.noHighImpactEvents}
                        </p>
                      ) : (
                        <div>
                          {/* Uma linha por evento (09/12/2026): nome, moeda, impacto e tempo; 3 visiveis. */}
                          <ul data-testid="calendar-events" className="divide-y divide-[var(--border-subtle)] rounded-xl bg-[var(--fill-2)] px-3">
                          {(allEvents ? calEvents : calEvents.slice(0, 3)).map((ev, i) => {
                            const isHigh = ev.impact === 'High';
                            const isJustHappened = (ev.minutesUntil ?? 0) < 0;
                            let timeLabel = '';
                            if (isJustHappened) {
                              timeLabel = r.calAgo.replace('{t}', `${Math.abs(ev.minutesUntil ?? 0)}min`);
                            } else if ((ev.minutesUntil ?? 0) < 60) {
                              timeLabel = r.calIn.replace('{t}', `${ev.minutesUntil}min`);
                            } else {
                              const h = Math.floor((ev.minutesUntil ?? 0) / 60);
                              const m = (ev.minutesUntil ?? 0) % 60;
                              timeLabel = r.calIn.replace('{t}', `${h}h${m > 0 ? ` ${m}min` : ''}`);
                            }
                            const affects = isHigh && !isJustHappened && eventInPlan(ev.minutesUntil);
                            return (
                              <li key={i} className="flex items-center gap-2.5 py-2.5 text-[13px]" title={affects ? r.calMayAffect : undefined}>
                                <span className="w-8 flex-none tabular-nums text-xs font-semibold text-[var(--text-faint)]">{ev.country}</span>
                                <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]">{ev.title}</span>
                                {affects ? (
                                  <span key="affects" className="flex-none text-[var(--signal-hold)]">
                                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span className="sr-only">{r.calMayAffect}</span>
                                  </span>
                                ) : null}
                                <span className={`flex-none rounded-full px-2 py-0.5 text-[11px] font-semibold ${isHigh ? 'bg-[var(--signal-sell-bg)] text-[var(--signal-sell)]' : 'bg-[var(--bg-card)] text-[var(--text-secondary)]'}`}>
                                  {isHigh ? r.highImpact : r.medImpact}
                                </span>
                                <span className="w-[72px] flex-none text-right tabular-nums text-xs text-[var(--text-secondary)]">{timeLabel}</span>
                              </li>
                            );
                          })}
                          </ul>
                          {calEvents.length > 3 && !allEvents ? (
                            <button
                              key="all-events"
                              type="button"
                              onClick={() => setAllEvents(true)}
                              className="mt-2 text-xs font-semibold text-[var(--text-primary)] underline-offset-2 hover:underline"
                            >
                              {r.calShowAll.replace('{n}', String(calEvents.length))}
                            </button>
                          ) : null}
                        </div>
                      )}
                    </AccordionContent>
                  </AccordionItem>
                )}
                {readMode.location && (
                <AccordionItem value="where-price" className="border-[var(--border-subtle)]">
                    <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                      <span className="flex items-center gap-2">
                      {r.readMode.whereTitle}
                      </span>
                    </AccordionTrigger>
                    <AccordionContent>
                      <WherePriceIs data={readMode} formatPrice={formatPrice} />
                    </AccordionContent>
                  </AccordionItem>
                )}
                <AccordionItem value="sessions" className="border-[var(--border-subtle)]">
                  <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                    <span className="flex items-center gap-2">
                      {t.analysis.marketSessions}
                    </span>
                  </AccordionTrigger>
                  <AccordionContent>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {openSessions.map((s) => (
                        <span
                          key={s.abbr}
                          className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 tabular-nums text-xs ${
                            s.open
                              ? 'border-[var(--signal-buy-border)] bg-[var(--signal-buy-bg)] text-[var(--signal-buy)]'
                              : 'border-[var(--border-subtle)] text-[var(--text-secondary)] opacity-40'
                          }`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${s.open ? 'bg-[var(--signal-buy)]' : 'bg-[var(--text-secondary)]'}`} />
                          {s.abbr} · {sessionLabels[s.abbr] ?? s.name}
                        </span>
                      ))}
                    </div>
                    <p className="mt-2 text-xs text-[var(--text-secondary)] opacity-50">
                      {t.analysis.sessionNote}
                    </p>
                  </AccordionContent>
                </AccordionItem>
                {!proseHidden && (
                <AccordionItem value="market-structure" className="border-[var(--border-subtle)]">
                  <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                    <span className="flex items-center gap-2">
                      {t.analysis.marketStructure}
                    </span>
                  </AccordionTrigger>
                  <AccordionContent className="space-y-4">
                    {/* Grade rótulo/valor, o mesmo desenho dos Operation Levels.
                        Antes eram <p> soltos com "Rótulo: valor" no meio da
                        frase: o olho não tinha coluna para descer. */}
                    <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-2">
                      {structureRows.map((row) => (
                        <div key={row.key} className="bg-[var(--bg-elevated)] px-3 py-2.5">
                          <dt className="tabular-nums text-xs text-[var(--text-tertiary)]">
                            {row.label}
                          </dt>
                          <dd
                            className={`mt-1 text-sm leading-relaxed ${
                              row.tone === 'buy'
                                ? 'text-[var(--signal-buy)]'
                                : row.tone === 'sell'
                                  ? 'text-[var(--signal-sell)]'
                                  : row.tone === 'hold'
                                    ? 'text-[var(--signal-hold)]'
                                    : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {row.value}
                          </dd>
                        </div>
                      ))}
                    </dl>

                    {/* Checklist. Dois critérios é o piso para valer a pena
                        estruturar; abaixo disso o parágrafo cru é mais honesto
                        do que uma lista de um item só. */}
                    {checklist.items.length >= 2 ? (
                      <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-3 py-2">
                          <span className="tabular-nums text-xs text-[var(--text-tertiary)]">
                            {t.analysis.structureValidation}
                          </span>
                          {checklist.scoreMismatch ? (
                            <span className="tabular-nums text-xs text-[var(--signal-hold)]">
                              {t.analysis.checklistScoreMismatch}
                            </span>
                          ) : checklist.score ? (
                            <span className="tabular-nums text-xs text-[var(--text-primary)]">
                              {checklist.score}
                            </span>
                          ) : null}
                        </div>
                        <ul className="divide-y divide-[var(--border-subtle)]">
                          {checklist.items.map((item, index) => (
                            <li
                              key={`${item.label}-${index}`}
                              className="flex items-start gap-2.5 px-3 py-2.5 text-sm"
                            >
                              <span
                                className={`mt-px flex-shrink-0 tabular-nums text-xs ${
                                  item.notApplicable ? 'text-[var(--text-tertiary)]' : item.warning ? 'text-[var(--signal-hold)]' : item.ok ? 'text-[var(--signal-buy)]' : 'text-[var(--signal-sell)]'
                                }`}
                              >
                                {item.notApplicable ? '-' : item.warning ? '!' : item.ok ? '✓' : '✕'}
                              </span>
                              <span className="text-[var(--text-secondary)] leading-relaxed">
                                {item.label ? (
                                  <strong className="font-medium text-[var(--text-primary)]">{item.label}</strong>
                                ) : null}
                                {item.detail ? <span>{`${item.label ? ' ' : ''}${item.detail}`}</span> : null}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : structureValidation ? (
                      <p className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 text-sm leading-relaxed text-[var(--text-secondary)]">
                        {structureValidation}
                      </p>
                    ) : null}
                  </AccordionContent>
                </AccordionItem>
                )}
                {!proseHidden && (
                <AccordionItem value="technical-analysis" className="border-[var(--border-subtle)]">
                  <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                    <span className="flex items-center gap-2">
                      {t.analysis.technicalAnalysis}
                    </span>
                  </AccordionTrigger>
                  <AccordionContent className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--text-secondary)]">
                    {codeSummaryView && modelSummary ? `${modelSummary}\n\n` : ''}{technicalAnalysis}
                  </AccordionContent>
                </AccordionItem>
                )}
                {!proseHidden && (
                <AccordionItem value="patterns" className="border-[var(--border-subtle)]">
                  <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                    <span className="flex items-center gap-2">
                      {t.analysis.identifiedPatterns}
                    </span>
                  </AccordionTrigger>
                  <AccordionContent>
                    {/* Lista, não etiqueta. Cada padrão é uma frase inteira, e
                        etiqueta de largura variável com uma frase dentro vira
                        colcha de retalhos — era o que estava na tela. */}
                    {patternItems.length > 0 ? (
                      <ul className="space-y-2 text-sm text-[var(--text-secondary)]">
                        {patternItems.map((item, index) => (
                          <li key={`${item}-${index}`} className="flex items-start gap-2.5">
                            <span className="mt-[7px] h-1 w-1 flex-shrink-0 rounded-full bg-[var(--text-muted)]" />
                            <span className="leading-relaxed">{item}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-[var(--text-secondary)]">{t.analysis.noPatterns}</p>
                    )}
                  </AccordionContent>
                </AccordionItem>
                )}
                {!proseHidden && (
                <AccordionItem value="indicators" className="border-[var(--border-subtle)]">
                  <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                    <span className="flex items-center gap-2">
                      {t.analysis.keyIndicators}
                    </span>
                  </AccordionTrigger>
                  <AccordionContent>
                    {keyIndicatorsText ? (
                      <p className="text-sm leading-relaxed text-[var(--text-secondary)]">{keyIndicatorsText}</p>
                    ) : (
                      <p className="text-sm text-[var(--text-secondary)]">{t.analysis.noIndicators}</p>
                    )}
                  </AccordionContent>
                </AccordionItem>
                )}
                {!proseHidden && (
                <AccordionItem value="risk-factors" className="border-[var(--border-subtle)]">
                  <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                    <span className="flex items-center gap-2">
                      {t.analysis.riskFactors}
                    </span>
                  </AccordionTrigger>
                  <AccordionContent>
                    {riskItems.length > 0 ? (
                      <ul className="space-y-2 text-sm text-[var(--text-secondary)]">
                        {riskItems.map((item, index) => (
                          <li key={`${item}-${index}`} className="flex items-start gap-2">
                            <span className="mt-0.5 flex-shrink-0 text-[var(--signal-sell)]">●</span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-[var(--text-secondary)]">{t.analysis.noRiskFactors}</p>
                    )}
                  </AccordionContent>
                </AccordionItem>
                )}
                {!proseHidden && (partialExitStrategy || hasStructuredExit) && (
                <AccordionItem value="exit-plan" className="border-[var(--border-subtle)]">
                    <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                      <span className="flex items-center gap-2">
                      {t.analysis.partialExit}
                      </span>
                    </AccordionTrigger>
                    <AccordionContent className="text-sm leading-relaxed text-[var(--text-secondary)]">
                      {hasStructuredExit && (
                        <div className="mb-2 flex flex-wrap gap-2">
                          {tp1ClosePercent !== null && (
                            <span className="rounded-full border border-[var(--signal-buy)]/30 bg-[var(--signal-buy-bg)] px-2.5 py-1 tabular-nums text-xs text-[var(--signal-buy)]">
                              TP1: {Math.round(tp1ClosePercent)}%
                            </span>
                          )}
                          {tp2ClosePercent !== null && (
                            <span className="rounded-full border border-[var(--signal-buy)]/30 bg-[var(--signal-buy-bg)] px-2.5 py-1 tabular-nums text-xs text-[var(--signal-buy)]">
                              TP2: {Math.round(tp2ClosePercent)}%
                            </span>
                          )}
                          {breakevenTrigger && (
                            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-overlay)] px-2.5 py-1 text-xs text-[var(--text-secondary)]">
                              {t.analysis.breakeven}: {breakevenTrigger}
                            </span>
                          )}
                        </div>
                      )}
                      {partialExitStrategy && (
                        <div className="rounded-md border border-[var(--signal-buy)]/20 bg-[var(--signal-buy-bg)] p-3">
                          {partialExitStrategy}
                        </div>
                      )}
                      <p className="mt-2 text-xs text-[var(--text-tertiary)]">
                        {t.analysis.exitPlanOptional}
                      </p>
                    </AccordionContent>
                  </AccordionItem>
                )}
                {!proseHidden && alternativeScenario && !watchText?.planBRepeats && (
                <AccordionItem value="plan-b" className="border-[var(--border-subtle)]">
                    <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                      <span className="flex items-center gap-2">
                      {t.analysis.planB}
                      </span>
                    </AccordionTrigger>
                    <AccordionContent className="text-sm leading-relaxed text-[var(--text-secondary)]">
                      <div className="rounded-md border border-amber-500/20 bg-amber-500/5 p-3">
                        {alternativeScenario}
                      </div>
                    </AccordionContent>
                  </AccordionItem>
                )}
                {!proseHidden && whyNotOpposite && (
                <AccordionItem value="opposite" className="border-[var(--border-subtle)]">
                    <AccordionTrigger className="text-sm font-semibold hover:no-underline">
                      <span className="flex items-center gap-2">
                      {t.analysis.whyNotOpposite}
                      </span>
                    </AccordionTrigger>
                    <AccordionContent className="text-sm leading-relaxed text-[var(--text-secondary)]">
                      {whyNotOpposite}
                    </AccordionContent>
                  </AccordionItem>
                )}
        </Accordion>
      </section>
      {/* O que o mercado fez com o plano 48h depois (sweeper). So plano real
          da pessoa: exemplo fixo tem o proprio "depois" e demo nao e medida. */}
      {!sample && !isDemo && !isWaitVerdict && !invalidTradePlan && analysisData.id && analysisData.createdAt && (
        <MarketResultCard
          analysisId={analysisData.id}
          createdAt={analysisData.createdAt}
          marketOutcome={analysisData.marketOutcome}
          marketTp1R={analysisData.marketTp1R}
          marketTp2Hit={analysisData.marketTp2Hit}
        />
      )}

      {quickTop && sideChangeCard ? sideChangeCard : null}
      {quickTop && levelMapCard ? levelMapCard : null}
      {quickTop && watchSizingCard ? watchSizingCard : null}
      {quickTop && watchChangesCard ? watchChangesCard : null}
      {noTradeLayout && !quickTop ? null : inputsCard}
          </>)}
      {leftFooter}
        </div>

        <div data-testid="result-aside" className="flex w-full min-w-0 flex-col gap-3.5 empty:hidden lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:w-[360px] lg:flex-none lg:overflow-y-auto lg:overscroll-contain">
        {sideInMain ? null : asideContent}
        </div>
      </div>
    </div>
  );
};

export default AnalysisResult;
