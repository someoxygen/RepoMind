# Human review result (Stage 5)

Sample: `human-review.md` in this folder (9 items, seed 5, from `2026-12-28-dev-baseline` and `2026-12-28-test-final`, judge `gemini-3.5-flash-lite`). Reviewed by the project owner on 2026-12-28.

| # | Question | Kind | Judge overall | Reviewer overall | Agree |
|---|---|---|---|---|---|
| 1 | `s5-axios-json-body-en` | code | `refused_wrongly` | partial | no |
| 2 | `s5-hono-secure-headers-default-tr` | setting | `correct` | correct | yes |
| 3 | `s5-hono-session-redis-tr` | unanswerable | `refused_correctly` | refused correctly | yes |
| 4 | `s5-scrapy-kafka-tr` | unanswerable | `refused_correctly` | refused correctly | yes |
| 5 | `s5-axios-http3-tr` | unanswerable | `refused_correctly` | refused correctly | yes |
| 6 | `s5-hono-smtp-mail-en` | unanswerable | `refused_correctly` | refused correctly | yes |
| 7 | `s5-scrapy-cookiejar-tr` | code | `correct` | correct | yes |
| 8 | `s5-scrapy-httpauth-tr` | code | `correct` | correct | yes |
| 9 | `s5-scrapy-captcha-en` | unanswerable | `refused_correctly` | refused correctly | yes |

- Overall verdicts: 8/9 agree (88.9%).
- Citation verdicts: all agree (100%).
- Limitations: the reviewer used AI assistance during the review, so this is not a fully independent human judgement; 5 of the 9 items are unanswerable questions (no citations, easy verdicts), so the agreement rests mostly on 4 items.
