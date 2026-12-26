"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { Link, usePathname } from "@/i18n/navigation";
import { CloseIcon, LogoIcon, MenuIcon } from "./icons";
import { LocaleSwitcher } from "./locale-switcher";
import { ThemeSwitcher } from "./theme-switcher";

/** Same position on every page. Desktop: selectors inline. Mobile: behind a menu button. */
export function SiteHeader() {
  const t = useTranslations("header");
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const pathname = usePathname();

  // Close the menu after navigation.
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4">
        <Link href="/" aria-label={t("home")} className="inline-flex items-center gap-2 rounded font-semibold text-text">
          <LogoIcon className="text-accent" />
          <span>RepoMind</span>
        </Link>

        <div className="hidden items-center gap-3 md:flex" data-testid="header-settings-desktop">
          <LocaleSwitcher idPrefix="desktop" />
          <ThemeSwitcher idPrefix="desktop" />
        </div>

        <button
          ref={buttonRef}
          type="button"
          className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-md border border-border bg-surface text-text md:hidden"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={open ? t("closeMenu") : t("menu")}
          onClick={() => setOpen((v) => !v)}
          data-testid="mobile-menu-button"
        >
          {open ? <CloseIcon /> : <MenuIcon />}
        </button>
      </div>

      <div
        id={panelId}
        hidden={!open}
        className="border-t border-border bg-surface px-4 py-3 md:hidden"
        data-testid="header-settings-mobile"
      >
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">{t("settings")}</p>
        <div className="flex flex-wrap items-center gap-3">
          <LocaleSwitcher idPrefix="mobile" />
          <ThemeSwitcher idPrefix="mobile" />
        </div>
      </div>
    </header>
  );
}
