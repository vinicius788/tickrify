import { useDropzone } from 'react-dropzone';
import { Card } from '@/components/ui/card';
import { UploadCloud, X, Plus, Layers, Info, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { track } from '@/lib/analytics';
import { shrinkChartImage } from '@/lib/chart-image';
import { CHART_ACCEPT, MAX_CHART_BYTES, chartFileError } from '@/lib/chart-upload';
import { markSharedChartUsed, sharedChartFromShareSheet } from '@/lib/push';
import { TIMEFRAMES } from './StrategyProfile';

interface NewAnalysisProps {
  onStartAnalysis: (
    imageUrl: string | null,
    imageFile: File | null,
    htfBase64Images?: string[],
    analysisType?: 'quick' | 'deep',
  ) => void;
  /** Multi-timeframe (top-down) é recurso de assinante. No grátis/demo fica oculto. */
  allowHigherTimeframes?: boolean;
  /**
   * Atualizacao de um setup acompanhado (12/10/2026): o mesmo envio de sempre,
   * com o setup no topo e o custo real antes de enviar.
   */
  setupUpdate?: SetupUpdateContext | null;
  /**
   * Ativos do My assets (10/11/2026): a pessoa pode dizer qual e este grafico.
   * O motor so usa se a leitura da imagem nao achar o ativo ou o tempo grafico.
   */
  assetChoices?: AssetChoices | null;
  /** Ativo ja escolhido ao chegar (link do My assets ou do alerta): `?asset=XAUUSD`. */
  initialAsset?: string | null;
  onAssetHintChange?: (hint: AssetHintChoice | null) => void;
}

export interface AssetChoices {
  symbols: string[];
  timeframe: string;
  timeframes: string[];
}
export interface AssetHintChoice {
  symbol: string;
  timeframe: string;
}

export interface SetupUpdateContext {
  title: string;
  detail: string | null;
  hint: string;
  /** Custo real desta analise (ticks do assinante ou gratis restantes). */
  costLine: (deep: boolean) => string;
  cancelLabel: string;
  onCancel: () => void;
}

/** `deep` null: o custo vai junto do botao (tela de revisao), nao aqui. */
const SetupUpdateBanner = ({ context, deep }: { context: SetupUpdateContext; deep: boolean | null }) => (
  <Card className="flex flex-col gap-2 border border-[var(--border-accent)] bg-[var(--bg-card)] px-4 py-3.5">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <p className="text-sm font-semibold text-[var(--text-primary)]">{context.title}</p>
      <button
        type="button"
        onClick={context.onCancel}
        className="text-xs text-[var(--text-secondary)] underline-offset-2 hover:text-[var(--text-primary)] hover:underline"
      >
        {context.cancelLabel}
      </button>
    </div>
    {context.detail ? <p className="text-xs leading-relaxed text-[var(--text-primary)]/85">{context.detail}</p> : null}
    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{context.hint}</p>
    {deep === null ? null : <p className="tabular-nums text-[11px] text-[var(--text-primary)]">{context.costLine(deep)}</p>}
  </Card>
);

/** Prints extras por papel (top-down): 0 = tempo maior (direcao), 1 = tempo do meio (setup). */
/** `tf`: tempo que a pessoa marcou no print (so para o aviso; nao vai ao motor). */
type ExtraChart = { file: File; url: string; tf: string | null } | null;
const EXTRA_SLOTS = ['direction', 'setup'] as const;
/** Atalho de colar do aparelho: fora do Mac/iOS o texto diz Ctrl+V (no Windows, Win+V abre o historico). */
const PASTE_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? '⌘V' : 'Ctrl+V';

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

const NewAnalysis = ({ onStartAnalysis, allowHigherTimeframes = true, setupUpdate = null, assetChoices = null, initialAsset = null, onAssetHintChange }: NewAnalysisProps) => {
  const { t } = useLanguage();
  const u = t.analysis.upload;
  const [mainFile, setMainFile] = useState<File | null>(null);
  const [mainPreview, setMainPreview] = useState<string | null>(null);
  const [htf, setHtf] = useState<ExtraChart[]>([null, null]);
  const [guideOpen, setGuideOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [deep, setDeep] = useState(false);

  const [readError, setReadError] = useState(false);
  const [fileError, setFileError] = useState<'uploadFormat' | 'uploadSize' | 'uploadMultiple' | null>(null);

  // Copia a imagem para a memoria no momento da escolha. No Android, o arquivo
  // escolhido do Google Fotos ou de pasta na nuvem pode deixar de ser legivel
  // ate o envio: o fetch falha em ~70 ms com "Failed to fetch", a tela diz
  // "sem internet" e o reenvio usa o mesmo arquivo quebrado (27/09/2026: um
  // usuario tentou 4 vezes e desistiu). Lendo aqui, o envio usa a copia, e se
  // nem aqui der para ler, a pessoa recebe o motivo certo.
  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    const file = acceptedFiles[0];
    if (!file) return;
    const error = chartFileError(file);
    setFileError(error);
    if (error) return;
    let copy: File;
    try {
      const bytes = await file.arrayBuffer();
      copy = new File([bytes], file.name || 'chart.png', {
        type: file.type || 'image/png',
        lastModified: file.lastModified,
      });
    } catch (err) {
      track('upload_read_failed', {
        surface: 'dashboard',
        fileType: file.type || null,
        fileBytes: file.size ?? null,
        errorName: err instanceof Error ? err.name : null,
      });
      setReadError(true);
      return;
    }
    setReadError(false);
    setMainFile(copy);
    setMainPreview(URL.createObjectURL(copy));
  }, []);

  // Print compartilhado de outro app (Android, app instalado): o sw.js guardou a
  // imagem e abriu /dashboard/new?shared=1. Entra como se a pessoa tivesse escolhido.
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('shared')) return;
    let active = true;
    void sharedChartFromShareSheet().then((file) => {
      if (!active || !file) return;
      markSharedChartUsed();
      track('shared_chart_received', { fileType: file.type || null });
      void onDrop([file]);
    });
    return () => {
      active = false;
    };
  }, [onDrop]);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    onDropRejected: (rejections) => {
      setReadError(false);
      const codes = rejections.flatMap((r) => r.errors.map((e) => e.code));
      setFileError(codes.includes('file-too-large') ? 'uploadSize' : codes.includes('too-many-files') ? 'uploadMultiple' : 'uploadFormat');
    },
    accept: CHART_ACCEPT,
    multiple: false,
    maxSize: MAX_CHART_BYTES,
  });

  const setSlot = (slot: number, value: ExtraChart) => setHtf((prev) => prev.map((h, i) => (i === slot ? value : h)));

  const pushHtf = (slot: number, file: File | undefined | null) => {
    if (!file) return;
    const error = chartFileError(file);
    setFileError(error);
    if (!error) setSlot(slot, { file, url: URL.createObjectURL(file), tf: null });
  };

  const addHtf = (slot: number) => (e: ChangeEvent<HTMLInputElement>) => {
    pushHtf(slot, e.target.files?.[0]);
    e.target.value = '';
  };

  const extraCharts = htf.filter((h): h is NonNullable<ExtraChart> => h !== null);

  // Colar print (Ctrl/Cmd+V) em qualquer lugar da tela, na ordem: principal, depois os
  // espacos extras vazios (assinante). Tudo cheio: o principal e trocado so para quem
  // nao tem extras; com extras cheios a pessoa tira um no X antes.
  // So reage a imagem; texto colado num campo segue normal.
  useEffect(() => {
    if (submitting) return;
    const onPaste = (e: ClipboardEvent) => {
      // Print (Ctrl/Cmd+V depois de capturar) vem em `items`; arquivo copiado no
      // Explorer/Finder pode vir so em `files`.
      const file =
        Array.from(e.clipboardData?.items ?? [])
          .find((i) => i.kind === 'file' && i.type.startsWith('image/'))
          ?.getAsFile() ??
        Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      const freeSlot = allowHigherTimeframes ? htf.findIndex((h) => h === null) : -1;
      const target = !mainFile || !allowHigherTimeframes ? 'main' : freeSlot >= 0 ? EXTRA_SLOTS[freeSlot] : null;
      if (!target) return;
      track('chart_pasted', { surface: 'dashboard', slot: target, fileType: file.type || null });
      if (target === 'main') void onDrop([file]);
      else pushHtf(freeSlot, file);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  const toggleGuide = () => {
    if (!guideOpen) track('upload_guide_opened');
    setGuideOpen(!guideOpen);
  };

  const [hintSymbol, setHintSymbol] = useState<string | null>(null);
  const [hintTimeframe, setHintTimeframe] = useState<string | null>(null);
  const chooseHint = (symbol: string | null, timeframe: string | null = hintTimeframe) => {
    const tf = timeframe ?? assetChoices?.timeframe ?? null;
    setHintSymbol(symbol);
    setHintTimeframe(tf);
    onAssetHintChange?.(symbol && tf ? { symbol, timeframe: tf } : null);
  };

  // Aviso leve (nao bloqueia): print extra marcado num tempo menor que o do principal.
  // O tempo do principal so e conhecido pela dica de ativo.
  const tfRank = (tf: string | null | undefined) => TIMEFRAMES.indexOf(tf as (typeof TIMEFRAMES)[number]);
  const mainRank = hintSymbol ? tfRank(hintTimeframe ?? assetChoices?.timeframe) : -1;
  const lowerTfExtra = mainRank >= 0 && extraCharts.some((h) => h.tf !== null && tfRank(h.tf) >= 0 && tfRank(h.tf) < mainRank);

  // Chegou com o ativo no endereco: marca uma vez, quando a lista da pessoa carrega.
  const [initialApplied, setInitialApplied] = useState(false);
  useEffect(() => {
    if (initialApplied || !initialAsset || !assetChoices?.symbols.includes(initialAsset)) return;
    setInitialApplied(true);
    chooseHint(initialAsset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialAsset, assetChoices, initialApplied]);

  const reset = () => {
    chooseHint(null);
    setMainFile(null);
    setMainPreview(null);
    setHtf([null, null]);
    setFileError(null);
    setReadError(false);
  };

  const analyze = async () => {
    if (!mainFile || submitting) return;
    setSubmitting(true);
    try {
      // As HTF pesam mais que a principal: vao como base64 em campo de texto,
      // o que ainda soma +33% em cima do arquivo. Reduzir antes vale o dobro.
      const [shrunkMain, ...shrunkHtf] = await Promise.all([
        shrinkChartImage(mainFile),
        ...extraCharts.map((h) => shrinkChartImage(h.file)),
      ]);
      const htfBase64 = await Promise.all(shrunkHtf.map(fileToDataUrl));
      onStartAnalysis(mainPreview, shrunkMain, htfBase64, deep ? 'deep' : 'quick');
    } catch {
      // Rede de seguranca dupla: se qualquer coisa acima falhar, a analise
      // segue com os arquivos originais, exatamente como antes desta mudanca.
      onStartAnalysis(mainPreview, mainFile, [], deep ? 'deep' : 'quick');
    }
  };

  // ── Stepper editorial: Upload → Contexto (apenas visual; o avanço segue automático ao escolher o arquivo) ──
  const Stepper = ({ active }: { active: 1 | 2 }) => (
    <div className="flex items-center gap-4 sm:gap-7">
      <div className="flex items-center gap-3">
        <span
          className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-medium tabular-nums ${
            active === 1
              ? 'bg-[var(--inverse-bg)] text-[var(--inverse-fg)]'
              : 'border border-[var(--border-default)] text-[var(--text-secondary)]'
          }`}
        >
          1
        </span>
        <div>
          <div className={`tk-display text-[15px] ${active === 1 ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
            {u.stepUpload}
          </div>
          <div className="tabular-nums text-xs text-[var(--text-secondary)]">
            {u.stepUploadSub}
          </div>
        </div>
      </div>
      <div className="h-px flex-1 bg-[var(--border-subtle)]" />
      <div className="flex items-center gap-3">
        <span
          className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-medium tabular-nums ${
            active === 2
              ? 'bg-[var(--inverse-bg)] text-[var(--inverse-fg)]'
              : 'border border-[var(--border-default)] text-[var(--text-secondary)]'
          }`}
        >
          2
        </span>
        <div>
          <div className={`tk-display text-[15px] ${active === 2 ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
            {u.stepContext}
          </div>
          <div className="tabular-nums text-xs text-[var(--text-secondary)]">
            {u.stepContextSub}
          </div>
        </div>
      </div>
    </div>
  );

  // ── Estado inicial: dropzone (comportamento idêntico ao anterior) ──
  if (!mainFile) {
    return (
      <div className="flex flex-col gap-4">
        {setupUpdate ? <SetupUpdateBanner context={setupUpdate} deep={false} /> : null}

        <p className="max-w-[480px] text-[13.5px] leading-relaxed text-[var(--text-secondary)]">{u.subtitle}</p>

        <Stepper active={1} />

        <Card
          {...getRootProps()}
          className={`border border-[var(--border-subtle)] bg-[var(--bg-card)] cursor-pointer border border-[var(--border-subtle)] p-2 transition-all duration-300 hover:border-[var(--border-emphasis)] ${
            isDragActive ? 'border-[var(--signal-buy)] bg-[var(--signal-buy-bg)]' : ''
          }`}
        >
          <input {...getInputProps()} />
          <div
            className={`flex min-h-[320px] flex-col items-center justify-center rounded-[14px] border-[1.5px] border-dashed px-6 py-12 text-center transition-all duration-300 md:min-h-[360px] ${
              isDragActive ? 'border-[var(--signal-buy-border)]' : 'border-[var(--border-default)]'
            }`}
          >
            <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-[var(--bg-overlay)] text-[var(--text-secondary)]">
              <UploadCloud className="h-7 w-7" />
            </span>
            <h3 className="tk-display mt-5 text-balance text-2xl text-[var(--text-primary)] md:text-3xl">
              {/* Cada estado num <span> proprio: com a pagina traduzida pelo
                  navegador, trocar NOS DE TEXTO soltos derrubava o painel ao
                  arrastar o grafico (removeChild). Trocar elemento e seguro. */}
              {isDragActive ? (
                <span key="drop-active">{u.dropActive}</span>
              ) : (
                <span key="drop-idle">
                  {`${u.dropHere}, `}
                  <span className="text-[var(--text-secondary)]">{u.orClick}</span>
                </span>
              )}
            </h3>
            <p className="mt-2 max-w-[420px] text-pretty text-sm text-[var(--text-secondary)]">{u.dropSources}</p>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {['PNG', 'JPG', 'WEBP'].map((fmt) => (
                <span
                  key={fmt}
                  className="rounded-[5px] border border-[var(--border-default)] px-2 py-0.5 tabular-nums text-[10px] text-[var(--text-secondary)]"
                >
                  {fmt}
                </span>
              ))}
              <span className="rounded-[5px] border border-[var(--border-default)] px-2 py-0.5 tabular-nums text-[10px] text-[var(--text-secondary)] opacity-60">
                {u.maxSize}
              </span>
            </div>

            <p className="mt-4 tabular-nums text-xs text-[var(--text-secondary)]">
              {u.pasteHint.replace('⌘V', PASTE_KEY)}
            </p>
            <p className="mt-3 text-xs text-[var(--text-secondary)]">{u.mobileCamera}</p>
          </div>
        </Card>

        {readError && (
          <p role="alert" className="text-sm leading-relaxed text-[var(--signal-sell)]">
            {u.readError}
          </p>
        )}
        {fileError && <p role="alert" className="text-sm leading-relaxed text-[var(--signal-sell)]">{t.commercial[fileError]}</p>}

        {/* O WAIT e o resultado mais comum. Quem nao sabe disso antes le o
            primeiro WAIT como "nao funcionou" e vai embora (medido 21 a 27/09:
            40% fazem uma 2a analise depois de um WAIT, 75% depois de um SELL). */}
        <Card className="border border-[var(--border-subtle)] bg-[var(--bg-card)] flex items-start gap-3 px-4 py-3.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--signal-buy)]" />
          <div>
            <p className="text-[13px] font-semibold text-[var(--text-primary)]">{u.outcomesTitle}</p>
            <p className="mt-0.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">{u.outcomesText}</p>
          </div>
        </Card>

        {/* Callout: o símbolo é lido automaticamente */}
        <Card className="border border-[var(--border-subtle)] bg-[var(--bg-card)] flex items-start gap-3 border border-[var(--border-subtle)] px-4 py-3.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--signal-buy)]" />
          <div>
            <p className="text-[13px] font-semibold text-[var(--text-primary)]">{u.symbolAutoTitle}</p>
            <p className="mt-0.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">{u.symbolAutoText}</p>
          </div>
        </Card>

        <div className="flex flex-col items-center gap-2 pt-1">
          <p className="tabular-nums text-[11px] text-[var(--text-secondary)] opacity-50">
            {u.compatible}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 opacity-40">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">TradingView</span>
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">MetaTrader 4</span>
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">MetaTrader 5</span>
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">Binance</span>
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">Bybit</span>
          </div>
        </div>
      </div>
    );
  }

  // ── Estado de revisão: gráfico principal + timeframes maiores (opcional) + Analisar ──
  return (
    <div className="flex flex-col gap-4">
      {setupUpdate ? <SetupUpdateBanner context={setupUpdate} deep={null} /> : null}
      <Stepper active={2} />
      {fileError && <p role="alert" className="text-sm leading-relaxed text-[var(--signal-sell)]">{t.commercial[fileError]}</p>}
      <Card className="border border-[var(--border-subtle)] bg-[var(--bg-card)] flex min-h-[480px] flex-1 flex-col px-4 py-6 md:px-8">
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col">
          {/* Gráfico principal */}
          <div className="mb-2 flex items-center justify-between">
            <span className="flex flex-col">
              <span className="tk-display text-base text-[var(--text-primary)]">{u.mainChart}</span>
              <span className="text-xs text-[var(--text-secondary)]">{u.mainChartHint}</span>
            </span>
            <button
              type="button"
              onClick={reset}
              className="text-xs text-[var(--text-secondary)] underline-offset-2 hover:underline"
            >
              {u.change}
            </button>
          </div>
          <div className="overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)]">
            {mainPreview && <img src={mainPreview} alt={u.mainChart} className="max-h-[300px] w-full object-contain" />}
          </div>

          {/* Qual ativo e este: so para quem tem lista no My assets, e fora da atualizacao de setup. */}
          {assetChoices && assetChoices.symbols.length > 0 && !setupUpdate ? (
            <div className="mt-5">
              <p className="text-sm font-semibold text-[var(--text-primary)]">{u.assetHintLabel}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {[null, ...assetChoices.symbols].map((symbol) => (
                  <button
                    key={symbol ?? 'auto'}
                    type="button"
                    aria-pressed={hintSymbol === symbol}
                    onClick={() => chooseHint(symbol)}
                    className={`rounded-full border px-3.5 py-1.5 text-sm transition-colors ${
                      hintSymbol === symbol
                        ? 'border-transparent bg-[var(--inverse-bg)] text-[var(--inverse-fg)]'
                        : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {symbol ?? u.assetHintAuto}
                  </button>
                ))}
              </div>
              {hintSymbol ? (
                <div key="timeframes" className="mt-2 flex flex-wrap gap-2">
                  {assetChoices.timeframes.map((tf) => {
                    const active = (hintTimeframe ?? assetChoices.timeframe) === tf;
                    return (
                      <button
                        key={tf}
                        type="button"
                        aria-pressed={active}
                        onClick={() => chooseHint(hintSymbol, tf)}
                        className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                          active
                            ? 'border-transparent bg-[var(--fill-5)] text-[var(--text-primary)]'
                            : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--fill-2)]'
                        }`}
                      >
                        {tf}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">{u.assetHintNote}</p>
            </div>
          ) : null}

          {/* Timeframes maiores (top-down) — somente assinante */}
          {allowHigherTimeframes && (
            <div className="mt-5">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
                <Layers className="h-4 w-4 text-[var(--signal-buy)]" />
                {u.higherTfs} <span className="font-normal text-[var(--text-secondary)]">({u.higherTfsTag})</span>
              </p>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {EXTRA_SLOTS.map((role, i) => {
                  const h = htf[i];
                  const label = role === 'direction' ? u.directionChart : u.setupChart;
                  return (
                    <div key={role} className="flex gap-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                      {h ? (
                        <div className="relative h-20 w-28 shrink-0 overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)]">
                          <img src={h.url} alt={label} className="h-full w-full object-contain" />
                          <button
                            type="button"
                            onClick={() => setSlot(i, null)}
                            className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--bg-overlay)] text-[var(--signal-sell)]"
                            aria-label={t.demoUi.remove}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ) : (
                        <label
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.preventDefault();
                            pushHtf(i, e.dataTransfer.files?.[0]);
                          }}
                          className="flex h-20 w-28 shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-[var(--border-default)] text-[var(--text-secondary)] transition-colors hover:border-[var(--signal-buy-border)] hover:text-[var(--text-primary)]"
                        >
                          <Plus className="h-5 w-5" />
                          <span className="text-[10px]">{u.dragOrClick}</span>
                          <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label={label} onChange={addHtf(i)} />
                        </label>
                      )}
                      <div className="min-w-0">
                        <p className="text-[13px] font-semibold text-[var(--text-primary)]">
                          {label} <span className="font-normal text-[var(--text-secondary)]">({u.optional})</span>
                        </p>
                        <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                          {role === 'direction' ? u.directionChartHint : u.setupChartHint}
                        </p>
                        {h ? (
                          <div key="tf" role="group" aria-label={`${u.extraTimeframeLabel}: ${label}`} className="mt-2 flex flex-wrap gap-1">
                            {TIMEFRAMES.map((tf) => (
                              <button
                                key={tf}
                                type="button"
                                aria-pressed={h.tf === tf}
                                onClick={() => setSlot(i, { ...h, tf: h.tf === tf ? null : tf })}
                                className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                                  h.tf === tf
                                    ? 'border-transparent bg-[var(--fill-5)] text-[var(--text-primary)]'
                                    : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--fill-2)]'
                                }`}
                              >
                                {tf}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>

              {lowerTfExtra ? (
                <p key="lower-tf-warning" role="status" className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {u.lowerTfWarning}
                </p>
              ) : null}

              <div className="mt-3">
                <button
                  type="button"
                  aria-expanded={guideOpen}
                  onClick={toggleGuide}
                  className="flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <span>{u.guideTitle}</span>
                  <ChevronDown className={`h-3.5 w-3.5 transition-transform ${guideOpen ? 'rotate-180' : ''}`} />
                </button>
                {guideOpen ? (
                  <div key="guide" className="mt-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    <p>{u.guideIntro}</p>
                    <p className="mt-2 font-medium text-[var(--text-primary)]">{u.guideExamplesTitle}</p>
                    <ul className="mt-1 flex flex-col gap-0.5 tabular-nums">
                      {u.guideExamples.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                    <p className="mt-2">{u.guideSingle}</p>
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {/* Ação */}
          <div className="mt-auto pt-6">
            {/* Deep é recurso de assinante (backend também valida) — mesma regra do multi-timeframe */}
            {allowHigherTimeframes && (
              <label className="mb-3 flex cursor-pointer items-start gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={deep}
                  onChange={(e) => setDeep(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--signal-buy)]"
                />
                <span className="flex flex-col">
                  <span className="text-sm font-medium text-[var(--text-primary)]">{u.deepToggle}</span>
                  <span className="text-[11px] text-[var(--text-secondary)]">{u.deepHint}</span>
                </span>
              </label>
            )}
            {setupUpdate ? (
              <p className="mb-2 text-center tabular-nums text-[11px] text-[var(--text-primary)]">{setupUpdate.costLine(deep)}</p>
            ) : null}
            <button
              type="button"
              onClick={() => void analyze()}
              disabled={submitting}
              className="w-full rounded-md bg-[var(--signal-buy)] px-4 py-3 text-sm font-semibold text-[var(--on-accent)] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {submitting ? u.analyzing : u.analyze}
            </button>
            {allowHigherTimeframes && (
              <p className="mt-2 text-center text-[11px] text-[var(--text-secondary)]">
                {extraCharts.length > 0 ? `${u.topDownPrefix} ${extraCharts.length + 1} ${u.charts}` : u.singleHint}
              </p>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
};

export default NewAnalysis;
