"use client";

import ReactMarkdown, { type Components } from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import type { Citation } from "@/contracts/ask";

/**
 * Model output -> safe Markdown (plan §8.4, §9.3).
 *  - raw HTML is never rendered (skipHtml) and the tree is sanitized;
 *  - links: only http/https (anything else, e.g. javascript:, data:, is dropped);
 *  - images are not rendered at all;
 *  - [[cN]] markers become citation buttons that open the code panel.
 */
const schema = {
  ...defaultSchema,
  protocols: { ...defaultSchema.protocols, href: ["http", "https", "cite"] },
  tagNames: (defaultSchema.tagNames ?? []).filter((t) => t !== "img"),
};

export function safeUrl(url: string): string {
  if (/^cite:c\d+$/.test(url)) return url;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
}

/** Roles whose target is prose, not a code name. */
const PROSE_ROLES = new Set(["ref", "doc", "term", "abbr", "pep", "rfc"]);
const ROLE = /(?<![\w`]):(?:[a-z]+:)?([a-z][a-z-]*):`([^`\n]+)`/g;

/**
 * Sphinx/RST roles copied from docstrings (`:class:\`~scrapy.Request\``,
 * `:setting:\`DOWNLOAD_TIMEOUT\``, `:ref:\`text <target>\``) become readable text:
 * code names as inline code (`~a.b.C` shows `C`), prose roles as their label.
 * Fenced code blocks are left as they are.
 */
export function readableRst(text: string): string {
  return text
    .split(/(^(?:```|~~~)[^\n]*\n[\s\S]*?(?:^(?:```|~~~)[^\n]*$|(?![\s\S])))/m)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(ROLE, (_m, role: string, body: string) => {
            const label = /^(.*\S)\s*<[^<>]+>$/.exec(body)?.[1] ?? body;
            if (PROSE_ROLES.has(role)) return label;
            const name = label.replace(/^[!~]/, "");
            return `\`${label.startsWith("~") ? name.split(".").pop() : name}\``;
          }),
    )
    .join("");
}

/** Valid markers only (the server already removed unknown ids). */
export function withCitationLinks(text: string, citations: ReadonlyMap<string, Citation>): string {
  return text.replace(/\[\[(c\d+)\]\]/g, (_m, id: string) => (citations.has(id) ? `[${id.slice(1)}](cite:${id})` : ""));
}

export function AnswerMarkdown({ text, citations, onCite, citeLabel }: { text: string; citations: ReadonlyMap<string, Citation>; onCite: (c: Citation) => void; citeLabel: (c: Citation) => string }) {
  const components: Components = {
    a({ href, children }) {
      if (href?.startsWith("cite:")) {
        const c = citations.get(href.slice(5));
        if (!c) return null;
        return (
          <button
            type="button"
            onClick={() => onCite(c)}
            className="mx-0.5 inline-flex min-w-6 items-center justify-center rounded bg-citation-bg px-1.5 align-baseline font-mono text-xs font-semibold text-citation hover:underline"
            title={`${c.path}:${c.startLine}-${c.endLine}`}
            data-testid="citation"
            data-path={c.path}
          >
            {/* Name = visible number + description, so voice control can say what is shown (WCAG 2.5.3). */}
            {children}
            <span className="sr-only"> {citeLabel(c)}</span>
          </button>
        );
      }
      if (!href) return <span>{children}</span>;
      return (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-accent underline">
          {children}
        </a>
      );
    },
    img: () => null,
    pre: ({ children }) => <pre className="my-2 overflow-x-auto rounded-md border border-border bg-surface-raised p-3 font-mono text-xs leading-relaxed">{children}</pre>,
    code: ({ children, className }) => <code className={`font-mono text-[0.85em] ${className ? "" : "rounded bg-surface-raised px-1 py-0.5"}`}>{children}</code>,
    ul: ({ children }) => <ul className="my-2 ml-5 list-disc space-y-1">{children}</ul>,
    ol: ({ children }) => <ol className="my-2 ml-5 list-decimal space-y-1">{children}</ol>,
    p: ({ children }) => <p className="my-2 leading-relaxed">{children}</p>,
    h1: ({ children }) => <h3 className="mt-3 mb-1 font-semibold">{children}</h3>,
    h2: ({ children }) => <h3 className="mt-3 mb-1 font-semibold">{children}</h3>,
    h3: ({ children }) => <h4 className="mt-3 mb-1 font-semibold">{children}</h4>,
    table: ({ children }) => (
      <div className="my-2 overflow-x-auto">
        <table className="text-sm">{children}</table>
      </div>
    ),
    th: ({ children }) => <th className="border border-border px-2 py-1 text-left">{children}</th>,
    td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
  };
  return (
    <div className="text-[0.95rem] wrap-break-word" data-testid="answer-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeSanitize, schema]]} skipHtml urlTransform={safeUrl} components={components}>
        {withCitationLinks(readableRst(text), citations)}
      </ReactMarkdown>
    </div>
  );
}
