import { useDropzone } from 'react-dropzone';
import { Card } from '@/components/ui/card';
import { UploadCloud, X, Plus, Layers, ChevronDown, Check, ArrowRight, ClipboardPaste, ImageIcon, Eye } from 'lucide-react';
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

  // Botao "Paste" do modelo (09/12): le a imagem da area de transferencia e segue o mesmo
  // caminho do Ctrl/Cmd+V (mesmo evento). Sem imagem ou sem permissao: aviso curto.
  const [pasteEmpty, setPasteEmpty] = useState(false);
  const pasteFromButton = async (e: { preventDefault: () => void; stopPropagation: () => void }) => {
    e.preventDefault();
    e.stopPropagation();
    setPasteEmpty(false);
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((x) => x.startsWith('image/'));
        if (!type) continue;
        const blob = await item.getType(type);
        const file = new File([blob], `pasted.${type.split('/')[1] || 'png'}`, { type });
        track('chart_pasted', { surface: 'dashboard', slot: 'main', fileType: type });
        void onDrop([file]);
        return;
      }
      setPasteEmpty(true);
    } catch {
      setPasteEmpty(true);
    }
  };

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

  // ── Passos Upload → Contexto (so visual; o avanco segue automatico ao escolher o arquivo). Visual novo de 07/12/2026. ──
  const Stepper = ({ active }: { active: 1 | 2 }) => (
    <div className="flex items-center gap-3.5">
      <div className="flex items-center gap-2.5">
        <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-[var(--inverse-bg)] text-sm font-bold text-[var(--inverse-fg)]">1</span>
        <div>
          <div className="text-sm font-bold text-[var(--text-primary)]">{u.stepUpload}</div>
          <div className="text-xs text-[var(--text-faint)]">{u.stepUploadSub}</div>
        </div>
      </div>
      <span className="h-0.5 flex-1 overflow-hidden rounded-full bg-[var(--border-default)]">
        <span className="block h-full bg-[var(--text-primary)] transition-[width] duration-500" style={{ width: active === 2 ? '100%' : '0%' }} />
      </span>
      <div className="flex items-center gap-2.5">
        <span
          className={`grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full text-sm font-bold ${
            active === 2 ? 'bg-[var(--inverse-bg)] text-[var(--inverse-fg)]' : 'border-2 border-[var(--border-default)] text-[var(--text-ghost)]'
          }`}
        >
          2
        </span>
        <div>
          <div className={`text-sm font-bold ${active === 2 ? 'text-[var(--text-primary)]' : 'text-[var(--text-ghost)]'}`}>{u.stepContext}</div>
          <div className="text-xs text-[var(--text-ghost)]">{u.stepContextSub}</div>
        </div>
      </div>
    </div>
  );

  // ── Estado inicial: dropzone (comportamento idêntico ao anterior) ──
  if (!mainFile) {
    return (
      <div className="flex flex-col gap-4">
        {setupUpdate ? <SetupUpdateBanner context={setupUpdate} deep={false} /> : null}

        <p className="-mt-2 max-w-[620px] text-[15px] leading-[1.55] text-[var(--text-dim)]">{u.subtitle}</p>

        <div className="mt-1"><Stepper active={1} /></div>

        <div
          {...getRootProps()}
          className={`tk-drop relative flex min-h-[360px] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-[28px] border-2 border-dashed px-6 py-9 text-center transition-colors md:min-h-[480px] ${
            isDragActive ? 'border-[var(--signal-buy)] bg-[var(--signal-buy-bg)]' : 'border-[var(--border-heavy)] bg-[var(--bg-card)] hover:border-[var(--text-ghost)]'
          }`}
        >
          <input {...getInputProps()} />
          <span aria-hidden="true" className="tk-drop-scan" />
          <span className="tk-drop-icon relative grid h-[88px] w-[88px] place-items-center rounded-[26px] bg-[var(--panel-bg)] text-[var(--panel-fg)] shadow-[0_20px_40px_var(--island-shadow)]">
            <UploadCloud className="h-9 w-9" strokeWidth={1.8} />
          </span>
          <h3 className="relative mt-[22px] max-w-[720px] text-balance text-[26px] font-bold leading-[1.1] tracking-[-0.05em] text-[var(--text-primary)] md:text-[34px]">
            {/* Cada estado num <span> proprio: com a pagina traduzida pelo
                navegador, trocar NOS DE TEXTO soltos derrubava o painel ao
                arrastar o grafico (removeChild). Trocar elemento e seguro. */}
            {isDragActive ? (
              <span key="drop-active">{u.dropActive}</span>
            ) : (
              <span key="drop-idle">
                {u.dropHere}
                <span className="text-[var(--text-ghost)]">{`, ${u.orClick}`}</span>
              </span>
            )}
          </h3>
          <p className="relative mt-2.5 max-w-[460px] text-pretty text-[15px] leading-normal text-[var(--text-dim)]">{u.dropSources}</p>

          <div className="relative mt-4 flex flex-wrap items-center justify-center gap-1.5">
            {['PNG', 'JPG', 'WEBP', u.maxSize].map((fmt) => (
              <span key={fmt} className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-[11px] py-[5px] text-xs font-semibold text-[var(--text-soft)]">
                {fmt}
              </span>
            ))}
          </div>

          <div className="relative mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <span className="inline-flex items-center gap-2 rounded-[14px] bg-[var(--inverse-bg)] px-[26px] py-[15px] text-[15px] font-semibold text-[var(--inverse-fg)]">
              <ImageIcon className="h-4 w-4" aria-hidden /> {u.chooseFile}
            </span>
            {typeof navigator !== 'undefined' && typeof navigator.clipboard?.read === 'function' ? (
              <button
                key="paste"
                type="button"
                onClick={pasteFromButton}
                data-testid="paste-button"
                className="inline-flex items-center gap-2 rounded-[14px] border border-[var(--border-default)] bg-[var(--bg-card)] px-[26px] py-[14px] text-[15px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]"
              >
                <ClipboardPaste className="h-4 w-4" aria-hidden /> {u.pasteButton}
              </button>
            ) : null}
          </div>
          <p className="relative mt-3.5 text-[13px] text-[var(--text-faint)]">
            {`${u.pasteHint.replace('⌘V', PASTE_KEY)} · ${u.mobileCamera}`}
          </p>
        </div>

        {readError && (
          <p role="alert" className="text-sm leading-relaxed text-[var(--signal-sell)]">
            {u.readError}
          </p>
        )}
        {pasteEmpty ? (
          <p key="paste-empty" role="alert" className="text-sm leading-relaxed text-[var(--text-secondary)]">{u.pasteEmpty.replace('⌘V', PASTE_KEY)}</p>
        ) : null}
        {fileError && <p role="alert" className="text-sm leading-relaxed text-[var(--signal-sell)]">{t.commercial[fileError]}</p>}

        <div className="grid gap-2.5 md:grid-cols-2">
          {/* O WAIT e o resultado mais comum. Quem nao sabe disso antes le o
              primeiro WAIT como "nao funcionou" e vai embora (medido 21 a 27/09:
              40% fazem uma 2a analise depois de um WAIT, 75% depois de um SELL). */}
          <div className="flex gap-2.5 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]">
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--signal-buy)]" aria-hidden />
            <div>
              <p className="text-sm font-bold leading-snug text-[var(--text-primary)]">{u.outcomesTitle}</p>
              <p className="mt-1.5 text-[13px] leading-[1.55] text-[var(--text-dim)]">{u.outcomesText}</p>
              <div className="mt-2.5 flex flex-wrap gap-1.5 text-xs font-semibold">
                {([
                  ['var(--signal-buy)', t.analysis.states.ENTER_NOW],
                  ['var(--signal-hold)', t.analysis.states.WATCH],
                  ['var(--text-ghost)', t.analysis.states.NO_TRADE],
                ] as const).map(([color, label]) => (
                  <span key={label} className="inline-flex items-center gap-1.5 rounded-full bg-[var(--fill-2)] px-2.5 py-[5px]">
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />
                    {label}
                  </span>
                ))}
              </div>
            </div>
          </div>
          {/* O simbolo e lido automaticamente */}
          <div className="flex gap-2.5 rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-[18px]">
            <Eye className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-primary)]" aria-hidden />
            <div>
              <p className="text-sm font-bold text-[var(--text-primary)]">{u.symbolAutoTitle}</p>
              <p className="mt-1.5 text-[13px] leading-[1.55] text-[var(--text-dim)]">{u.symbolAutoText}</p>
            </div>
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
      {/* NewAnalysis.dc.html: as duas colunas com a mesma altura. O print ocupa a area inteira do
          grafico (object-contain, centralizado, fundo neutro), sem corte nem distorcao. */}
      <div className="flex flex-col gap-2.5 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:items-stretch xl:grid-cols-[minmax(0,1fr)_380px]">
        <div data-testid="main-chart" className="relative aspect-[16/10] min-w-0 overflow-hidden rounded-[24px] bg-[var(--media-bg)] lg:aspect-auto lg:min-h-[400px]">
          {mainPreview && <img src={mainPreview} alt={u.mainChart} className="absolute inset-0 h-full w-full object-contain" />}
          <span className="absolute left-3.5 top-3.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--island-btn-bg)] px-[11px] py-1.5 text-xs font-semibold text-[var(--island-btn-fg)]">
            <Check className="h-3.5 w-3.5" /> {u.chartReady}
          </span>
          <button
            type="button"
            onClick={reset}
            className="absolute right-3 top-3 h-9 rounded-[11px] bg-[rgba(255,255,255,0.14)] px-3 text-xs font-semibold text-[var(--on-scrim)] backdrop-blur hover:bg-[rgba(255,255,255,0.22)]"
          >
            {u.change}
          </button>
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
        <div className="flex flex-col rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          {/* Qual ativo e este: so para quem tem lista no My assets, e fora da atualizacao de setup. */}
          {assetChoices && assetChoices.symbols.length > 0 && !setupUpdate ? (
            <div className="mb-3.5">
              <p className="text-[13px] font-semibold text-[var(--text-primary)]">{u.assetHintLabel}</p>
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


          {/* Ação */}
          <div className="pt-1">
            {/* Deep é recurso de assinante (backend também valida) — mesma regra do multi-timeframe */}
            {allowHigherTimeframes && (
              <button
                type="button"
                role="switch"
                aria-checked={deep}
                onClick={() => setDeep((v) => !v)}
                className="mb-3.5 flex w-full items-center gap-3 rounded-xl border border-[var(--border-default)] p-3 text-left"
              >
                <span className="flex flex-1 flex-col">
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">{u.deepToggle}</span>
                  <span className="text-[11px] text-[var(--text-faint)]">{u.deepHint}</span>
                </span>
                <span className={`relative h-6 w-10 shrink-0 rounded-full transition-colors ${deep ? 'bg-[var(--inverse-bg)]' : 'bg-[var(--fill-strong)]'}`}>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-[var(--bg-card)] shadow transition-[left] ${deep ? 'left-[18px]' : 'left-0.5'}`} />
                </span>
              </button>
            )}
            {setupUpdate ? (
              <p className="mb-2 text-center tabular-nums text-[11px] text-[var(--text-primary)]">{setupUpdate.costLine(deep)}</p>
            ) : null}
            <button
              type="button"
              onClick={() => void analyze()}
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2.5 rounded-[14px] bg-[var(--panel-bg)] p-4 text-[15px] font-semibold text-[var(--panel-fg)] shadow-[inset_0_0_0_1px_var(--panel-ring)] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {submitting ? <span key="busy">{u.analyzing}</span> : <span key="idle">{u.analyze}</span>}
              <ArrowRight className="h-4 w-4" />
            </button>
            {allowHigherTimeframes && (
              <p className="mt-2 text-center text-[11px] text-[var(--text-ghost)]">
                {extraCharts.length > 0 ? `${u.topDownPrefix} ${extraCharts.length + 1} ${u.charts}` : u.singleHint}
              </p>
            )}
          </div>
        </div>
          {/* Timeframes maiores (top-down), so assinante: os dois espacos lado a lado numa linha;
              as explicacoes de cada um ficam no "How to choose your charts". */}
          {allowHigherTimeframes && (
            <div data-testid="higher-tfs" className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
              <p className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                <Layers className="h-4 w-4 text-[var(--text-faint)]" />
                {u.higherTfs} <span className="font-normal text-[var(--text-secondary)]">({u.higherTfsTag})</span>
              </p>

              <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                {EXTRA_SLOTS.map((role, i) => {
                  const h = htf[i];
                  const label = role === 'direction' ? u.directionChart : u.setupChart;
                  return (
                    <div key={role} className="flex min-w-0 flex-col gap-1.5 rounded-xl bg-[var(--fill-2)] p-2">
                      {h ? (
                        <div className="relative h-12 w-full overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)]">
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
                          className="flex h-12 w-full cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-default)] text-[var(--text-secondary)] transition-colors hover:border-[var(--signal-buy-border)] hover:text-[var(--text-primary)]"
                        >
                          <Plus className="h-4 w-4" aria-hidden="true" />
                          <span className="sr-only">{u.dragOrClick}</span>
                          <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label={label} onChange={addHtf(i)} />
                        </label>
                      )}
                      <p className="text-[11px] font-semibold leading-snug text-[var(--text-primary)]">{label}</p>
                      {h ? (
                        <div key="tf" role="group" aria-label={`${u.extraTimeframeLabel}: ${label}`} className="flex flex-wrap gap-1">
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
                  );
                })}
              </div>

              {lowerTfExtra ? (
                <p key="lower-tf-warning" role="status" className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {u.lowerTfWarning}
                </p>
              ) : null}

              <div className="mt-2.5">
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
                    <ul className="mt-2 flex flex-col gap-1">
                      <li><b className="font-medium text-[var(--text-primary)]">{u.mainChart}:</b> {u.mainChartHint}</li>
                      <li><b className="font-medium text-[var(--text-primary)]">{u.directionChart}:</b> {u.directionChartHint}</li>
                      <li><b className="font-medium text-[var(--text-primary)]">{u.setupChart}:</b> {u.setupChartHint}</li>
                    </ul>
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
        </div>
      </div>
    </div>
  );
};

export default NewAnalysis;
