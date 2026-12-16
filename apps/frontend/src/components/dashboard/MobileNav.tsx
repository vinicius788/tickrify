import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarClock,
  BookOpen,
  CreditCard,
  Eye,
  Globe,
  Handshake,
  History,
  LayoutGrid,
  MessageCircle,
  MessagesSquare,
  MoreHorizontal,
  Plus,
  Settings,
  Sliders,
  Sparkles,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { DiscordIcon } from '@/components/ui/DiscordIcon';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { LANGUAGES, type Language } from '@/lib/i18n';
import { COMMUNITY_URL, track, trackCommunityClick } from '@/lib/analytics';

/**
 * Ilha de navegacao do painel no celular (abaixo de md), 10/11/2026.
 *
 * A area ativa vem da URL (o DashboardPage passa `activeNav`, a mesma conta da
 * barra lateral); nada aqui troca de area por estado. Os itens saem das listas
 * abaixo: area nova no "Mais" e uma linha no grupo certo de MORE_GROUPS.
 *
 * 10/12/2026: barra com Home, My Trades, +, Watching (contador de alertas) e
 * Calendar; o "Mais" em tres grupos com titulo (Trading, Account, Help).
 */
export type MobileNavSection = 'home' | 'new' | 'trades' | 'journal' | 'watching' | 'agenda' | 'strategy' | 'plans' | 'settings' | 'news' | 'affiliate' | 'chat' | 'market';
type Messages = ReturnType<typeof useLanguage>['t'];
type Counter = 'alerts' | 'chat' | 'news';
interface NavItem {
  id: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  label: (t: Messages) => string;
  section: MobileNavSection;
  counter?: Counter;
}

/** Linha do Mais: area do painel ou o link externo do Discord (o mesmo da lateral). */
type MoreItem = NavItem | { id: 'discord'; icon: NavItem['icon']; label: (t: Messages) => string; href: string; section?: undefined; counter?: undefined };

interface NavGroup {
  id: 'trading' | 'account' | 'help';
  title: (t: Messages) => string;
  items: MoreItem[];
}

export const BAR_ITEMS: NavItem[] = [
  { id: 'home', icon: LayoutGrid, label: (t) => t.bottomNav.home, section: 'home' },
  { id: 'trades', icon: History, label: (t) => t.bottomNav.trades, section: 'trades' },
  { id: 'new', icon: Plus, label: (t) => t.bottomNav.analyze, section: 'new' },
  { id: 'watching', icon: Eye, label: (t) => t.bottomNav.watching, section: 'watching', counter: 'alerts' },
  { id: 'agenda', icon: CalendarClock, label: (t) => t.bottomNav.calendar, section: 'agenda' },
];

export const MORE_GROUPS: NavGroup[] = [
  {
    id: 'trading',
    title: (t) => t.bottomNav.groupTrading,
    items: [
      { id: 'journal', icon: BookOpen, label: (t) => t.bottomNav.journal, section: 'journal' },
      { id: 'strategy', icon: Sliders, label: (t) => t.nav.strategy, section: 'strategy' },
      { id: 'market', icon: MessagesSquare, label: (t) => t.marketChat.menu, section: 'market' },
    ],
  },
  {
    id: 'account',
    title: (t) => t.bottomNav.groupAccount,
    items: [
      { id: 'plans', icon: CreditCard, label: (t) => t.nav.plans, section: 'plans' },
      { id: 'settings', icon: Settings, label: (t) => t.nav.settings, section: 'settings' },
      { id: 'affiliates', icon: Handshake, label: (t) => t.nav.affiliates, section: 'affiliate' },
    ],
  },
  {
    id: 'help',
    title: (t) => t.bottomNav.groupHelp,
    items: [
      { id: 'news', icon: Sparkles, label: (t) => t.whatsNew.menu, section: 'news', counter: 'news' },
      { id: 'chat', icon: MessageCircle, label: (t) => t.chat.menu, section: 'chat', counter: 'chat' },
      { id: 'discord', icon: DiscordIcon, label: (t) => t.community.join, href: COMMUNITY_URL },
    ],
  },
];

const TEXT_ENTRY =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):not([type="range"]):not([type="color"]),textarea,select,[contenteditable=""],[contenteditable="true"]';

/** Campo de texto em foco = teclado do celular aberto: a ilha sai do caminho. */
function useTypingFocus(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const check = () => {
      const el = document.activeElement;
      setTyping(el instanceof HTMLElement && el.matches(TEXT_ENTRY));
    };
    const onFocusOut = () => window.setTimeout(check, 0);
    check();
    document.addEventListener('focusin', check);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', check);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);
  return typing;
}

function CounterDot({ value, label }: { value: number; label: string }) {
  if (value <= 0) return null;
  return (
    <span
      key="counter"
      aria-label={label}
      data-testid="bottom-nav-counter"
      className="absolute -right-1 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--badge-bg)] px-1 text-[10px] font-semibold leading-none text-[var(--badge-fg)] tabular-nums"
    >
      {value > 99 ? '99+' : String(value)}
    </span>
  );
}

const islandFocus =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--island-fg-active)]';

const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]';

export function MobileNav({
  activeNav,
  linkTo,
  onNewAnalysis,
  counts,
  signedIn,
}: {
  activeNav: MobileNavSection | null;
  linkTo: (section: MobileNavSection) => string;
  onNewAnalysis: (event: ReactMouseEvent) => void;
  counts: Record<Counter, number>;
  signedIn: boolean;
}) {
  const { t, language, setLanguage } = useLanguage();
  const b = t.bottomNav;
  const [moreOpen, setMoreOpen] = useState(false);
  const typing = useTypingFocus();
  const visible = !typing;

  // A bolha do chat e o painel dela leem isto no CSS (index.css): no celular a
  // bolha fechada some (o chat esta no Mais) e o painel aberto sobe acima da ilha.
  useEffect(() => {
    const root = document.documentElement;
    if (visible) root.setAttribute('data-bottom-nav', '');
    else root.removeAttribute('data-bottom-nav');
    return () => root.removeAttribute('data-bottom-nav');
  }, [visible]);

  const moreGroups = MORE_GROUPS.map((group) => ({ ...group, items: group.items.filter((item) => item.id !== 'chat' || signedIn) }));
  const moreItems = moreGroups.flatMap((group) => group.items);
  const moreSections = new Set(moreItems.flatMap((item) => (item.section ? [item.section] : [])));
  const moreActive = activeNav !== null && moreSections.has(activeNav);
  const moreCount = moreItems.reduce((sum, item) => sum + (item.counter ? counts[item.counter] : 0), 0);
  const counterLabel = (counter: Counter, n: number) =>
    counter === 'alerts'
      ? t.alerts.menuBadge.replace('{n}', String(n))
      : counter === 'news'
        ? t.whatsNew.badge.replace('{n}', String(n))
        : t.chat.unread.replace('{n}', String(n));

  const barItem = (item: NavItem) => {
    const { section } = item;
    const active = activeNav === section;
    const primary = section === 'new';
    const Icon = item.icon;
    const n = item.counter ? counts[item.counter] : 0;
    return (
      <li key={item.id} className={primary ? 'flex-none' : 'min-w-0 flex-1'}>
        <Link
          to={linkTo(section)}
          onClick={primary ? onNewAnalysis : undefined}
          aria-current={active ? 'page' : undefined}
          data-nav={item.id}
          aria-label={primary ? item.label(t) : undefined}
          className={
            primary
              ? `mx-1 grid h-[52px] min-h-[52px] w-[52px] place-items-center rounded-full bg-[var(--island-btn-bg)] text-[var(--island-btn-fg)] ${islandFocus}`
              : `flex min-h-[52px] w-full flex-col items-center justify-center gap-[3px] py-1.5 text-[10px] font-medium leading-none transition-colors ${islandFocus} ${
                  active ? 'text-[var(--island-fg-active)]' : 'text-[var(--island-fg)]'
                }`
          }
        >
          <span className="relative flex items-center justify-center">
            <Icon className={primary ? 'h-[22px] w-[22px]' : 'h-5 w-5'} strokeWidth={primary ? 2.6 : 2} />
            {item.counter ? <CounterDot value={n} label={counterLabel(item.counter, n)} /> : null}
          </span>
          {primary ? null : <span key="label" className="max-w-full whitespace-nowrap">{item.label(t)}</span>}
        </Link>
      </li>
    );
  };

  const close = () => setMoreOpen(false);
  const sheetRow = 'flex min-h-[48px] w-full items-center gap-3 rounded-xl px-2.5 text-left text-[15px] text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-2)]';

  return (
    <>
      <nav
        aria-label={b.label}
        data-testid="bottom-nav"
        hidden={!visible}
        className="tk-bottom-nav fixed inset-x-0 bottom-0 z-40 px-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] md:hidden"
      >
        <ul className="mx-auto flex max-w-md items-center rounded-[24px] bg-[var(--bg-island)] p-1.5 shadow-[0_16px_36px_var(--island-shadow)] backdrop-blur-[16px]">
          {BAR_ITEMS.map(barItem)}
          <li className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              data-nav="more"
              className={`flex min-h-[52px] w-full flex-col items-center justify-center gap-[3px] py-1.5 text-[10px] font-medium leading-none transition-colors ${islandFocus} ${
                moreActive ? 'text-[var(--island-fg-active)]' : 'text-[var(--island-fg)]'
              }`}
            >
              <span className="relative flex items-center justify-center">
                <MoreHorizontal className="h-5 w-5" strokeWidth={2} />
                <CounterDot value={moreCount} label={b.moreBadge.replace('{n}', String(moreCount))} />
              </span>
              <span key="label" className="max-w-full whitespace-nowrap">{b.more}</span>
            </button>
          </li>
        </ul>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent
          side="bottom"
          className="rounded-t-[24px] border-[var(--border-default)] bg-[var(--bg-card)] px-3.5 pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] pt-5 md:hidden"
        >
          <SheetHeader className="text-left">
            <SheetTitle className="text-base font-semibold text-[var(--text-primary)]">{b.moreTitle}</SheetTitle>
            <SheetDescription className="sr-only">{b.moreTitle}</SheetDescription>
          </SheetHeader>
          <div data-testid="bottom-nav-more" className="mt-1 flex flex-col gap-2">
            {moreGroups.map((group) =>
              group.items.length === 0 ? null : (
                <section key={group.id} aria-labelledby={`more-group-${group.id}`}>
                  <h3 id={`more-group-${group.id}`} className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-[var(--text-faint)]">
                    {group.title(t)}
                  </h3>
                  <ul className="flex flex-col gap-0.5">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const n = item.counter ? counts[item.counter] : 0;
                      const active = item.section !== undefined && activeNav === item.section;
                      const body = (
                        <>
                          <span className="relative flex h-6 w-6 shrink-0 items-center justify-center text-[var(--text-secondary)]">
                            <Icon className="h-5 w-5" />
                          </span>
                          <span key="label" className="min-w-0 flex-1">{item.label(t)}</span>
                          {item.counter && n > 0 ? (
                            <span key="counter" aria-label={counterLabel(item.counter, n)} className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[var(--badge-bg)] px-1.5 text-[11px] font-semibold text-[var(--badge-fg)] tabular-nums">
                              {String(n)}
                            </span>
                          ) : null}
                        </>
                      );
                      return (
                        <li key={item.id}>
                          {item.section !== undefined ? (
                            <Link
                              to={linkTo(item.section)}
                              onClick={close}
                              aria-current={active ? 'page' : undefined}
                              className={`${sheetRow} ${focusRing} ${active ? 'bg-[var(--fill-3)]' : ''}`}
                            >
                              {body}
                            </Link>
                          ) : (
                            <a
                              href={item.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => {
                                trackCommunityClick('app');
                                close();
                              }}
                              className={`${sheetRow} ${focusRing}`}
                            >
                              {body}
                            </a>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ),
            )}
          </div>
          {/* Idioma no celular (09/12/2026): a lateral do computador tem o seletor; aqui ele fica no Mais, a um toque de qualquer tela. */}
          <label className={`${sheetRow} mt-1 border-t border-[var(--border-subtle)] pt-1`}>
            <span className="flex h-6 w-6 shrink-0 items-center justify-center text-[var(--text-secondary)]">
              <Globe className="h-5 w-5" aria-hidden="true" />
            </span>
            <select
              data-testid="bottom-nav-language"
              aria-label={t.language.select}
              value={language}
              onChange={(event) => {
                const next = event.target.value as Language;
                setLanguage(next);
                track('language_changed', { language: next, from: language, surface: 'app' });
              }}
              className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent text-base text-[var(--text-primary)] outline-none"
            >
              {LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>{lang.label}</option>
              ))}
            </select>
          </label>
        </SheetContent>
      </Sheet>
    </>
  );
}
