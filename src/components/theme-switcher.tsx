"use client";

import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { type KeyboardEvent, useRef } from "react";
import { MonitorIcon, MoonIcon, SunIcon } from "./icons";
import { useMounted } from "./use-mounted";

const OPTIONS = [
  { value: "light", Icon: SunIcon },
  { value: "dark", Icon: MoonIcon },
  { value: "system", Icon: MonitorIcon },
] as const;
type ThemeValue = (typeof OPTIONS)[number]["value"];

/** Accessible radio group: Tab focuses the selected option, arrow keys move and select. */
export function ThemeSwitcher({ idPrefix }: { idPrefix: string }) {
  const t = useTranslations("theme");
  const { theme, setTheme } = useTheme();
  const mounted = useMounted();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // Until mounted the stored theme is unknown; render without a checked option.
  const current: ThemeValue | undefined = mounted ? ((theme as ThemeValue | undefined) ?? "system") : undefined;
  const focusIndex = current ? OPTIONS.findIndex((o) => o.value === current) : 2;

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (delta === 0) return;
    event.preventDefault();
    const next = (index + delta + OPTIONS.length) % OPTIONS.length;
    const option = OPTIONS[next];
    if (!option) return;
    setTheme(option.value);
    refs.current[next]?.focus();
  };

  return (
    <div role="radiogroup" aria-labelledby={`${idPrefix}-theme-label`} className="flex items-center gap-2">
      <span id={`${idPrefix}-theme-label`} className="sr-only">
        {t("label")}
      </span>
      <div className="inline-flex rounded-md border border-border bg-surface p-0.5">
        {OPTIONS.map(({ value, Icon }, index) => {
          const checked = current === value;
          return (
            <button
              key={value}
              ref={(el) => {
                refs.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={index === focusIndex ? 0 : -1}
              onClick={() => setTheme(value)}
              onKeyDown={(e) => onKeyDown(e, index)}
              data-theme-option={value}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded px-2.5 text-sm transition-colors ${
                checked ? "bg-surface-raised font-medium text-text" : "text-muted hover:text-text"
              }`}
            >
              <Icon />
              <span>{t(value)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
