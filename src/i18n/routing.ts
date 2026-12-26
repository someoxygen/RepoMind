import { defineRouting } from "next-intl/routing";

export const routing = defineRouting({
  locales: ["tr", "en"],
  // Used when the browser language is unsupported (spec §10).
  defaultLocale: "en",
  localePrefix: "always",
  // Remembers the user's choice (NEXT_LOCALE cookie).
  localeCookie: { name: "NEXT_LOCALE", maxAge: 60 * 60 * 24 * 365 },
});

export type AppLocale = (typeof routing.locales)[number];
