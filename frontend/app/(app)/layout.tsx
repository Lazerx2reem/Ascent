"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ConfirmProvider } from "@/components/ConfirmDialog";
import AppNav from "@/components/AppNav";
import Logo from "@/components/Logo";
import { clearToken, getToken } from "@/lib/token";

export default function AppLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const router = useRouter();
  const pathname = usePathname();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
    } else {
      setReady(true);
    }
  }, [router]);

  if (!ready) {
    // Branded hold rather than the word "Loading" — this flashes on every
    // cold load, so it may as well look like the product.
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-3">
        <Logo className="h-10 w-10 animate-pulse" />
        <p className="text-sm text-steel-400">Loading your logbook…</p>
      </main>
    );
  }

  return (
    <ConfirmProvider>
    <div className="min-h-screen">
      {/* Below lg the tab bar is the second nav in tab order, so give
          keyboard users a way straight past both. */}
      <a
        href="#main"
        className="sr-only z-40 rounded-lg bg-white px-3 py-2 text-sm font-semibold text-lake-700 shadow-lift focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>
      <AppNav
        onLogout={() => {
          clearToken();
          router.replace("/login");
        }}
      />

      {/* Keyed on the route so each navigation settles in rather than
          snapping. Bottom padding clears the phone tab bar and the home
          indicator, so the bar never sits over a last card or form button. */}
      <main
        key={pathname}
        id="main"
        tabIndex={-1}
        className="mx-auto max-w-5xl animate-fade-up pb-[calc(6rem+env(safe-area-inset-bottom))] pt-6 sm:pt-8 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] outline-none lg:pb-8"
      >
        {children}
      </main>
    </div>
    </ConfirmProvider>
  );
}
