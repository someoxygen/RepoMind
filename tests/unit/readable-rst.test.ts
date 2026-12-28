import { describe, expect, it } from "vitest";
import { readableRst } from "@/app/[locale]/snapshots/[id]/answer-markdown";

/** Stage 5: RST roles copied from docstrings are shown as readable text; code blocks are untouched. */
describe("readableRst", () => {
  it("code roles become inline code; ~ keeps the last part; an explicit title wins", () => {
    expect(readableRst("Set :setting:`DOWNLOADER_MIDDLEWARES` and :class:`~scrapy.http.Request`.")).toBe("Set `DOWNLOADER_MIDDLEWARES` and `Request`.");
    expect(readableRst("Uses :attr:`request.url <scrapy.Request.url>` and :py:meth:`Spider.parse`.")).toBe("Uses `request.url` and `Spider.parse`.");
    expect(readableRst("See :reqmeta:`dont_filter`, :signal:`spider_idle`, :func:`!w3lib.url.canonicalize_url`.")).toBe("See `dont_filter`, `spider_idle`, `w3lib.url.canonicalize_url`.");
  });
  it("prose roles become their label", () => {
    expect(readableRst("in the :ref:`job directory <job-dir>` (:doc:`topics/jobs`)")).toBe("in the job directory (topics/jobs)");
  });
  it("leaves fenced code blocks, inline code and plain text alone", () => {
    const fenced = "Before :class:`A`.\n\n```python\nx = ':class:`B`'\n```\nAfter :setting:`C`.";
    expect(readableRst(fenced)).toBe("Before `A`.\n\n```python\nx = ':class:`B`'\n```\nAfter `C`.");
    expect(readableRst("Write `:setting:` roles like this, a time 10:30 and a URL http://x.")).toBe("Write `:setting:` roles like this, a time 10:30 and a URL http://x.");
    // An unfinished fence while streaming stays code.
    expect(readableRst("Text\n```py\n:class:`X`")).toBe("Text\n```py\n:class:`X`");
  });
});
