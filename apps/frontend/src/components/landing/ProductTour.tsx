import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Eye, LineChart, Smartphone } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { interpolate } from '@/lib/i18n';
import { track } from '@/lib/analytics';

/**
 * Tour do produto da landing (Main.dc.html). As telas são miniaturas com dados
 * de EXEMPLO, marcadas com o selo "Example data": nada de taxa de acerto, R ou
 * "X de Y" (decisão do dono, 07/12/2026). No celular cada tela vira a versão de
 * celular do próprio app (largura toda, sem escala).
 */

type TabKey = 'dashboard' | 'analysis' | 'watching' | 'journal' | 'mobile';
const TABS: TabKey[] = ['dashboard', 'analysis', 'watching', 'journal', 'mobile'];
const URLS: Record<TabKey, string> = {
  dashboard: 'tickrify.com/dashboard',
  analysis: 'tickrify.com/dashboard/analysis',
  watching: 'tickrify.com/dashboard/watching',
  journal: 'tickrify.com/dashboard/journal',
  mobile: 'tickrify.com',
};
const PILL_ICONS: Record<Exclude<TabKey, 'dashboard'>, ReactNode> = {
  analysis: <LineChart className="h-[18px] w-[18px]" />,
  watching: <Eye className="h-[18px] w-[18px]" />,
  journal: <BookOpen className="h-[18px] w-[18px]" />,
  mobile: <Smartphone className="h-[18px] w-[18px]" />,
};

type Mock = ReturnType<typeof useLanguage>['t']['landing']['tour']['mock'];

const VERDICT_DOT = { enter: 'var(--s-green)', watch: 'var(--s-amber)', no: 'var(--s-red)' } as const;

function Sidebar() {
  return (
    <aside className="site-mock-side" aria-hidden="true">
      <img src="/mark-white.png" alt="" />
      {[LineChart, Eye, BookOpen, Smartphone].map((Icon, index) => (
        <i key={index} className={index === 0 ? 'is-on' : undefined}>
          <Icon className="h-4 w-4" />
        </i>
      ))}
    </aside>
  );
}

function DashboardMock({ m }: { m: Mock }) {
  return (
    <div className="site-mock">
      <Sidebar />
      <div className="site-mock-main">
        <p className="site-mock-greet">{m.greet}</p>
        <div className="site-mock-grid">
          <section className="site-mock-card">
            <small>{m.today}</small>
            <div className="site-mock-chips">
              <span><i style={{ background: VERDICT_DOT.enter }} />XAUUSD · 15m</span>
              <span><i style={{ background: VERDICT_DOT.watch }} />BTCUSDT · 1h</span>
              <span><i style={{ background: VERDICT_DOT.no }} />EURUSD · 5m</span>
            </div>
          </section>
          <section className="site-mock-card">
            <small>{m.mirror}</small>
            <b>{m.bestSetting}</b>
            <p>XAUUSD · 15m</p>
          </section>
          <section className="site-mock-card site-mock-wide">
            <small>{m.openTrades}</small>
            {[
              ['XAUUSD', 'Long', '2641.20'],
              ['BTCUSDT', 'Short', '97,420'],
            ].map(([symbol, side, entry]) => (
              <div key={symbol} className="site-mock-row">
                <b>{symbol}</b>
                <span>{side}</span>
                <span className="site-mono">{entry}</span>
                <em>{m.open}</em>
              </div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}

function AnalysisMock({ m }: { m: Mock }) {
  const { t } = useLanguage();
  return (
    <div className="site-mock">
      <Sidebar />
      <div className="site-mock-main site-mock-split">
        <div className="site-mock-chart" aria-hidden="true">
          <svg viewBox="0 0 320 180" preserveAspectRatio="none">
            {[
              [20, 120, 140, 110, 150, 1], [40, 112, 128, 104, 132, 1], [60, 126, 118, 112, 132, 0],
              [80, 118, 100, 96, 122, 1], [100, 100, 108, 94, 114, 0], [120, 106, 90, 86, 110, 1],
              [140, 90, 96, 84, 100, 0], [160, 96, 80, 74, 98, 1], [180, 80, 86, 76, 90, 0],
              [200, 84, 70, 66, 88, 1], [220, 70, 62, 56, 74, 1], [240, 62, 70, 58, 74, 0],
              [260, 70, 56, 50, 72, 1], [280, 56, 48, 42, 60, 1],
            ].map(([x, open, close, high, low, up]) => (
              <g key={x}>
                <line x1={x} x2={x} y1={high} y2={low} stroke={up ? '#2ee66b' : '#e5484d'} strokeWidth="1.5" />
                <rect x={x - 5} y={Math.min(open, close)} width="10" height={Math.max(Math.abs(open - close), 2)} rx="1.5" fill={up ? '#2ee66b' : '#e5484d'} />
              </g>
            ))}
            <line x1="0" x2="320" y1="58" y2="58" stroke="#0066ff" strokeDasharray="4 4" />
            <line x1="0" x2="320" y1="96" y2="96" stroke="#e5484d" strokeDasharray="4 4" />
            <line x1="0" x2="320" y1="30" y2="30" stroke="#2ee66b" strokeDasharray="4 4" />
          </svg>
        </div>
        <section className="site-mock-card">
          <small>XAUUSD · 15m</small>
          <span className="site-verdict-pill"><i className="site-dot" style={{ background: VERDICT_DOT.watch }} />{m.scenario}</span>
          <div className="site-levels">
            <div><small>{m.support}</small><b>2635.40</b></div>
            <div><small>{m.resistance}</small><b>2649.30</b></div>
            <div><small>{t.setups.stop}</small><b>2633.80</b></div>
          </div>
          <p className="site-mock-faint">{interpolate(m.scenarioNote, { up: '2649.30', down: '2635.40' })}</p>
        </section>
      </div>
    </div>
  );
}

function WatchingMock({ m }: { m: Mock }) {
  const rows: [string, string, string, 'waiting' | 'reached' | 'closed'][] = [
    ['BTCUSDT · 1h', '96,850', 'Long', 'reached'],
    ['EURUSD · 15m', '1.0842', 'Short', 'waiting'],
    ['XAGUSD · 1h', '31.40', 'Long', 'waiting'],
    ['ETHUSDT · 4h', '3,420', 'Long', 'closed'],
  ];
  const label = { waiting: m.waiting, reached: m.reached, closed: m.closed };
  return (
    <div className="site-mock">
      <Sidebar />
      <div className="site-mock-main">
        <section className="site-mock-card site-mock-wide">
          {rows.map(([symbol, level, side, state]) => (
            <div key={symbol} className="site-mock-row">
              <b>{symbol}</b>
              <span>{side}</span>
              <span>
                {m.level} <span className="site-mono">{level}</span>
              </span>
              <em data-state={state}>{label[state]}</em>
              {state === 'reached' ? <button type="button" tabIndex={-1}>{m.entered}</button> : null}
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

function JournalMock({ m }: { m: Mock }) {
  const rows: [string, string, 'target' | 'stopped' | 'open'][] = [
    ['XAUUSD · 15m', 'Long', 'target'],
    ['GBPUSD · 1h', 'Short', 'stopped'],
    ['BTCUSDT · 4h', 'Long', 'target'],
    ['US100 · 15m', 'Short', 'open'],
  ];
  const label = { target: m.target, stopped: m.stopped, open: m.open };
  return (
    <div className="site-mock">
      <Sidebar />
      <div className="site-mock-main site-mock-split">
        <section className="site-mock-card site-mock-wide">
          {rows.map(([symbol, side, state]) => (
            <div key={symbol} className="site-mock-row">
              <b>{symbol}</b>
              <span>{side}</span>
              <em data-state={state}>{label[state]}</em>
            </div>
          ))}
        </section>
        <section className="site-mock-card site-mock-cal" aria-hidden="true">
          {Array.from({ length: 28 }, (_, day) => (
            <i key={day} data-state={[2, 5, 9, 12, 16, 20, 23].includes(day) ? 'target' : [7, 14, 19].includes(day) ? 'stopped' : undefined} />
          ))}
        </section>
      </div>
    </div>
  );
}

function MobileMock({ m }: { m: Mock }) {
  const tour = useLanguage().t.landing.tour;
  return (
    <div className="site-mock-phone-stage">
      <div className="site-mock-phone-copy">
        <small>{tour.mobileEyebrow}</small>
        <b>{tour.mobileTitle}</b>
        <p>{tour.mobileSub}</p>
      </div>
      <div className="site-mock-phone">
        <div>
          <DashboardMock m={m} />
        </div>
      </div>
    </div>
  );
}

const ProductTour = () => {
  const { t } = useLanguage();
  const tour = t.landing.tour;
  const [tab, setTab] = useState<TabKey>('dashboard');
  const panel = tour.tabs[tab];

  const pick = (next: TabKey, source: 'tab' | 'pill') => {
    setTab(next);
    track('tour_tab_clicked', { tab: next, source });
  };

  return (
    <section id="tour" className="site-tour site-sec-m">
      <div className="site-dots site-tour-dots" aria-hidden="true" />
      <div className="site-tour-inner">
        <h2 className="site-h2 site-h2-tour">
          <span className="site-faint">{tour.titleMuted}</span> {tour.title}
        </h2>
        <p className="site-lead site-tour-sub">{tour.sub}</p>
        <div role="tablist" aria-label="Product screens" className="site-seg site-seg-white site-tour-tabs">
          {TABS.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => pick(key, 'tab')}>
              {tour.tabs[key].label}
            </button>
          ))}
        </div>

        <div className="site-tour-stage">
          {(Object.keys(PILL_ICONS) as Exclude<TabKey, 'dashboard'>[]).map((key, index) => (
            <button
              key={key}
              type="button"
              onClick={() => pick(key, 'pill')}
              aria-label={interpolate(tour.show, { label: tour.tabs[key].label })}
              className={`site-glass site-float site-tour-pill site-tour-pill-${index + 1}${tab === key ? ' is-on' : ''}`}
              style={{ animationDelay: `-${index * 2.2}s`, animationDuration: `${8 + index}s` }}
            >
              <span>{PILL_ICONS[key]}</span>
              <b>{tour.tabs[key].label}</b>
            </button>
          ))}

          <div className="site-tour-frame">
            <div className="site-tour-bar" aria-hidden="true">
              <span><i /><i /><i /></span>
              <span className="site-tour-url">{URLS[tab]}</span>
              <span style={{ width: 51 }} />
            </div>
            <div className="site-tour-screen" translate="no">
              <div key={tab} className="site-screen site-tour-mock">
                {tab === 'dashboard' ? <DashboardMock m={tour.mock} /> : null}
                {tab === 'analysis' ? <AnalysisMock m={tour.mock} /> : null}
                {tab === 'watching' ? <WatchingMock m={tour.mock} /> : null}
                {tab === 'journal' ? <JournalMock m={tour.mock} /> : null}
                {tab === 'mobile' ? <MobileMock m={tour.mock} /> : null}
              </div>
            </div>
          </div>

          <div className="site-glass site-tour-caption">
            <div className="site-tour-caption-head">
              <b key={`l-${tab}`}>{panel.label}</b>
              <p key={`t-${tab}`}>{panel.title}</p>
              <span className="site-tag">{tour.sample}</span>
            </div>
            <div className="site-tour-caption-body">
              <ul key={`p-${tab}`}>
                {panel.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
              <Link to="/try" className="site-tour-cta">
                {tour.cta}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default ProductTour;
