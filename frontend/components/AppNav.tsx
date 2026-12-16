"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import Icon, { type IconName } from "./Icon";
import Logo from "./Logo";

type NavLink = { href: string; label: string; icon: IconName };

/**
 * Every destination, in priority order. The first four ride the phone tab
 * bar — the gym-floor jobs: glance at progress, the expedition, log a send,
 * log a session. The rest join the bar from md up and live in "More" below it.
 */
const PRIMARY: NavLink[] = [
  { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/expedition", label: "Expedition", icon: "mountain" },
  { href: "/logbook", label: "Logbook", icon: "logbook" },
  { href: "/sessions", label: "Sessions", icon: "sessions" },
];
const SECONDARY: NavLink[] = [
  { href: "/videos", label: "Analysis", icon: "analysis" },
  { href: "/training", label: "Training", icon: "training" },
  { href: "/coach", label: "Coach", icon: "coach" },
];
const PROFILE: NavLink = { href: "/profile", label: "Profile", icon: "user" };

const isActive = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(href + "/");

/** Tracks a min-width media query; false until mounted. */
function useMinWidth(px: number) {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${px}px)`);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [px]);
  return matches;
}

const focusRing =
  "outline-none focus-visible:ring-2 focus-visible:ring-lake-500/50 focus-visible:ring-offset-1";

/**
 * App chrome. Desktop (lg+): one header row with every destination labelled.
 * Below lg: a slim header with the mark, and a bottom tab bar within thumb
 * reach — four tabs plus "More" on phones, all seven plus "More" on tablets.
 */
export default function AppNav({ onLogout }: { onLogout: () => void }) {
  const pathname = usePathname();

  return (
    <>
      <header className="sticky top-0 z-20 border-b border-steel-200/70 bg-white/70 pt-[env(safe-area-inset-top)] backdrop-blur-xl">
        <nav
          aria-label="Main"
          className="mx-auto flex max-w-5xl items-center gap-3 py-2 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]"
        >
          <Link
            href="/dashboard"
            aria-label="Ascent, go to dashboard"
            className={`group flex min-h-[44px] shrink-0 items-center gap-2.5 rounded-lg pr-1 ${focusRing}`}
          >
            <Logo className="h-7 w-7 transition-transform duration-300 group-hover:-translate-y-0.5" />
            <span className="text-lg font-bold tracking-tight text-ink">Ascent</span>
          </Link>

          {/* Desktop links. Hidden below lg, where the tab bar takes over. */}
          <ul className="hidden flex-1 items-center gap-0.5 lg:flex">
            {[...PRIMARY, ...SECONDARY].map(({ href, label, icon }) => {
              const active = isActive(pathname, href);
              return (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm font-medium transition-all duration-200 ${focusRing} ${
                      active
                        ? "bg-gradient-to-b from-lake-500 to-lake-600 text-white shadow-sm"
                        : "text-steel-500 hover:bg-steel-100 hover:text-steel-700"
                    }`}
                  >
                    <Icon name={icon} className="h-4 w-4" />
                    {label}
                  </Link>
                </li>
              );
            })}
          </ul>

          <div className="ml-auto hidden shrink-0 items-center gap-0.5 lg:flex">
            <Link
              href={PROFILE.href}
              aria-label="Profile"
              title="Profile"
              aria-current={isActive(pathname, PROFILE.href) ? "page" : undefined}
              className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${focusRing} ${
                isActive(pathname, PROFILE.href)
                  ? "bg-steel-100 text-ink"
                  : "text-steel-500 hover:bg-steel-100 hover:text-steel-700"
              }`}
            >
              <Icon name="user" className="h-[18px] w-[18px]" />
            </Link>
            <button
              type="button"
              onClick={onLogout}
              aria-label="Log out"
              title="Log out"
              className={`flex h-9 w-9 items-center justify-center rounded-lg text-steel-500 transition-colors hover:bg-steel-100 hover:text-steel-700 ${focusRing}`}
            >
              <Icon name="logout" className="h-[18px] w-[18px]" />
            </button>
          </div>
        </nav>
      </header>

      <TabBar pathname={pathname} onLogout={onLogout} />
    </>
  );
}

function TabBar({ pathname, onLogout }: { pathname: string; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const sheetId = useId();
  const tablet = useMinWidth(768);
  const desktop = useMinWidth(1024);

  // Native <dialog>: focus trap, inert page behind, Escape — none hand-rolled.
  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  // Navigating, or widening past the tab bar, puts the sheet away.
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (desktop) setOpen(false);
  }, [desktop]);

  const dismiss = () => {
    setOpen(false);
    moreRef.current?.focus();
  };

  // What "More" is hiding right now, so it can light up when you're in there.
  const hiddenHere = tablet ? [PROFILE] : [...SECONDARY, PROFILE];
  const current = hiddenHere.find((l) => isActive(pathname, l.href));

  return (
    <>
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-steel-200/70 bg-white/85 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur-xl lg:hidden"
      >
        <ul className="mx-auto flex max-w-3xl">
          {[...PRIMARY, ...SECONDARY].map((link, i) => (
            <li key={link.href} className={`flex-1 ${i >= PRIMARY.length ? "hidden md:block" : ""}`}>
              <Tab {...link} active={isActive(pathname, link.href)} />
            </li>
          ))}
          <li className="flex-1">
            <button
              ref={moreRef}
              type="button"
              onClick={() => setOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-controls={sheetId}
              className={`group flex min-h-[3.25rem] w-full flex-col items-center justify-center gap-0.5 px-1 pb-1.5 pt-2 ${focusRing} rounded-lg`}
            >
              <TabIcon name="more" active={!!current} />
              <span className={`text-[11px] leading-none ${current ? "font-semibold text-lake-700" : "font-medium text-steel-500"}`}>
                More
                {current && <span className="sr-only">, current page: {current.label}</span>}
              </span>
            </button>
          </li>
        </ul>
      </nav>

      <dialog
        ref={dialogRef}
        id={sheetId}
        aria-labelledby={`${sheetId}-title`}
        onCancel={(e) => {
          e.preventDefault(); // close through state so React stays in step
          dismiss();
        }}
        onClick={(e) => {
          // The dialog box itself is the backdrop; its child is the sheet.
          if (e.target === dialogRef.current) dismiss();
        }}
        className="mx-auto mb-0 mt-auto w-full max-w-lg rounded-t-2xl border border-b-0 border-steel-200 bg-white p-0 text-ink shadow-lift backdrop:bg-ink/35 backdrop:backdrop-blur-sm lg:hidden"
      >
        {open && (
          <div className="animate-fade-up px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2">
            <div className="flex items-center justify-between pl-2">
              <h2 id={`${sheetId}-title`} className="text-[11px] font-bold uppercase tracking-[0.14em] text-steel-400">
                More
              </h2>
              <button
                type="button"
                onClick={dismiss}
                aria-label="Close menu"
                className={`flex h-11 w-11 items-center justify-center rounded-lg text-steel-500 hover:bg-steel-100 hover:text-steel-700 ${focusRing}`}
              >
                <Icon name="close" className="h-5 w-5" />
              </button>
            </div>
            <ul className="space-y-0.5">
              {[...SECONDARY, PROFILE].map(({ href, label, icon }) => {
                const active = isActive(pathname, href);
                return (
                  <li key={href} className={href === PROFILE.href ? "" : "md:hidden"}>
                    <Link
                      href={href}
                      aria-current={active ? "page" : undefined}
                      // A tap on the current page changes no route, so close here too.
                      onClick={() => setOpen(false)}
                      className={`flex min-h-[48px] items-center gap-3 rounded-xl px-3 text-[15px] font-medium transition-colors ${focusRing} ${
                        active
                          ? "bg-gradient-to-b from-lake-500 to-lake-600 text-white shadow-sm"
                          : "text-steel-700 hover:bg-steel-100"
                      }`}
                    >
                      <Icon name={icon} className="h-5 w-5" />
                      {label}
                    </Link>
                  </li>
                );
              })}
            </ul>
            <div className="my-2 border-t border-steel-200" />
            <button
              type="button"
              onClick={onLogout}
              className={`flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3 text-[15px] font-medium text-steel-700 transition-colors hover:bg-steel-100 ${focusRing}`}
            >
              <Icon name="logout" className="h-5 w-5" />
              Log out
            </button>
          </div>
        )}
      </dialog>
    </>
  );
}

function Tab({ href, label, icon, active }: NavLink & { active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`group flex min-h-[3.25rem] flex-col items-center justify-center gap-0.5 rounded-lg px-1 pb-1.5 pt-2 ${focusRing}`}
    >
      <TabIcon name={icon} active={active} />
      <span className={`text-[11px] leading-none ${active ? "font-semibold text-lake-700" : "font-medium text-steel-500"}`}>
        {label}
      </span>
    </Link>
  );
}

/** The app's active-link gradient, as a pill behind the icon. */
function TabIcon({ name, active }: { name: IconName; active: boolean }) {
  return (
    <span
      className={`flex h-7 w-12 items-center justify-center rounded-full transition-all duration-200 ${
        active
          ? "bg-gradient-to-b from-lake-500 to-lake-600 text-white shadow-sm"
          : "text-steel-500 group-hover:bg-steel-100"
      }`}
    >
      <Icon name={name} className="h-5 w-5" />
    </span>
  );
}
