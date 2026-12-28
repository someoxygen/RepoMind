import createMiddleware from "next-intl/middleware";
import { NextRequest } from "next/server";
import { routing } from "./i18n/routing";
import { contentSecurityPolicy } from "./security-headers";

const handleI18nRouting = createMiddleware(routing);

/**
 * Next.js 16 renamed middleware.ts to proxy.ts. Every page request gets a
 * fresh CSP nonce (Stage 5): Next.js reads it from the request's CSP header
 * and puts it on its own scripts; the layout passes it to next-themes' inline
 * script. Pages are rendered per request for this reason.
 */
export default function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = contentSecurityPolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const response = handleI18nRouting(new NextRequest(request, { headers }));
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = {
  // Everything except API routes, Next internals and files with an extension; prefetches need no CSP.
  matcher: [
    {
      source: "/((?!api|_next|_vercel|.*\\..*).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
