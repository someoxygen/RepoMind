/**
 * Where live answers may be served (plan §8.1). Gemini's free tier may not
 * serve users in the EEA, Switzerland or the UK; a missing or unknown
 * country is treated the same way. Northflank sends no country header, so
 * production runs with mode "strict": every country is unknown and only
 * saved answers are served. A client-sent value is never trusted there.
 */
export const BLOCKED_COUNTRIES: ReadonlySet<string> = new Set([
  // EU 27
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  // EEA outside the EU
  "IS", "LI", "NO",
  // Switzerland, United Kingdom
  "CH", "GB",
]);

const NOT_COUNTRIES: ReadonlySet<string> = new Set(["XX", "ZZ", "EU", "AP", "A1", "A2", "O1"]);

export type RegionDecision = { allowed: true; country: string | null } | { allowed: false; reason: "blocked_country" | "unknown_country"; country: string | null };

/**
 * mode "off" (local development only; refused in production) allows everything.
 * mode "strict" (production) has no country source: always unknown.
 * mode "header" (tests only; refused in production) reads the value passed in.
 */
export function regionDecision(mode: "off" | "strict" | "header", headerValue: string | null): RegionDecision {
  if (mode === "off") return { allowed: true, country: null };
  if (mode === "strict") return { allowed: false, reason: "unknown_country", country: null };
  const country = headerValue?.trim().toUpperCase() ?? "";
  // ISO 3166-1 alpha-2 countries only; "XX", "T1" (Tor), "EU"/"AP" (regions) and anything else unknown are refused.
  if (!/^[A-Z]{2}$/.test(country) || NOT_COUNTRIES.has(country)) return { allowed: false, reason: "unknown_country", country: country || null };
  if (BLOCKED_COUNTRIES.has(country)) return { allowed: false, reason: "blocked_country", country };
  return { allowed: true, country };
}
