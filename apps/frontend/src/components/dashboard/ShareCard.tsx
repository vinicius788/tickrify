import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Copy, Download, Film, ImagePlus, Loader2, RotateCcw, Share2 } from 'lucide-react';
import { useInRouterContext, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { useAnalyses } from '@/hooks/useAnalyses';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { LOCALES } from '@/lib/i18n';
import { track } from '@/lib/analytics';
import { dayKey } from '@/lib/journal';
import { useOwnReferralCode } from '@/lib/referral';
import { asLoggedTrade, closedTradeOf } from '@/lib/verdict';
import {
  ANIMATION_MS,
  COMPOSER_BACKGROUNDS,
  COMPOSER_FORMAT_ORDER,
  DIM_MAX,
  HEADLINE_MAX,
  SHARE_FORMAT_ORDER,
  amountAvailable,
  buildAffiliateCaption,
  affiliateScene,
  buildAffiliateCard,
  buildComposerShareText,
  buildRecapCard,
  buildRecapShareText,
  cardScene,
  composerScene,
  defaultHeadline,
  paintComposerBackground,
  recordSceneVideo,
  renderScenePng,
  videoMimeType,
  type AffiliateShareData,
  type ClosedTrade,
  type ComposerBackground,
  type ComposerMode,
  type ComposerModel,
  type DrawFrame,
  type ReadShareData,
  type RecapShareData,
  type ShareCardModel,
  type ShareFormat,
  type ShareScene,
} from '@/lib/share-card';

/**
 * Compartilhar. Dois jeitos, um desenho so (`lib/share-card.ts`):
 * - card fixo (kit do afiliado, recap do mes): `ShareDialog`;
 * - composer (`ShareComposerButton`, 08/12/2026; leitura da analise desde 09/12):
 *   o mesmo em My Trades, no Diario e no resultado; so muda o que vem escolhido.
 * Imagem e video saem no navegador: nada e gravado, nenhum link publico. A foto
 * de fundo e lida pelo FileReader e nunca sai do aparelho; valor e foto nunca
 * vao ao PostHog.
 */

function slugify(value: string): string {
  return value.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'card';
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  // O Safari ainda le o URL logo depois do clique.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function canShareFiles(): boolean {
  try {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.canShare === 'function' &&
      typeof File !== 'undefined' &&
      navigator.canShare({ files: [new File([], 'x.png', { type: 'image/png' })] })
    );
  } catch {
    return false;
  }
}

type OnTrack = (step: string, props?: Record<string, unknown>) => void;

// ── Previa animada ──────────────────────────────────────────────────────────

/**
 * Desenha a cena num canvas que cabe na caixa. Anima ao abrir, ao trocar o
 * tamanho do card e no "replay"; mudanca de texto ou fundo redesenha parado.
 * O desenho anterior fica na tela ate o novo carregar (sem piscar).
 */
/**
 * `still`: a previa abre ja no quadro final e so anima no Replay (kit do afiliado na pagina,
 * 10/12/2026: o card entrava vela a vela e ficava quase preto nos primeiros segundos).
 */
function useScenePreview(scene: ShareScene | null, maxHeight: number, still = false) {
  const [drawer, setDrawer] = useState<{ key: string; draw: DrawFrame } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [replayN, setReplayN] = useState(0);
  const [boxW, setBoxW] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timeRef = useRef(ANIMATION_MS);

  useEffect(() => {
    if (!scene) return;
    let alive = true;
    setLoadFailed(false);
    scene
      .prepare()
      .then((draw) => {
        if (alive) setDrawer({ key: scene.key, draw });
      })
      .catch(() => {
        if (alive) setLoadFailed(true);
      });
    return () => {
      alive = false;
    };
    // `scene.key` resume tudo o que a cena desenha.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene?.key]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setBoxW(el.clientWidth);
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  const { w, h } = scene?.size ?? { w: 1, h: 1 };
  const displayW = Math.max(0, Math.min(boxW, (maxHeight * w) / h));
  const displayH = (displayW * h) / w;
  // O canvas da previa segue o devicePixelRatio, nunca abaixo de 2x.
  const pixelScale = (displayW / w) * Math.max(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  const ready = drawer !== null;

  const paint = useCallback(
    (time: number) => {
      const canvas = canvasRef.current;
      if (!canvas || !drawer || displayW <= 0) return;
      const pw = Math.max(1, Math.round(w * pixelScale));
      const ph = Math.max(1, Math.round(h * pixelScale));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext('2d');
      if (ctx) drawer.draw(ctx, time, pixelScale);
    },
    [drawer, w, h, pixelScale, displayW],
  );

  const paintRef = useRef(paint);
  useEffect(() => {
    paintRef.current = paint;
    paint(timeRef.current);
  }, [paint]);

  const sizeKey = `${w}x${h}`;
  const hasBox = displayW > 0;
  useEffect(() => {
    if (!ready || !hasBox) return;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || (still && replayN === 0)) {
      timeRef.current = ANIMATION_MS;
      paintRef.current(ANIMATION_MS);
      return;
    }
    timeRef.current = 0;
    let frame = 0;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now;
      timeRef.current = Math.min(ANIMATION_MS, now - start);
      paintRef.current(timeRef.current);
      if (timeRef.current < ANIMATION_MS) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ready, hasBox, sizeKey, replayN, still]);

  return { wrapRef, canvasRef, ready, loadFailed, displayW, displayH, replay: () => setReplayN((n) => n + 1) };
}

function ScenePreview({
  preview,
  rounded = 'rounded-lg',
}: {
  preview: ReturnType<typeof useScenePreview>;
  rounded?: string;
}) {
  const { t } = useLanguage();
  const s = t.analysis.share;
  return (
    <div ref={preview.wrapRef} className="flex w-full min-w-0 justify-center">
      <div className="relative" style={{ width: preview.displayW, height: preview.displayH }}>
        <canvas
          ref={preview.canvasRef}
          role="img"
          aria-label={s.previewAlt}
          className={`h-full w-full ${rounded} ${preview.ready ? '' : 'invisible'}`}
        />
        {!preview.ready && (
          <div className={`absolute inset-0 flex flex-col items-center justify-center gap-2 ${rounded} border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--text-secondary)]`}>
            {preview.loadFailed ? (
              <span key="failed">{s.failed}</span>
            ) : (
              <span key="loading" className="flex flex-col items-center gap-2">
                <Loader2 className="h-5 w-5 animate-spin" />
                <span>{s.preparing}</span>
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Acoes: X, copiar, baixar, video, mais ───────────────────────────────────

function useShareActions(scene: ShareScene | null, ready: boolean, shareText: string, fileBase: string, onTrack: OnTrack) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const s = t.analysis.share;
  const [recording, setRecording] = useState(false);
  const exportRef = useRef<{ key: string; promise: Promise<Blob> } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const videoType = useMemo(() => videoMimeType(), []);
  const nativeShare = useMemo(() => canShareFiles(), []);

  const getPng = useCallback((): Promise<Blob> => {
    if (!scene) return Promise.reject(new Error('no card'));
    if (exportRef.current?.key !== scene.key) {
      const promise = renderScenePng(scene);
      promise.catch(() => {
        if (exportRef.current?.promise === promise) exportRef.current = null;
      });
      exportRef.current = { key: scene.key, promise };
    }
    return exportRef.current.promise;
  }, [scene]);

  // Deixa o PNG final pronto (copiar no Safari precisa responder rapido ao clique).
  // Espera a pessoa parar de digitar antes de gerar o 2x de novo.
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => getPng().catch(() => {}), 400);
    return () => clearTimeout(timer);
  }, [ready, getPng]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const copyImage = useCallback(
    async (successTitle: string): Promise<boolean> => {
      try {
        // A promise vai direto no ClipboardItem: o Safari so aceita a escrita
        // dentro do clique. Firefox nao tem imagem no clipboard e cai no aviso.
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': getPng() })]);
        toast({ title: successTitle });
        return true;
      } catch {
        toast({ title: s.copyFailed, variant: 'destructive' });
        return false;
      }
    },
    [getPng, s.copyFailed, toast],
  );

  const onCopy = async () => {
    if (await copyImage(s.copied)) onTrack('copied');
  };

  const onX = async () => {
    // Nenhuma rede aceita imagem por URL de intent: copia a imagem, abre o
    // compositor com o texto, a pessoa cola. A copia vem ANTES do window.open:
    // depois dele a pagina perde o foco e o clipboard recusa.
    await copyImage(s.copiedPaste);
    window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}`, '_blank', 'noopener,noreferrer');
    onTrack('x_opened');
  };

  const onDownload = async () => {
    try {
      downloadBlob(await getPng(), `${fileBase}.png`);
      onTrack('downloaded');
    } catch {
      toast({ title: s.failed, variant: 'destructive' });
    }
  };

  const onNative = async () => {
    try {
      const file = new File([await getPng()], `${fileBase}.png`, { type: 'image/png' });
      await navigator.share({ files: [file], text: shareText });
      onTrack('native_shared');
    } catch {
      /* Cancelar o menu do sistema rejeita a promise. Nao e erro. */
    }
  };

  const onVideo = async () => {
    if (!scene || recording) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setRecording(true);
    try {
      const { blob, extension } = await recordSceneVideo(scene, controller.signal);
      downloadBlob(blob, `${fileBase}.${extension}`);
      onTrack('video_downloaded', { extension });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        toast({ title: s.videoFailed, variant: 'destructive' });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (!controller.signal.aborted) setRecording(false);
    }
  };

  return { onCopy, onX, onDownload, onNative, onVideo, recording, videoType, nativeShare };
}

// ── Card fixo: leitura, afiliado, recap ─────────────────────────────────────

interface ShareBodyProps {
  model: ShareCardModel;
  shareText: string;
  fileBase: string;
  onTrack: OnTrack;
}

function ShareBody({ model, shareText, fileBase, onTrack }: ShareBodyProps) {
  const { t } = useLanguage();
  const s = t.analysis.share;
  const [format, setFormat] = useState<ShareFormat>('post');
  const [viewH] = useState(() => (typeof window !== 'undefined' ? window.innerHeight : 800));
  const scene = useMemo(() => cardScene(model, format), [model, format]);
  const preview = useScenePreview(scene, Math.min(viewH * 0.55, 640));
  const actions = useShareActions(scene, preview.ready, shareText, `${fileBase}-${format}`, (step, props) =>
    onTrack(step, { format, ...props }),
  );
  const formatLabel: Record<ShareFormat, string> = { post: s.formatPost, feed: s.formatFeed, story: s.formatStory };
  const ready = preview.ready;

  return (
    <div className="min-w-0 space-y-4">
      <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--fill-2)] p-[3px]">
        {SHARE_FORMAT_ORDER.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={format === value}
            onClick={() => setFormat(value)}
            className={`rounded-[9px] px-2 py-1.5 text-xs font-semibold transition-colors ${
              format === value ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {formatLabel[value]}
          </button>
        ))}
      </div>

      <ScenePreview preview={preview} />

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={actions.onX} disabled={!ready}>
          {s.postX}
        </Button>
        <Button type="button" variant="outline" onClick={actions.onCopy} disabled={!ready} className="gap-2">
          <Copy className="h-4 w-4" />
          {s.copy}
        </Button>
        <Button type="button" variant="outline" onClick={actions.onDownload} disabled={!ready} className="gap-2">
          <Download className="h-4 w-4" />
          {s.download}
        </Button>
        {actions.videoType && (
          <Button type="button" variant="outline" onClick={actions.onVideo} disabled={!ready || actions.recording} className="gap-2">
            {actions.recording ? <Loader2 className="h-4 w-4 animate-spin" /> : <Film className="h-4 w-4" />}
            {actions.recording ? <span key="rec">{s.recording}</span> : <span key="dl">{s.downloadVideo}</span>}
          </Button>
        )}
        {actions.nativeShare && (
          <Button type="button" variant="outline" onClick={actions.onNative} disabled={!ready} className="gap-2">
            <Share2 className="h-4 w-4" />
            {s.more}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={preview.replay} disabled={!ready} className="gap-2 text-[var(--text-secondary)]">
          <RotateCcw className="h-4 w-4" />
          {s.replay}
        </Button>
      </div>
    </div>
  );
}

function ShareDialog({
  open,
  onOpenChange,
  title,
  note,
  ...body
}: ShareBodyProps & { open: boolean; onOpenChange: (open: boolean) => void; title: string; note: string }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-2xl overflow-y-auto overflow-x-hidden p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{note}</DialogDescription>
        </DialogHeader>
        {/* So monta aberto: fechar desmonta, para a animacao e cancela o video. */}
        {open && <ShareBody {...body} />}
      </DialogContent>
    </Dialog>
  );
}

const triggerClass =
  'gap-1.5 border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]';

/**
 * Kit do afiliado aprovado (/affiliate, AffiliateHome.dc.html, 10/12/2026): a
 * previa do post com o cupom dele embutida na pagina, os 3 tamanhos e os
 * downloads de imagem e video. Mesmo renderer e mesmo evento
 * `affiliate_kit_shared` (o `opened` agora sai quando o kit aparece).
 */
export function AffiliateKit({ data, className }: { data: AffiliateShareData; className?: string }) {
  const { t } = useLanguage();
  const s = t.analysis.share;
  const model = useMemo(() => buildAffiliateCard(data), [data]);
  const onTrack = useCallback<OnTrack>((step, props) => track('affiliate_kit_shared', { step, ...props }), []);
  const [format, setFormat] = useState<ShareFormat>('story');
  const scene = useMemo(() => affiliateScene(model, format), [model, format]);
  const preview = useScenePreview(scene, 500, true);
  const actions = useShareActions(scene, preview.ready, buildAffiliateCaption(data, 'post'), `tickrify-${slugify(data.couponCode)}-${format}`, (step, props) =>
    onTrack(step, { format, ...props }),
  );
  useEffect(() => {
    onTrack('opened');
  }, [onTrack]);
  const formatLabel: Record<ShareFormat, string> = { post: s.formatPost, feed: s.formatFeed, story: s.formatStory };
  const ready = preview.ready;
  const ghost = 'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-2)] hover:text-[var(--text-primary)] disabled:opacity-50';

  return (
    <section className={className} aria-labelledby="affiliate-kit">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="affiliate-kit" className="text-[15px] font-semibold text-[var(--text-primary)]">Your post kit</h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">Story, feed and post sizes. Image or video. Your code is already on it.</p>
        </div>
        <div className="inline-flex rounded-[12px] bg-[var(--fill-2)] p-1" role="group" aria-label="Size">
          {(['story', 'feed', 'post'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={format === value}
              onClick={() => setFormat(value)}
              className={`rounded-[9px] px-3 py-1.5 text-xs font-semibold transition-colors ${
                format === value ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {formatLabel[value]}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4">
        <ScenePreview preview={preview} rounded="rounded-[18px]" />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={actions.onDownload}
          disabled={!ready}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-[12px] bg-[var(--inverse-bg)] text-sm font-semibold text-[var(--inverse-fg)] transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {s.downloadImage}
        </button>
        {actions.videoType ? (
          <button
            key="video"
            type="button"
            onClick={actions.onVideo}
            disabled={!ready || actions.recording}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-[12px] border border-[var(--border-default)] bg-[var(--bg-card)] text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)] disabled:opacity-60"
          >
            {actions.recording ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {actions.recording ? <span key="rec">{s.recording}</span> : <span key="dl">{s.downloadVideo}</span>}
          </button>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <button type="button" onClick={actions.onX} disabled={!ready} className={ghost}>{s.postX}</button>
        <button type="button" onClick={actions.onCopy} disabled={!ready} className={ghost}>
          <Copy className="h-3.5 w-3.5" />
          {s.copy}
        </button>
        {actions.nativeShare ? (
          <button key="native" type="button" onClick={actions.onNative} disabled={!ready} className={ghost}>
            <Share2 className="h-3.5 w-3.5" />
            {s.more}
          </button>
        ) : null}
        <button type="button" onClick={preview.replay} disabled={!ready} className={ghost}>
          <RotateCcw className="h-3.5 w-3.5" />
          {s.replay}
        </button>
      </div>
    </section>
  );
}

/** Recap mensal do painel: contagens do mes e o link de indicacao no rodape. Nunca dinheiro. */
export function RecapShareButton({ data, label, title, note, className }: { data: RecapShareData; label: string; title: string; note: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const referralCode = useOwnReferralCode();
  const model = useMemo(() => buildRecapCard(data, referralCode), [data, referralCode]);
  const onTrack = useCallback<OnTrack>(
    (step, props) => track('recap_shared', { step, month: data.month, rate: data.winRate !== null, ...props }),
    [data.month, data.winRate],
  );

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          setOpen(true);
          onTrack('opened');
        }}
        className={className ?? triggerClass}
      >
        <Share2 className="h-3.5 w-3.5" />
        {label}
      </Button>
      <ShareDialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        note={note}
        model={model}
        shareText={buildRecapShareText(data, referralCode)}
        fileBase={`tickrify-recap-${slugify(data.month)}`}
        onTrack={onTrack}
      />
    </>
  );
}

// ── Composer: um trade ou o resumo do dia ───────────────────────────────────

export type ComposerSource = 'trades' | 'journal' | 'analysis';
export type ComposerStart = { mode: 'single'; id: string } | { mode: 'day'; day: string } | { mode: 'read' };

const SHARE_HASH = '#share';

/** Nomes do `share_card_shared.kind`. */
const SHARED_KIND: Record<string, string> = {
  copied: 'copy',
  x_opened: 'x',
  downloaded: 'download',
  native_shared: 'more',
  video_downloaded: 'video',
};

function fmtMoney(value: number, locale: string): string {
  const abs = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(value));
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${abs}`;
}

const valueColor = (v: number | null, verdict?: ClosedTrade['verdict']) =>
  (v !== null ? v < 0 : verdict === 'SL') ? 'var(--signal-sell)' : 'var(--signal-buy)';

function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className={`relative h-[26px] w-[42px] shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-[var(--inverse-bg)]' : 'bg-[var(--border-default)]'}`}
    >
      <span className={`absolute top-[3px] h-5 w-5 rounded-full bg-[var(--bg-card)] transition-[left] ${on ? 'left-[19px]' : 'left-[3px]'}`} />
    </button>
  );
}

/** Amostra do fundo: o mesmo desenho do card, pequeno. */
function Swatch({ background }: { background: ComposerBackground }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (ctx) paintComposerBackground(ctx, background, 64, 64);
  }, [background]);
  return <canvas ref={ref} width={64} height={64} aria-hidden="true" className="h-full w-full rounded-[9px]" />;
}

const panel = 'rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5';
const panelLabel = 'mb-2 text-xs font-semibold text-[var(--text-secondary)]';
const segment = (on: boolean) =>
  `flex-1 whitespace-nowrap rounded-[9px] px-3 py-2 text-[13px] font-semibold transition-colors ${
    on ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
  }`;

interface ComposerProps {
  source: ComposerSource;
  /** Trades que a tela ja tem (valem sobre o cache: acabaram de ser marcados). */
  seed: ClosedTrade[];
  start: ComposerStart;
  /** Leitura da analise (so no resultado): liga o modo Read. Nunca entrada, stop ou alvo. */
  read?: ReadShareData | null;
}

function ShareComposer({ source, seed, start, read = null, onBack }: ComposerProps & { onBack: () => void }) {
  const { t, language } = useLanguage();
  const s = t.analysis.share;
  const locale = LOCALES[language] ?? 'en-US';
  const referralCode = useOwnReferralCode();
  const { analyses } = useAnalyses(40);

  // Fechados da conta: o que a lista do painel ja tem + o que a tela mandou.
  const closed = useMemo(() => {
    const byId = new Map<string, ClosedTrade>();
    for (const a of analyses) {
      const trade = closedTradeOf(asLoggedTrade(a));
      if (trade) byId.set(trade.id, trade);
    }
    for (const trade of seed) byId.set(trade.id, trade);
    return Array.from(byId.values()).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }, [analyses, seed]);

  const days = useMemo(() => {
    const map = new Map<string, ClosedTrade[]>();
    for (const trade of closed) {
      const key = dayKey(trade.createdAt);
      map.set(key, [...(map.get(key) ?? []), trade]);
    }
    return Array.from(map.entries()).map(([key, trades]) => ({
      key,
      trades: [...trades].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    }));
  }, [closed]);

  const [mode, setMode] = useState<ComposerMode>(start.mode);
  const [tradeId, setTradeId] = useState<string | null>(start.mode === 'single' ? start.id : null);
  const [dayId, setDayId] = useState<string | null>(start.mode === 'day' ? start.day : null);
  const [headline, setHeadline] = useState<string | null>(null);
  const [showHeadline, setShowHeadline] = useState(true);
  const [showCode, setShowCode] = useState(true);
  const [hideAmount, setHideAmount] = useState(false);
  const [background, setBackground] = useState<ComposerModel['background']>('mist');
  const [photo, setPhoto] = useState<string | null>(null);
  const [dim, setDim] = useState(35);
  const [format, setFormat] = useState<ShareFormat>('story');
  const [viewH] = useState(() => (typeof window !== 'undefined' ? window.innerHeight : 800));

  const selectedTrade = closed.find((tr) => tr.id === tradeId) ?? closed[0] ?? null;
  const selectedDay = days.find((d) => d.key === dayId) ?? (selectedTrade ? days.find((d) => d.key === dayKey(selectedTrade.createdAt)) : undefined) ?? days[0];
  const trades = useMemo(
    () => (mode === 'single' ? (selectedTrade ? [selectedTrade] : []) : selectedDay?.trades ?? []),
    [mode, selectedTrade, selectedDay],
  );
  const forcedHide = !amountAvailable(trades);

  const model: ComposerModel = useMemo(
    () => ({
      mode,
      trades,
      headline: headline ?? defaultHeadline(mode, trades),
      showHeadline,
      showCode,
      hideAmount: hideAmount || forcedHide,
      referralCode,
      background: background === 'photo' && !photo ? 'mist' : background,
      dim,
      read: mode === 'read' ? read : null,
    }),
    [mode, trades, headline, showHeadline, showCode, hideAmount, forcedHide, referralCode, background, photo, dim, read],
  );
  const hasContent = mode === 'read' ? Boolean(read) : trades.length > 0;
  const scene = useMemo(() => (hasContent ? composerScene(model, format, photo) : null), [model, format, photo, hasContent]);
  const preview = useScenePreview(scene, Math.min(viewH * 0.72, 700));

  const onTrack = useCallback<OnTrack>(
    (step) => {
      const kind = SHARED_KIND[step];
      if (kind) track('share_card_shared', { kind, format, mode, source });
    },
    [format, mode, source],
  );
  const first = trades[0];
  const fileBase = `tickrify-${
    mode === 'read' ? `${slugify(read?.symbol ?? 'chart')}-${slugify(read?.timeframe ?? '')}` : mode === 'single' ? slugify(first?.symbol ?? 'trade') : `day-${selectedDay?.key ?? ''}`
  }-${format}`;
  const modes: ComposerMode[] = [...(read ? (['read'] as const) : []), ...(closed.length ? (['single', 'day'] as const) : [])];
  const modeLabel: Record<ComposerMode, string> = { read: s.modeRead, single: s.modeSingle, day: s.modeDay };
  const actions = useShareActions(scene, preview.ready, buildComposerShareText(model), fileBase, onTrack);
  const ready = preview.ready;

  const pickPhoto = (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    // Lida aqui no aparelho; nunca sobe para servidor nenhum.
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      setPhoto(reader.result);
      setBackground('photo');
      track('share_card_background_set', { kind: 'photo', source });
    };
    reader.readAsDataURL(file);
  };

  const dayLabel = (key: string) =>
    new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${key}T12:00:00`));
  const sideLabel = (tr: ClosedTrade) => (tr.side === 'buy' ? 'LONG' : tr.side === 'sell' ? 'SHORT' : '');
  const formatLabel: Record<ShareFormat, string> = { post: s.formatPost, feed: s.formatFeed, story: s.formatStory };

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <DialogHeader className="mr-auto space-y-0 text-left">
          <button
            type="button"
            onClick={onBack}
            className="-ml-1 mb-2 inline-flex w-fit items-center gap-1.5 rounded-lg px-1 py-0.5 text-[13px] font-medium text-[var(--text-secondary)] outline-none transition-colors hover:text-[var(--text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--border-heavy)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {t.common.back}
          </button>
          <DialogDescription className="text-[13px] text-[var(--text-secondary)]">{s.cta}</DialogDescription>
          <DialogTitle className="mt-0.5 text-[26px] font-bold tracking-[-0.045em] text-[var(--text-primary)]">
            {mode === 'read' ? <span key="t-read">{s.title}</span> : <span key="t-trade">{s.titleTrade}</span>}
          </DialogTitle>
        </DialogHeader>
        {modes.length > 1 ? (
          <div role="tablist" className="inline-flex rounded-[11px] bg-[var(--fill-2)] p-[3px]">
            {modes.map((value) => (
              <button key={value} type="button" role="tab" aria-selected={mode === value} onClick={() => setMode(value)} className={segment(mode === value)}>
                {modeLabel[value]}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="order-2 flex min-w-0 flex-1 flex-col items-center gap-3 rounded-[24px] bg-[var(--fill-2)] p-4 sm:p-7 lg:order-1">
          <ScenePreview preview={preview} rounded="rounded-[22px]" />
          <button
            type="button"
            onClick={preview.replay}
            disabled={!ready}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {s.replay}
          </button>
        </div>

        <div className="order-1 flex w-full min-w-0 flex-col gap-2.5 lg:order-2 lg:w-[360px] lg:shrink-0">
          {/* Trade ou dia: a lista e a da conta; trocar aqui troca o card. A leitura e uma so. */}
          {mode !== 'read' ? (
          <div className={panel}>
            <p className={panelLabel}>{mode === 'single' ? s.tradeList : s.dayList}</p>
            <div className="flex max-h-[232px] flex-col gap-1.5 overflow-y-auto">
              {mode === 'single'
                ? closed.map((tr) => {
                    const on = tr.id === selectedTrade?.id;
                    return (
                      <button
                        key={tr.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setTradeId(tr.id)}
                        className={`flex items-center gap-2 rounded-[10px] px-3 py-2 text-left text-[13px] text-[var(--text-primary)] ${
                          on ? 'border-[1.5px] border-[var(--text-primary)] bg-[var(--fill-2)]' : 'border border-[var(--border-subtle)]'
                        }`}
                      >
                        <span className="font-bold">{tr.symbol}</span>
                        <span className="truncate text-[var(--text-secondary)]">{[sideLabel(tr), dayLabel(dayKey(tr.createdAt))].filter(Boolean).join(' · ')}</span>
                        <span className="ml-auto shrink-0 tabular-nums font-semibold" style={{ color: valueColor(tr.pnlAmount, tr.verdict) }}>
                          {tr.pnlAmount !== null ? fmtMoney(tr.pnlAmount, locale) : tr.verdict === 'SL' ? 'Stop' : tr.verdict}
                        </span>
                      </button>
                    );
                  })
                : days.map((d) => {
                    const on = d.key === selectedDay?.key;
                    const total = amountAvailable(d.trades) ? d.trades.reduce((acc, tr) => acc + (tr.pnlAmount ?? 0), 0) : null;
                    return (
                      <button
                        key={d.key}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setDayId(d.key)}
                        className={`flex items-center gap-2 rounded-[10px] px-3 py-2 text-left text-[13px] text-[var(--text-primary)] ${
                          on ? 'border-[1.5px] border-[var(--text-primary)] bg-[var(--fill-2)]' : 'border border-[var(--border-subtle)]'
                        }`}
                      >
                        <span className="font-bold">{dayLabel(d.key)}</span>
                        <span className="text-[var(--text-secondary)]">{s.dayCount.replace('{n}', String(d.trades.length))}</span>
                        {total !== null && (
                          <span className="ml-auto shrink-0 tabular-nums font-semibold" style={{ color: valueColor(total) }}>
                            {fmtMoney(total, locale)}
                          </span>
                        )}
                      </button>
                    );
                  })}
            </div>
          </div>
          ) : null}

          <div className={panel}>
            <p className={panelLabel}>{s.background}</p>
            <div className="grid grid-cols-6 gap-1.5">
              {COMPOSER_BACKGROUNDS.map((bg) => (
                <button
                  key={bg}
                  type="button"
                  aria-pressed={background === bg}
                  aria-label={s.backgrounds[bg]}
                  title={s.backgrounds[bg]}
                  onClick={() => {
                    setBackground(bg);
                    track('share_card_background_set', { kind: 'preset', background: bg, source });
                  }}
                  className={`aspect-square rounded-[10px] p-0 ${background === bg ? 'outline outline-2 outline-offset-2 outline-[var(--text-primary)]' : 'border border-[var(--border-subtle)]'}`}
                >
                  <Swatch background={bg} />
                </button>
              ))}
              <label
                title={s.photo}
                className={`grid aspect-square cursor-pointer place-items-center rounded-[10px] text-[var(--text-secondary)] ${
                  background === 'photo' && photo ? 'outline outline-2 outline-offset-2 outline-[var(--text-primary)]' : 'border-[1.5px] border-dashed border-[var(--border-default)]'
                }`}
              >
                <ImagePlus className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">{s.photo}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    pickPhoto(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-faint)]">{s.photoHint}</p>
            {background === 'photo' && photo && (
              <label className="mt-2.5 flex flex-col gap-1.5 text-xs text-[var(--text-secondary)]">
                {s.dim}
                <input type="range" min={0} max={DIM_MAX} value={dim} onChange={(e) => setDim(Number(e.target.value))} />
              </label>
            )}
          </div>

          <div className={panel}>
            <label htmlFor="share-headline" className={`block ${panelLabel}`}>{s.headline}</label>
            <input
              id="share-headline"
              value={model.headline}
              maxLength={HEADLINE_MAX}
              onChange={(e) => setHeadline(e.target.value)}
              className="w-full rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5 text-base text-[var(--text-primary)] outline-none focus:border-[var(--text-primary)]"
            />
            <div className="mt-3 space-y-3">
              <div className="flex items-center justify-between gap-3 text-[13px] text-[var(--text-primary)]">
                <span>{s.showHeadline}</span>
                <Toggle on={showHeadline} onChange={() => setShowHeadline((v) => !v)} label={s.showHeadline} />
              </div>
              <div className="flex items-center justify-between gap-3 text-[13px] text-[var(--text-primary)]">
                <span>{s.showCode}</span>
                <Toggle on={showCode} onChange={() => setShowCode((v) => !v)} label={s.showCode} />
              </div>
              {mode !== 'read' ? (
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[13px] text-[var(--text-primary)]">{s.hideAmount}</p>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    {forcedHide ? <span key="no">{s.noAmount}</span> : <span key="hint">{s.hideAmountHint}</span>}
                  </p>
                </div>
                <Toggle on={hideAmount || forcedHide} disabled={forcedHide} onChange={() => setHideAmount((v) => !v)} label={s.hideAmount} />
              </div>
              ) : null}
            </div>
          </div>

          <div className={panel}>
            <p className={panelLabel}>{s.format}</p>
            <div className="flex rounded-[11px] bg-[var(--fill-2)] p-[3px]">
              {COMPOSER_FORMAT_ORDER.map((value) => (
                <button key={value} type="button" aria-pressed={format === value} onClick={() => setFormat(value)} className={segment(format === value)}>
                  {formatLabel[value]}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={actions.onX}
              disabled={!ready}
              className="col-span-2 rounded-xl bg-[var(--inverse-bg)] px-4 py-3 text-sm font-semibold text-[var(--inverse-fg)] disabled:opacity-50"
            >
              {s.postX}
            </button>
            <ComposerAction onClick={actions.onCopy} disabled={!ready} icon={<Copy className="h-4 w-4" />} label={s.copy} />
            <ComposerAction onClick={actions.onDownload} disabled={!ready} icon={<Download className="h-4 w-4" />} label={s.download} />
            {actions.videoType && (
              <ComposerAction
                onClick={actions.onVideo}
                disabled={!ready || actions.recording}
                icon={actions.recording ? <Loader2 className="h-4 w-4 animate-spin" /> : <Film className="h-4 w-4" />}
                label={actions.recording ? s.recording : s.downloadVideo}
              />
            )}
            {actions.nativeShare && (
              <ComposerAction onClick={actions.onNative} disabled={!ready} icon={<Share2 className="h-4 w-4" />} label={s.more} />
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--text-faint)]">
            {mode === 'read' ? <span key="n-read">{s.note}</span> : <span key="n-trade">{s.noteTrade}</span>}
          </p>
        </div>
      </div>
    </div>
  );
}

function ComposerAction({ onClick, disabled, icon, label }: { onClick: () => void; disabled: boolean; icon: ReactNode; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] px-3 py-2.5 text-[13px] font-semibold text-[var(--text-primary)] disabled:opacity-50"
    >
      {icon}
      <span key={label}>{label}</span>
    </button>
  );
}

/**
 * Abre o composer. My Trades (um trade), Diario (o dia) e resultado da analise
 * (a leitura, ou o trade dela se fechou) usam este mesmo botao; so mudam `start`, `seed` e `read`.
 */
type ComposerButtonProps = ComposerProps & {
  label: string;
  className?: string;
  /** So o icone (linha do My Trades); o rotulo fica para leitor de tela. */
  iconOnly?: boolean;
};

export function ShareComposerButton(props: ComposerButtonProps) {
  // Fora de um Router (testes de componente solto) a pagina abre sem o passo no historico.
  return useInRouterContext() ? <RoutedComposerButton {...props} /> : <ComposerButtonView {...props} open={false} onOpen={() => undefined} onClose={() => undefined} local />;
}

/**
 * Pagina "Share this result" (ShareCards.dc.html, 10/12/2026): tela cheia por cima da tela de origem,
 * com um passo no historico (#share). Voltar (botao ou navegador) fecha e devolve a mesma tela.
 */
function RoutedComposerButton(props: ComposerButtonProps) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const onPage = location.hash === SHARE_HASH;
  // Fecha so quando o #share sai do endereco (a navegacao do Router chega depois do clique).
  const wasOnPage = useRef(false);
  useEffect(() => {
    if (wasOnPage.current && !onPage) setOpen(false);
    wasOnPage.current = onPage;
  }, [onPage]);
  return (
    <ComposerButtonView
      {...props}
      open={open && onPage}
      onOpen={() => {
        setOpen(true);
        navigate({ pathname: location.pathname, search: location.search, hash: SHARE_HASH }, { state: location.state });
      }}
      onClose={() => (onPage ? navigate(-1) : setOpen(false))}
    />
  );
}

function ComposerButtonView({
  source,
  seed,
  start,
  read = null,
  label,
  className,
  iconOnly = false,
  open: routedOpen,
  onOpen,
  onClose,
  local = false,
}: ComposerButtonProps & { open: boolean; onOpen: () => void; onClose: () => void; local?: boolean }) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = local ? localOpen : routedOpen;
  const close = local ? () => setLocalOpen(false) : onClose;
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          if (local) setLocalOpen(true);
          else onOpen();
          track('share_card_opened', { source, mode: start.mode });
        }}
        className={className ?? triggerClass}
      >
        <Share2 className="h-3.5 w-3.5" />
        {iconOnly ? <span className="sr-only">{label}</span> : label}
      </Button>
      <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
        <DialogContent className="inset-0 left-0 top-0 h-auto max-h-none w-auto max-w-none translate-x-0 translate-y-0 overflow-y-auto overflow-x-hidden rounded-none border-0 bg-[var(--bg-base)] p-4 data-[state=closed]:slide-out-to-left-0 data-[state=closed]:slide-out-to-top-0 data-[state=open]:slide-in-from-left-0 data-[state=open]:slide-in-from-top-0 data-[state=closed]:zoom-out-100 data-[state=open]:zoom-in-100 sm:rounded-none sm:p-6 lg:px-10 [&>button:last-child]:hidden">
          {/* So monta aberto: fechar desmonta, para a animacao, cancela o video e esquece a foto. */}
          {open ? (
            <div className="mx-auto w-full max-w-[1180px]">
              <ShareComposer source={source} seed={seed} start={start} read={read} onBack={close} />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
