# Aşama 5 — Kalite, güvenlik ve erişilebilirlik

Tarih: 2026-12-28 (Pasifik günü). Durum: 2026-12-28'de düzeltmelerle onaylandı; düzeltmeler §9'da. Aşama 6'ya geçilmedi, deploy yapılmadı.

İnceleme dosyaları:

- `docs/stage-5/eval-runs.md`: her eval çalıştırmasının özet tablosu ve soru soru sonuçları (komutla üretilir, elle yazılmadı).
- `evals/runs/<çalıştırma>/human-review.md`: insan kontrolü için örnekler (%30, sabit tohum) — yanıt, atıf yapılan kod ve hakem kararı yan yana.
- `docs/stage-5/saved-answers.md`: kayıtlı yanıt taslakları (12 soru × TR/EN, kaynak satırlarıyla). **Onayınız olmadan yayımlanmış sayılmaz.**
- `docs/stage-5/perf.json`, `docs/stage-5/perf-before.json`: production build sayfa hızı ölçümleri.

## 1. Değerlendirme kurulumu

- **Soru seti** (`evals/answers/questions-stage5.json`, ölçümden önce commit `a01688e`): 30 soru, 15 geliştirme / 15 test; repo başına 10 (axios, hono, scrapy); 15 TR / 15 EN; 6 yanıtsız (her sete 3), 6 varsayılan ayara bağlı (her sete 3). Her soruda beklenen dosyalar ve koddan yazılmış kısa doğru yanıt (`facts`, dosya:satır ile) var.
- **Koşucu** `pnpm eval` (`scripts/eval.ts`):
  - Her çalıştırma `evals/runs/<tarih>-<split>-<etiket>/` altında yeni bir klasör; var olan bir çalıştırmanın üzerine yazmayı reddeder.
  - Ham satırlar `answers.jsonl` ve `judge-<model>.jsonl` dosyalarına eklenir; başarısız denemeler de kalır, her soru için son başarılı satır sayılır.
  - Kotaya göre bölünür: günlük kalan istek `quota_counters`'tan okunur, çağrılar RPM'e göre aralıklanır, kota bitince durur ve `--resume <id>` / `--judge <id>` komutunu yazar.
  - Geçici hatalarda (429, 503, yarıda kesilen akış) bekleyip en fazla 3 kez yeniden dener; yeniden denemeler de `--max` sınırına sayılır.
- **Ölçütler**:
  - Recall@5: yanıtın kullandığı aramanın (hybrid_priority) ilk 5 dosyasında beklenen dosyaların payı.
  - Geçerli atıf: dosya, satırlar ve tam bu satırlarla bir parça snapshot'ta var.
  - Destekleyen atıf: hakem, atıf yapılan satırların işaretin bağlı olduğu cümleyi desteklediğini söylüyor.
  - Doğru ret: yanıtsız soruda "kanıt yok" yanıtı.
- **Hakem** (`scripts/lib/judge.ts`, `judge.v1`, JSON şema):
  - Yalnızca soruyu, referans yanıtı, yanıt metnini ve atıf yapılan kod satırlarını görür. Model adı, kullanım ve zaman alanları gönderilmez; bunu birim testi doğruluyor (`tests/unit/eval-judge.test.ts`: istemde "gemini", "flash", "hydrogen" ve kullanım alanları yok).
  - Atlanan atıf "desteklemiyor" sayılır.
- **Yanıt modeli**: üretimdeki yol (`answer.v3`, aynı arama, bağlam ve prompt), `gemini-3.5-flash-lite` sabit (`pinnedModel`, yedek zincir kapalı).

## 2. Sonuçlar

### 2.1 Özet

| Çalıştırma | Set | Varyant | Recall@5 | Beklenen dosya bağlamda | Geçerli atıf | Destekleyen atıf | Yanıtsız → doğru ret | Yanıtlanabilir → ret | Doğru / kısmi / yanlış |
|---|---|---|---|---|---|---|---|---|---|
| `2026-12-28-dev-baseline` | geliştirme | mevcut | %66,7 | %70,8 | 22/22 | 20/22 (%90,9) | 3/3 | 2/12 | 7 / 2 / 1 |
| `2026-12-28-dev-links` | geliştirme | sembol bağlama (deneme) | %66,7 | %75,0 | 22/22 | 20/22 (%90,9) | 3/3 | 3/12 | 9 / 1 / 0 |
| `2026-12-28-dev-expansion` | geliştirme | sorgu genişletme (deneme, §9) | %62,5 | %70,8 | 29/29 | 25/29 (%86,2) | 3/3 | 2/12 | 9 / 1 / 1 |
| **`2026-12-28-test-final`** | **test (bir kez)** | **mevcut** | **%87,5** | %91,7 | **28/28** | **27/28 (%96,4)** | **3/3** | 0/12 | 12 / 0 / 0 |

Hakem: hepsinde `gemini-3.5-flash-lite`; bu son hakem sonucudur. Hydrogen 2026-12-31'de 15 kararın 8'ini verdi, tamamlayamadı (§2.4). Soru soru tablolar: `docs/stage-5/eval-runs.md`.

**Test seti hedefleri** (tek çalıştırma, değiştirilmeden):

| Hedef | Sonuç | Durum |
|---|---|---|
| Recall@5 ≥ %80 | %87,5 (TR %90,0, EN %85,7; ayar soruları %66,7) | tuttu |
| Geçerli atıf %100 | 28/28, kaldırılan işaret 0 | tuttu |
| İddiayı destekleyen atıf ≥ %85 | 27/28 = %96,4 (1 kısmi: `s5-axios-headers-case-tr`) | tuttu (hakem sınırlamasıyla, §2.4) |
| Yanıtsız soruların tamamında doğru ret | 3/3 | tuttu |

- Test setinde 12 yanıtlanabilir sorunun 12'si hakemce "doğru"; yanlış ret yok.
- Test ölçümü temiz: bu aşamada sisteme kalıcı bir değişiklik girmedi (iki bağlam denemesi geri alındı, §2.3), yani test setinde ölçülen sistem, geliştirme setindeki temel ölçümle aynı. Test seti ayar seçmek için kullanılmadı.
- Geliştirme ile test arasındaki fark büyük (Recall@5 %66,7 → %87,5). Geliştirme setindeki üç soru aramanın zor olduğu yerlere denk geldi (aşağıda). 15'er soruyla bu fark kesin bir kalite farkı sayılmamalı.
- Ayar sorularında test Recall@5 %66,7: üç ayar sorusunun ikisinde (`s5-axios-absolute-url-en`, `s5-scrapy-download-timeout-en`) iki beklenen dosyadan biri ilk 5'te yok. Yine de yanıtlar doğru, çünkü varsayılan değeri atayan parça `answer.v3`'ün ayar adımıyla bağlama ekleniyor.
- Gecikme (test, medyan): ilk metin 1,0 sn, toplam 4,0 sn, en uzun 5,9 sn. Her çalıştırmada 1 akış Gemini tarafında yarıda kesildi (`STREAM_INTERRUPTED`); yeniden denemeyle tamamlandı, ilk deneme ham dosyada duruyor.

### 2.2 Geliştirme setindeki hatalar (temel ölçüm)

- `s5-scrapy-redirect-default-tr` — **yanlış**: `REDIRECT_MAX_TIMES = 20` değerini atayan satır ve onu okuyan kod (`RedirectMiddleware.__init__`, `_redirect`) bağlama girmedi; model "kaynakta yönlendirme sayısını sınırlayan bir varsayılan yok" diyerek yanlış bir genelleme yaptı (bir değer uydurmadı, ama olmayan bir şeyi "yok" dedi).
- `s5-hono-http-exception-tr` — kısmi: `#handleError` / `errorHandler` bağlamda yok.
- `s5-axios-progress-throttle-tr` — kısmi: `progressEventReducer.js` ilk 5'te ve bağlamda yok.
- `s5-axios-json-body-en`, `s5-scrapy-urllength-en` — yanlış ret: beklenen dosya (`lib/defaults/index.js`, `scrapy/spidermiddlewares/urllength.py`) aramada ilk 5'e girmedi; model doğru biçimde "kanıt yok" dedi.

### 2.3 "Ayarı okuyan kod bağlama girmiyor": iki genel deneme, ikisi de geri alındı

Repoya veya soruya özel kural yazılmadı; ikisi de yalnızca isim ve yapı kullanıyordu.

1. **Sembol bağlama** (`links`): bağlamdaki ilk 6 kaynak parçanın çağırdığı fonksiyonların ve okuduğu `this.x` / `self.x` özniteliklerinin tanımları eklendi. Hedefler aynı dosya ve import edilen dosyalar, en fazla 2 adım, 4 parça, 1.800 token. Geliştirme setinde ölçüldü:
   - Recall@5 aynı (%66,7); beklenen dosya bağlamda %70,8 → %75,0; destekleyen atıf aynı (%90,9).
   - Hakem sayıları iyileşti (doğru 7 → 9, yanlış 1 → 0), ama parça parça bakınca **yalnızca bir soruda** fark bağlamadan geliyor: `s5-axios-progress-throttle-tr` (`progressEventReducer.js` eklendi, kısmi → doğru).
   - Diğer iki değişimde eklenen parçalar ilgisizdi (`hono-http-exception`: `context.ts`, `url.ts`; `scrapy-redirect`: `_download_handlers.py`). Bu farklar modelin çalıştırmadan çalıştırmaya değişkenliği.
   - Hedeflenen ayar sorusu (`scrapy-redirect`) düzelmedi; "yanıtlanabilir → ret" 2'den 3'e çıktı; 15 sorunun 13'üne parça eklendi; giriş tokeni +%2,5.
   - Karar: **güvenilir fayda yok, geri alındı.**
2. **Ayarı okuyan kod** (`readers`): bağlamda varsayılan değeri görünen bir ayarı (`NAME = değer`, `name: değer`) okuyan kaynak parça ve aynı dosyada o değeri sakladığı özniteliği kullanan parça eklendi. Gerçek kota harcamadan önce sahte modelle yalnızca bağlam üretildi (`EVAL_RUNS_DIR` ile geçici klasöre):
   - 15 sorunun yalnızca 3'üne parça ekledi, hepsi ilgisiz (`InterceptorManager.js`, `_idna_patch.py`, `mail.py`).
   - Asıl vaka `scrapy-redirect`'te ayarın tanım satırı (`default_settings.py:574-577`) bağlamda **yok**, yani başlanacak bir nokta yok.
   - Karar: **ölçülmeye değmedi, geri alındı.**
- Sonuç: sorun bağlama adımında değil, aramada. Ayarın kendisi soruda adıyla geçmeyince (TR "yönlendirme" ↔ `REDIRECT_*`), ne tanım ne okuyan kod ilk sıralara giriyor.
  - Aynı şey kayıtlı yanıtlarda da görüldü (§3).
  - Olası yönler (bu aşamada yapılmadı): Aşama 3A'da kapalı tutulan sorgu genişletme (`QUERY_EXPANSION`) veya ayar adlarını sembol olarak indekslemek.
- Geri alınan kod `src/modules/answer/links.ts` idi; deneme çalıştırması (`evals/runs/2026-12-28-dev-links`) kanıt olarak duruyor.

### 2.4 Hakem: Hydrogen iki günde tamamlayamadı, son hakem 3.5 Flash-Lite

- `gemini-4-hydrogen` ile hakem 2026-12-28'de (1. gün) iki kez denendi: 8 istek, hepsi ~270–360 ms içinde başarısız; 0 karar.
  - Ham kayıtlar (değiştirilmedi): `evals/runs/2026-12-28-test-final/judge-gemini-4-hydrogen.jsonl` 8 satırın hepsinde `RATE_LIMITED`; aynı saniyelerdeki 8 `usage_events` satırında (`llm_judge`) `error:unavailable`.
  - Neden ikisi farklı: sağlayıcı hatası `unavailable` sınıfındaydı (`gemini.ts`: HTTP 503 veya 500 ya da `service_unavailable` / `api_error` kodu; ham kayıt HTTP durumunu tutmuyor, bu yüzden "503" diye kesin yazılamaz). Router bunu doğru kaydetti, ama hakemde tek model sabit olduğu için zincir hemen bitti ve zincir sonunda gün sınırı yoksa her durumda `RATE_LIMITED` dönüyordu. Yani hakem dosyasındaki `RATE_LIMITED` yanlış sınıflandırmaydı; Hydrogen'e hız sınırı uygulanmadı.
  - Düzeltme (§9.1): router artık yalnızca 503/500/zaman aşımı (ve onların bıraktığı bekleme) ile biten zincirde `UNAVAILABLE` döndürüyor; yanıt yolu bunu `UPSTREAM_UNAVAILABLE`'a (kayıtlı yanıtlar) çeviriyor; eval geçici hata sayıyor. Testler: `tests/integration/model-router.test.ts`, `tests/integration/answer.test.ts`. Hydrogen 2026-12-27'de de analiz çağrılarında 503 ve zaman aşımı vermişti, ama o gün hakem olarak denenmedi.
- **2. deneme (2026-12-31, Pasifik günü; 21:29–21:41 UTC)**: aynı 15 test yanıtı, yeniden üretilmedi. Sınır 15 istek; önce 3 istek (`--max 3`), üçü de başarılı olunca kalanı (`--max 12`).
  - Sağlayıcıya giden istek **10**: 8 karar (ilk metne/yanıta 5,8–152,5 sn), sonra `s5-hono-smtp-mail-en`'de 2 kez `error:unavailable` (188 ve 247 ms; `usage_events`).
  - Hakem dosyasında bu soru için 4 başarısız satır var, hepsi `UNAVAILABLE` (yeni sınıflandırma doğru çalıştı). İkisi (2 ms) sağlayıcıya gitmedi: 503'ün bıraktığı bekleme süresinde router modeli atladı.
  - Koşucu 3 yeniden denemeden sonra durdu. Kalan sınır 5 istek, eksik karar 7; yani 15 istek içinde tamamlanamazdı, devam edilmedi ve yeni gün beklenmedi.
  - Kalan 7 soru: `s5-hono-smtp-mail-en`, `s5-hono-logger-tr`, `s5-scrapy-download-timeout-en`, `s5-scrapy-cookiejar-tr`, `s5-scrapy-httpauth-tr`, `s5-scrapy-captcha-en`, `s5-scrapy-logstats-en`.
- **Karar: son hakem sonucu `gemini-3.5-flash-lite`** (15/15). İki hakemin kararları karıştırılmadı; bu rapordaki bütün sayılar 3.5 Flash-Lite'tan.
- Yalnızca bilgi için (sonuca katılmadı): Hydrogen'in verdiği 8 kararda genel karar 3.5 Flash-Lite ile **8/8** aynı (7 doğru, 1 doğru ret); atıf kararları **12/13** aynı. Ayrılan atıf `s5-axios-headers-case-tr` c2: Hydrogen "destekliyor", 3.5 FL "kısmi". Hydrogen'in karar verdiği sorular test setindeki sıranın ilk 8'i (5 axios, 3 hono; scrapy hiç yok); 8 örnekle uyuşma oranı genellenmemeli.
- Sınırlama: hakem modeli yanıtı üreten modelle aynı. Hakem kör (hangi modelin yazdığını görmüyor), ama aynı modelin kendi yanıtlarına daha hoşgörülü olma riski var. Bu yüzden insan kontrolü (§2.5) önemli.

### 2.5 İnsan kontrolü (%30)

- `evals/runs/2026-12-28-test-final/human-review.md` (sonuç: `human-review-result.md`): temel geliştirme çalıştırması + test çalıştırmasının 30 kararından 9'u (sabit tohum 5): 5 yanıtsız, 1 ayar ve 3 kod sorusu (biri yanlış ret). Her örnekte yanıt, atıf yapılan kod ve hakemin genel ve atıf kararları yan yana; işaretlemek için kutucuklar var.
- **Sonuç** (sizin işaretlemeniz, 2026-12-28):
  - Genel karar: 9 örneğin 8'inde hakemle aynı → **%88,9 uyuşma**. Ayrılan örnek: 1. örnek `s5-axios-json-body-en` — hakem "yanlış" (yanlış ret), sizin kararınız **"kısmi"**.
  - Atıf kararları: hepsinde aynı → **%100 uyuşma**.
- **Sınırlamalar**:
  - İncelemede yapay zekâ desteği alındı; uyuşma oranı tamamen bağımsız bir insan değerlendirmesi değil.
  - 9 örneğin 5'i yanıtsız soru (doğru ret); bunlarda atıf yok ve karar kolay. Uyuşma oranı en çok kod ve ayar sorularındaki 4 örneğe dayanıyor; örnek küçük.

## 3. Kayıtlı yanıtlar

> 2026-12-28 onayından sonraki durum §9.3'te; aşağısı ilk taslağın kaydı.

- Her demo repo için 4 soru (`evals/saved/questions.json`), TR ve EN yanıtlar üretim yolundan (`answer.v3`, aynı arama ve bağlam), `gemini-3.5-flash-lite` sabit. Komut: `pnpm saved:draft` (kotaya göre durur, kaldığı yerden sürer; `--redo id:lang` yeniden üretir; her deneme `evals/saved/drafts.jsonl` dosyasına eklenir, üzerine yazılmaz).
- TR ve EN ayrı üretilir; `demo_questions.citations` tek liste tuttuğu için iki dilin geçerli atıfları birleştirilip yeniden numaralandı (`mergeCitations`). Geçersiz atıf: 0.
- Gözden geçirmede iki soru düzeltildi (ayrıntı dosyadaki "İnceleme notu" satırlarında):
  - `axios-validate-status`: ayar adı geçmeyen TR soru iki kez ret aldı. Soru metnine `validateStatus` eklendi; iki dil yeniden üretildi.
  - `scrapy-dupefilter`: ayar adı geçmeyen TR soru bir kez ret aldı, bir kez de varsayılanı yanlış söyledi (`BaseDupeFilter`; doğrusu `RFPDupeFilter`, `scrapy/settings/default_settings.py:386`). Soru metnine `DUPEFILTER_CLASS` eklendi; iki dil yeniden üretildi.
  - Bu iki durum, değerlendirmede görülen sorunla aynı: ayarın değerini atayan satır bağlama girmiyor (§2.3).
- Zayıf noktalar (dosyada işaretli): `scrapy-middleware-order` yalnızca docs ve `default_settings.py`'ye atıf yapıyor; sıralamayı yapan kod (`scrapy/utils/conf.py`) bağlamda yok. `scrapy-flow` EN yanıtının ilk iki adımı atıfsız.
- Veritabanına yazılmadı. Yayımlama Aşama 6'daki `demo:publish` ile, onayınızdan sonra.

## 4. Güvenlik

Testler: `tests/unit/security.test.ts` (45), `tests/integration/security.test.ts` (20), `tests/unit/log-fields.test.ts`, `tests/e2e/security-headers.spec.ts`; Aşama 2'nin arşiv testleri (`tests/unit/archive-security.test.ts`) ve Aşama 3'ün injection testleri yerinde.

| Konu | Ne test edildi | Bulunan ve düzeltilen |
|---|---|---|
| SSRF | `parseGitHubUrl`: IP, localhost, kullanıcı bilgisi, kodlanmış ve `..` içeren URL'ler reddedilir. `GitHubRepositorySource` sahte `fetch` ile: yönlendirmeler elle izlenir, metadata yönlendirmesi izlenmez, arşiv isteği `redirect: "error"`, kimlik başlığı arşiv host'una gitmez, güvensiz yol parçaları reddedilir | — |
| Zip bomb, symlink, büyük/çok dosya | Aşama 2 testleri (açılmış boyut, dosya sayısı, dosya boyutu sınırları; symlink/hardlink/aygıt atlanır) | — |
| Path traversal | `files` API'si ve `getSnapshotFile`: `../`, mutlak yol, ters bölü, kodlanmış varyantlar, NUL ve kontrol karakterleri → 404 | **NUL içeren yol Postgres hatasıyla 500 veriyordu**; artık kontrol karakterli yollar sorguya gitmeden reddediliyor (`src/modules/answer/paths.ts`). Tarayıcı geçmişindeki yollar için de aynısı |
| Prompt injection | Injection fixture'ı (Aşama 3) + `[fake:hostile]`: bilinmeyen atıf düşer, HTML çalışmaz | — |
| XSS | Model çıktısında `<script>`, olay öznitelikleri, `javascript:`/`data:`/`vbscript:` bağlantıları, resimler, iç içe Markdown vektörleri; `safeUrl` | — |
| Sahte IP başlığı | `TRUSTED_PROXY=none` iken `X-Forwarded-For`/`X-Real-IP` ile IP sınırı aşılamaz | **Önceden `none` iken de `X-Forwarded-For` okunuyordu**: başlığı değiştirerek günlük 10 soru sınırı aşılabilirdi. Artık `none` iken başlıklar hiç okunmuyor; `vercel` iken `x-real-ip` → ilk XFF değeri, IP biçiminde değilse `unknown`. `REGION_CHECK=vercel` ve production `TRUSTED_PROXY=vercel` ister (açılışta doğrulanır) |
| Sahte ülke başlığı | AEA/CH/UK/boş/geçersiz başlık → kayıtlı yanıt; model ve embedding çağrılmaz | — |
| Snapshot sınırı | A snapshot'ında B'nin dosyası servis edilmez; varsayılan ayar parçaları yalnızca A'dan gelir (aynı içerikli iki snapshot'ta farklı değerle); geçmişte B'nin dosyaları verilse de yanıt yalnızca A'dan atıf yapar; kayıtlı yanıtlar snapshot'a özeldir | — |
| Eşzamanlı kota | 25 paralel istek, sınır 5 → tam 5 kabul, fazla sayım yok; dakika ve gün pencereleri birlikte. ModelRouter rezervasyon testleri (Aşama 3) yerinde | — |
| Loglar | Kayıt tutan logger ile normal, `[fake:hostile]` ve `[fake:interrupt]` yanıtlar: soru işareti, kod parçası, sahte anahtar ve IP sırrı loglarda yok. Statik test: `src/` içindeki tüm log çağrılarının alanları (yasak alan adları yok; `console` yalnızca `worker/main.ts`) | — |

**Başlıklar** (`src/security-headers.ts`):

- Sayfalar: istek başına nonce'lu CSP — `default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; frame-src 'none'; worker-src 'self' blob:; manifest-src 'self'`.
  - Nonce `src/proxy.ts`'te üretilir, istek başlığıyla Next.js'e ve tema betiğine (`next-themes`) geçer.
  - `style-src 'unsafe-inline'` kaldı: React Flow ve satır içi stil öznitelikleri bunu gerektiriyor; betik çalıştırmaya izin vermez.
  - Geliştirmede yalnızca `'unsafe-eval'` eklenir (React hata ayıklama), production'da yok (testli).
  - Bedeli: kök layout `x-nonce` okuduğu için sayfalar statik değil, her istekte sunucuda üretilir. Ölçümde TTFB ~150 ms (§6).
- API: `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`.
- Hepsinde: HSTS (2 yıl, alt alan adları), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy` (kamera, mikrofon, konum, ödeme, USB, browsing-topics kapalı), COOP/CORP `same-origin`, `X-DNS-Prefetch-Control: off`.
- E2E: her betik öğesinde nonce var, her istekte nonce değişiyor; CSP ihlali konsol hatası olduğu için ortak fixture onu her spec'te hata sayıyor (tüm E2E geçti).
- Uygularken bulunan hata: nonce'u eklemek için isteği `new Request(...)` ile sarmak `next-intl`'in yönlendirmesini bozdu (`/` → `/tr` yönlendirmesi kayboldu, tema betiği nonce'suz kaldı). `NextRequest` ile sarınca düzeldi; E2E bunu yakaladı.

**Bağımlılık taraması** (`pnpm audit`):

- Production bağımlılıkları: açık yok (`pnpm audit --prod`).
- Tüm bağımlılıklar: 1 orta düzey bulgu — esbuild ≤0.24.2 (GHSA-67mh-4wv8-2f99, esbuild'in `serve` geliştirme sunucusuna her sitenin istek atabilmesi). Yol: `drizzle-kit > @esbuild-kit/esm-loader > @esbuild-kit/core-utils > esbuild`. Bu zincir yalnızca `pnpm db:generate` sırasında TypeScript dosyası yüklemek için çalışır ve `serve` çağırmaz (paket kodunda `serve(` yok); deploy edilmez. **Etkilemiyor**; esbuild'i zorla yükseltmek `drizzle-kit`'i bozabileceği için override eklenmedi.

## 5. Arayüz ve erişilebilirlik

Test: `tests/e2e/a11y.spec.ts` (axe-core 4.14.1, WCAG 2.0/2.1/2.2 A ve AA kuralları).

- **Otomatik tarama**: ana sayfa, Özet, Mimari, Sor (yanıt + açık kod paneli), 404; TR/EN × açık/koyu tema × masaüstü/mobil. İlk çalıştırmada bulunan ve düzeltilenler:
  - Dil seçici: görünen metin "TR"/"EN", erişilebilir ad "Türkçe"/"English" (WCAG 2.5.3, ad görünen metinle başlamalı). Artık ad "TR Türkçe".
  - Atıf düğmeleri: görünen "1", ad "Open …, lines …" → ad artık görünen numarayla başlıyor.
  - Özet'teki dosya düğmeleri hedef boyutu 24 px'in altındaydı (WCAG 2.5.8) → `min-h-6`.
  - Kod paneli kaydırma alanı klavyeyle odaklanamıyordu → `tabIndex=0`, `role=region`, ad = dosya yolu.
  - Kontrast: iki temada da ihlal çıkmadı.
- **Yalnızca klavye** (masaüstü):
  - İlk Tab "İçeriğe geç" bağlantısı (yeni, TR/EN), Enter ile ana içeriğe odak.
  - Sekmeler WAI-ARIA düzenine çevrildi: tek Tab durağı, ←/→/Home/End ile geçiş ve seçim (önceden her sekme ayrı Tab durağıydı, ok tuşları çalışmıyordu).
  - Soru yazma ve gönderme (Enter), atfa Tab ile gidip Enter ile kod panelini açma (odak kapatma düğmesine geçer), Escape ile kapatma ve **odağın açan atfa dönmesi** (önceden odak sayfa başına düşüyordu; yanıt Markdown'ı yeniden çizildiğinde düğme yeniden oluştuğu için açan öğe test kimliği ve sırasıyla da hatırlanıyor), Mimari modül listesinde seçim.
  - İlk 25 Tab durağının hepsinde görünür odak göstergesi.
- **%200 yakınlaştırma ve yeniden akış**: 1280×800 pencerede %200 = 640×400 CSS px; WCAG yeniden akış ölçütü 320 px. İki genişlikte, iki dilde ana sayfa ve üç sekme: yatay kaydırma yok, kesilen metin yok (`overflow: hidden` içinde taşan veya ekrandan çıkan metin aranır). 320 px'te sekme şeridi ekrandan taşıyordu → sarılıyor.
- **TR/EN çeviriler**: yeni birim testi (`tests/unit/messages.test.ts`): iki dilde aynı 258 anahtar, aynı ICU yer tutucuları, boş metin yok, İngilizce kalmış Türkçe metin yok (yalnızca "Commit", "Model" ve dil adları bilerek aynı).

## 6. Sayfa hızı (production build)

`pnpm perf` (`scripts/perf.ts`): Playwright Chromium, 412×823 mobil görünüm, 4× CPU yavaşlatma, 150 ms RTT, 1,6 Mbit/s (Lighthouse mobil varsayılanlarına yakın). Her sayfa 3 kez yeni bağlamda yüklendi, medyan. Yerel `next start` + dev veritabanı, axios snapshot'ı.

| Sayfa | TTFB | FCP | LCP | CLS (önce → sonra) | TBT | JS | Toplam |
|---|---|---|---|---|---|---|---|
| Ana sayfa | 153 ms | 784 ms | 784 ms | 0 → 0 | 173 ms | 193 KB | 211 KB |
| Sor | 153 ms | 676 ms | 2312 ms | 0 → 0 | 96 ms | 271 KB | 291 KB |
| Özet | 152 ms | 680 ms | 2668 ms | **0,22 → 0** | 107 ms | 271 KB | 293 KB |
| Mimari | 153 ms | 672 ms | 2700 ms | **0,184 → 0** | 123 ms | 271 KB | 295 KB |

- Belirgin sorun düzen kaymasıydı (CLS > 0,1 "kötü"): snapshot verisi hidrasyondan sonra gelirken alt bilgi önce ekranın altında çiziliyor, içerik gelince aşağı itiliyordu. Snapshot sayfası artık ilk boyamadan itibaren ekran yüksekliğini ayırıyor; CLS dört sayfada da 0.
- Kalan: Özet ve Mimari'de LCP ~2,7 sn (iyi eşiği 2,5 sn), bu yavaşlatılmış ağda. İçerik istemcide iki sıralı istekle geliyor (snapshot durumu, sonra sekmenin verisi). Düzeltmesi veri yüklemeyi sunucuya taşımak; Aşama 6'da Vercel'de gerçek ölçümle değerlendirilmeli, bu aşamada yapılmadı.
- Ölçüm yereldir; Vercel + Neon gecikmesi farklı olacak.

## 7. Kontroller

Hepsi 2026-12-28'de, son değişikliklerden sonra çalıştırıldı:

| Komut | Sonuç |
|---|---|
| `pnpm lint` | temiz (ESLint + sınırlar; dependency-cruiser: 158 modül, döngü yok) |
| `pnpm typecheck` | temiz |
| `pnpm test` | 25 dosya, 289 test geçti |
| `pnpm test:integration` | 10 dosya, 122 test geçti |
| `pnpm build` | başarılı |
| `pnpm build:trace` | 7/7 kontrol temiz (.env, testler, eval verisi, ekran görüntüleri, docs, .git, scripts izlenmiyor) |
| `pnpm test:e2e` | 232 geçti, 18 atlandı (yalnızca masaüstü/mobil projeye özel testler ve onaylı ekran görüntüsü kayıtları) |
| `pnpm audit --prod` | açık yok |

CI `APP_PROFILE=fake` ile, ağsız kalır; yeni E2E dosyaları (`a11y`, `security-headers`) ağ kullanmaz.

Ayarlar değişmedi: `QUERY_EXPANSION=off`, `EVIDENCE_GATE_ENABLED=false`, canlıda `LIVE_ASK_ENABLED=false`. Deploy yapılmadı.

Not: makinede bana ait olmayan, ayrık bir kilo worktree'si var (`C:/Users/Dizutsu/.local/share/kilo/worktree-pool/repomind-10c9b618f02e/verbena-dreadnought`, HEAD eski e-posta yeniden yazımından önceki `5a77aab`). Dokunmadım; push edilmediği sürece zararsız, ama eski Gmail adresli commit'leri tutuyor.

## 8. Onay

Aşama 5, 2026-12-28'de 17 düzeltmeyle onaylandı; düzeltmeler §9'da. Kayıtlı yanıtlar: 2027-01-01'de hazırlanmış 8 yanıttan 5'i onaylandı (`axios-interceptors`, `axios-validate-status`, `hono-route-mount`, `scrapy-middleware-order`, `scrapy-dupefilter`); 3'ü (`scrapy-flow`, `axios-merge-config`, `hono-compose` TR) aynı gün istenen düzeltmelerle yeniden onay bekliyor (§9.3). Önceki onay listesi (insan kontrolü, hakem, kayıtlı yanıtlar) bu düzeltmelerle kapandı.

## 9. Onaydan sonraki düzeltmeler (2026-12-28)

### 9.1 Değerlendirme

1. **Hakem (Hydrogen, 2. gün)**: 2026-12-31'de aynı 15 test yanıtında bir kez çalıştı: 10 istek, 8 karar, sonra 503/500 (`unavailable`). Tamamlanamadı; **3.5 Flash-Lite son hakem**, sınırlamasıyla (aynı model hem yanıtlıyor hem hakemlik yapıyor; §2.4). Hydrogen'in 8 kararı bilgi olarak §2.4'te (genel karar 8/8, atıf 12/13 aynı), sonuçlara katılmadı. 1. gündeki `RATE_LIMITED` kaydının nedeni ve kod düzeltmesi §2.4'te.
2. **İnsan kontrolü**: §2.5'e işlendi (genel karar %88,9, atıf kararları %100; sınırlamalar yazıldı).
3. **README**: geliştirme ve test sonuçları tek tabloda (`README.md` → "Answer quality").
4. **Sorgu genişletme (`QUERY_EXPANSION`)**: yalnızca geliştirme setinde bir kez denendi (`2026-12-28-dev-expansion`, `expansion: all`, genişletme modeli `gemini-3.1-flash-lite`; yanıt modeli ve hakem aynı). Ölçüt: Recall@5 ve doğru yanıt artmalı, yanlış ret artmamalı.

   | | Temel | Genişletme |
   |---|---|---|
   | Recall@5 | %66,7 | **%62,5 (düştü)** |
   | Doğru / kısmi / yanlış | 7 / 2 / 1 | 9 / 1 / 1 |
   | Yanıtlanabilir soruda ret | 2/12 | 2/12 (hakem birini "yanlış ret", `s5-axios-json-body-en`'i "yanlış" saydı) |
   | Destekleyen atıf | %90,9 | %86,2 |

   - Recall@5 düştüğü için ölçüt tutmadı. Doğru sayısındaki artış (+2) 15 soruda model değişkenliği sınırında (§2.3'teki deneme de benzer bir oynama gösterdi) ve hedeflenen ayar sorusu (`scrapy-redirect`) yine "kısmi".
   - Karar: **kapalı kaldı** (`QUERY_EXPANSION=off`). Yanlış ret artmadı (2 → 2), ama Recall@5 ölçütü tutmadığı için 8 yeni soruyla doğrulama yapılmadı ve yeni soru yazılmadı. Eval koşucusunda `expansion` varyantı ve arama izinde `extraTerms` alanı kaldı (Recall hesabı genişletme terimleriyle yapılan aramayı yeniden üretebilsin diye); üretim davranışı değişmedi.

### 9.2 Hakem dışı değerlendirme dosyaları

- `docs/stage-5/eval-runs.md` genişletme çalıştırmasını da içeriyor (komutla yeniden üretildi).

### 9.3 Kayıtlı yanıtlar

- **Onaylananlar (5)**: `axios-adapters`, `hono-router`, `hono-compose`*, `hono-json`, `scrapy-autothrottle` — model yanıtı olarak kalıyor (`evals/saved/questions.json` → `approved: 2026-12-28`).
- **Hazırlanmış ve gözden geçirilmiş yanıtlar (8)**: talimattaki 7 yanıt, atıf yapılan koddan elle yeniden yazıldı (`evals/saved/reviewed.json`: her birinde gözden geçirme notu, atıflar, TR ve EN). Model çıktısı gibi gösterilmiyorlar:
  - Veride `origin: "reviewed"`, `model: null`.
  - Veritabanında yeni sütun `demo_questions.answer_origin` (`model` | `reviewed`, varsayılan `model`; migration `0005`).
  - Arayüzde kayıtlı yanıtın altında kaynağı yazıyor: "Hazırlanmış ve gözden geçirilmiş yanıt" / "Prepared and reviewed answer"; model yanıtlarında "Kayıtlı model yanıtı · <model>". E2E testi iki etiketi de doğruluyor.
- \* **`hono-compose` onaydan sonra değişti** (madde 13 denetimi): TR yanıt kodda olmayan bir `nextFn` adı kullanıyordu (kod `next` olarak satır içi bir ok fonksiyonu veriyor) ve EN'deki `onNotFound` adımı TR'de yoktu. TR düzeltildi; EN aynı. Bu yüzden hazırlanmış yanıta geçti ve yeniden onayınızı bekliyor.
- **Madde 13 denetimi (12 yanıtın hepsi)**: `pnpm saved:draft --report` artık her atıflı cümledeki kod adlarının (sınıf, fonksiyon, metot) atıf yapılan satırlarda veya o parçanın sembolünde geçip geçmediğini denetliyor ve sonucu her yanıtın altına "Sembol denetimi" olarak yazıyor. Atıflar snapshot'taki parçalarla birebir denetleniyor; bilinmeyen bir işaret varsa rapor durur.
  - İlk denetimde 6 uyumsuzluk çıktı. Elle bakıldı: `hono-compose` `nextFn` (gerçek hata, düzeltildi); `axios-merge-config` `axios.create()` (atıf eksikti, `lib/axios.js:21-44` eklendi); diğerleri yöntem adının sınıfı atıf dışında kalan yanlış alarmlardı (denetim artık sondaki adı arıyor).
  - Kalan tek uyarı yanlış alarm: `hono-json` EN'de `Context` sınıfı. `json` metodu `src/context.ts` içindeki `Context` sınıfında, sınıf satırı atıf aralığının dışında. Yanıt onaylı, değiştirilmedi.
- Değişen yanıtlar ve ne değişti:

  | Yanıt | Değişiklik |
  |---|---|
  | `scrapy-dupefilter` | `RFPDupeFilter.request_seen`, parmak izi hesabı (`scrapy/utils/request.py`) ve `default_settings.py:386` (`DUPEFILTER_CLASS`) üzerine yeniden yazıldı; `DiskDupeFilter`'ı gösteren atıf, `shell.py` ve test atıfları kaldırıldı. |
  | `scrapy-flow` | örümcek → engine → scheduler (ekleme) → engine (alma) → downloader (ara katmanlar, indirme) → yanıt → scraper → örümcek akışı, her adım kendi koduyla (15 atıf). TR'deki eksik scheduler'a ekleme adımı var. |
  | `axios-merge-config` | TR, EN ile aynı kapsamda koddan yazıldı: `data` yalnızca istekten, `headers` derin ve büyük/küçük harf duyarsız birleşir, diğer alanlarda istek değeri varsayılanı ezer; `validateStatus` istisnası; `axios.create()` atfı. |
  | `axios-interceptors` | TR "sondan ekneye" düzeltildi; EN 2. adım: ayar interceptor'ın değil isteğin `config.transitional` değerinden okunuyor (`transitionalDefaults` yedeğiyle). |
  | `hono-route-mount` | `#clone` incelendi: alt uygulamanın kopyası ana uygulamanın `router`'ını ve rota listesini paylaşıyor, rotalar ana uygulamaya ekleniyor (TR 5. adım düzeltildi). EN `basepath` → `basePath`. |
  | `axios-validate-status` | iki dile `lib/defaults/index.js` (varsayılan `validateStatus`) ve `lib/core/settle.js` atfı. |
  | `scrapy-middleware-order` | sıralama kodu (`scrapy/utils/conf.py` `build_component_list`, `_BASE` birleştirme, yöneticideki ekleme sırası) atıflandı; `:setting:` işaretleri temizlendi. |
  | `hono-compose` | yukarıda (\*). |

- Yayımlama yine Aşama 6'da `demo:publish` ile; `answers.json` durumu "not published".

### 9.4 RST işaretleri

- Yanıt metni (canlı ve kayıtlı) çizilmeden önce Sphinx/RST rolleri okunur metne çevriliyor (`readableRst`, `answer-markdown.tsx`): `:class:` / `:setting:` / `:attr:` / `:meth:` / `:func:` / `:reqmeta:` / `:signal:` vb. satır içi koda (`~a.b.C` → `C`, `başlık <hedef>` → başlık), `:ref:` / `:doc:` düz metne. Çitli kod bloklarına (yarım kalan akıştaki açık blok dahil) ve satır içi koda dokunulmuyor. Birim testi: `tests/unit/readable-rst.test.ts`.

### 9.5 Mimari diyagramı

- **Genişlik ve yükseklik**: 1024 px ve üstünde, kod paneli yan yana açık değilken diyagram sayfa sütunundan taşıp ekran genişliğini kullanıyor (kenarlarda 16 px; yatay kaydırma yok). Yükseklik grafiğin okunur ölçekte gerektirdiği kadar, en fazla ekran yüksekliği − 8 rem.
- **Okunur ölçek**: sığdırma artık zoom 1'in altına inmiyor; en küçük yazı (slug, kenar etiketleri) 11 px. Grafik sığmıyorsa sol kenardan (akışın başladığı yer) açılıyor; sürükleyerek veya tekerlekle kaydırılıyor, Ctrl + tekerlek ve düğmelerle yakınlaştırılıyor; altta bunu söyleyen bir ipucu çıkıyor. "Ekrana sığdır" düğmesi "Görünümü sıfırla" oldu (aynı yerleşimi geri getiriyor).
- **Tam ekran** düğmesi (⛶): diyagramı tüm pencereye açar, Escape veya ✕ ile döner; açıkken arkadaki sayfa kaymaz.
- Ölçüm (`pnpm screenshots:diagram`, dev veritabanındaki gerçek analizler, production build; `docs/screenshots/stage-5/diagram-check.json`):

  | Repo | Genişlik | Görünüm | Diyagram kutusu | En küçük yazı | Yatay kaydırma |
  |---|---|---|---|---|---|
  | hono | 1280 | sayfa | 1248×772 | 11 px | yok |
  | hono | 1280 | tam ekran | 1280×900 | 11 px | yok |
  | hono | 1440 | sayfa | 1408×772 | 11 px | yok |
  | hono | 1440 | tam ekran | 1440×900 | 11 px | yok |
  | axios | 1280 / 1440 | sayfa | 1248 / 1408 × 544 | 11 px | yok |
  | scrapy | 1280 / 1440 | sayfa | 1248 / 1408 × 772 | 12,1 / 11 px | yok |

  Önce (Aşama 4 yerleşimi): kutu sayfa sütunuyla sınırlıydı (en fazla 1024 px) ve sığdırma yazıyı ekrana sığana kadar küçültüyordu (en küçük zoom 0,2).
- Yeni hono görüntüleri: `docs/screenshots/stage-5/hono-architecture-1280-tr-light.png`, `…-1440-tr-light.png`, `…-1280-fullscreen-tr-light.png`, `…-1440-fullscreen-tr-light.png`.
- E2E: 1280 ve 1440 px'te kutu genişliği, en küçük yazı ≥ 11 px ve yatay kaydırma yokluğu; tam ekranın açılıp Escape ile kapanması.

### 9.6 Metinler ve Türkçe terimler

- "11 2 importtan az" → "21 bağımlılık gizli (10 tanesi test modüllerine ait, 11 tanesi 2 import eşiğinin altında)"; EN "21 dependencies hidden (10 involve test modules, 11 have fewer than 2 imports)" (tekil/çoğul ICU ile).
- **Terim listesi** (`src/modules/architecture/tr-terms.ts`):
  - Prompt: `analyze.v2` = `analyze.v1` + terim kuralı (promise, interceptor, middleware, istek gönderimi ↔ yönlendirme, dokümantasyon). Yeni analizler `analysis_version`'da `analyze.v2` olarak görünür; mevcut analizler yeniden üretilmedi (LLM çağrısı yok).
  - Kesin düzeltme: modelin döndürdüğü her TR metne doğrulamada uygulanıyor (`fixTurkish`; ters tırnak içindeki koda dokunmuyor). "vaat (promise) tabanlı" → "promise tabanlı", "araya giren(ler…)" → "interceptor('lar…)" (ek ünlüleri kalın ünlüye çevriliyor: "araya girene" → "interceptor'a"), "dökümantasyon" → "dokümantasyon".
  - "İstek yönlendirme" kör kural değil: hono'da ve fixture'da "yönlendirme" doğru (routing). Yalnızca axios'taki (`dispatchRequest`) kullanım gözden geçirilmiş tek seferlik düzeltmeyle "İstek gönderimi" oldu; yeni analizlerde bunu prompt'taki terim kuralı yönlendiriyor.
- Kayıtlı analizler `pnpm analysis:tr-terms` ile düzeltildi (varsayılan kuru çalıştırma; `--apply` yazar). Dev veritabanında axios'ta 6 TR metin değişti, ikinci kuru çalıştırma 0. Değişenler: özet ve amaç ("promise tabanlı", "interceptor'larla işlenmesini"), öne çıkan ("İstek gönderimi ve çekirdek işleyiş"), okuma sırası ve `lib-core` açıklaması ("interceptor'ları"), `docs` açıklaması ("dokümantasyon").

### 9.7 Kontroller (düzeltmelerden sonra)

| Komut | Sonuç |
|---|---|
| `pnpm lint` | temiz (dependency-cruiser: 160 modül, döngü yok) |
| `pnpm typecheck` | temiz |
| `pnpm test` | 27 dosya, 297 test geçti |
| `pnpm test:integration` | 10 dosya, 122 test geçti |
| `pnpm build` / `pnpm build:trace` | başarılı / 7/7 temiz |
| `pnpm test:e2e` | 235 geçti, 21 atlandı (projeye özel testler ve onaylı ekran görüntüsü kayıtları) |
| `pnpm audit --prod` | açık yok |

Ayarlar: `QUERY_EXPANSION=off`, `EVIDENCE_GATE_ENABLED=false`, canlıda `LIVE_ASK_ENABLED=false`; CI `fake`. Deploy yapılmadı, Aşama 6'ya geçilmedi.
