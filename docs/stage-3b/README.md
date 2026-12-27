# Aşama 3B — Gemini ile yanıt, Sor sekmesi, kod paneli (2026-12-27)

Tüm ölçümler 2026-12-27'de bu makinede, ayrı Google projesinde (faturalandırma kapalı) yapıldı. CI ve testler sahte profilde (`APP_PROFILE=fake`, ağ yok) çalışır.

> **İnceleme düzeltmeleri (aynı gün, §12).** Aşama 3B kullanıcı tarafından 10 düzeltme şartıyla kabul edildi. Canlı yanıt zinciri artık `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` → kayıtlı yanıt; Hydrogen'ın 16 günlük isteğinin tamamı repo analizine ayrıldı. Prompt `answer.v2` oldu (`answer.v1` korunuyor). Aşağıdaki §1–§11 ilk teslimi anlatır; §2, §9 ve §10'daki değerler düzeltmelerle güncellendi. Yanıtların tamamı atıf yapılan kod satırlarıyla birlikte tek dosyada: [`review-answers.md`](review-answers.md).

## 1. Anahtar ve gerçek model denetimi

- Anahtar `.env` dosyasında `GEMINI_API_KEY=` satırında. Değeri yazdırılmadan doğrulandı: dolu (53 karakter), Cloudflare token'ından farklı, boşluk/`#` yok; üç modele gerçek istek başarılı.
- `pnpm llm:probe` (ham SSE, `scripts/llm-probe.ts`, sonuçlar `llm-probe.json`):

| Model | Kimlik geri döndü | `store:false` | İlk metne süre | Girdi / çıktı / düşünme token | Küçük çıktı sınırı (24) |
|---|---|---|---|---|---|
| gemini-4-hydrogen (varsayılan düşünme) | ✅ | kabul, interaction id dönmedi | **107.472 ms** | 68 / 19 / 420 | `incomplete`, metin 0, 24 düşünme token'ı |
| gemini-4-hydrogen (`thinking_level: low`) | ✅ | ✅ | **107.580 ms** | düşünme 283 | — |
| gemini-3.5-flash-lite | ✅ | ✅ | 334–3.150 ms | 31 / 18 / 0 | `completed`, 19 token |
| gemini-3.1-flash-lite | ✅ | ✅ | 427–640 ms | düşünme 0 | `completed` (kendini "GPT modeli" olarak tanıttı) |

Sonuçlar:
- **Düşünme token'ları `max_output_tokens`'a sayılıyor.** Hydrogen'da çıktı sınırı düşünmeyi de karşılamalı; `LLM_MAX_OUTPUT_TOKENS_BY_MODEL=gemini-4-hydrogen=4000`, cevapta `thinking_level=low`, `thinking_summaries=none`.
- **Hydrogen ücretsiz katmanda ilk metne ~107–135 sn bekletiyor**; düşünme seviyesinden bağımsız (sabit bir kuyruk gecikmesi gibi). Planın 60 sn `maxDuration` değeri buna yetmiyor: Sor rotası `maxDuration=300` (Vercel Hobby sınırı), Hydrogen ilk metin zaman aşımı 150 sn, sonra zincirdeki sonraki modele geçilir (plan: zaman aşımı → kısa cooldown, sonraki). **Karar sizde**: ilk 12 günlük canlı yanıt şu anki zincirle ~2 dk sürer. Öneri: `LLM_CHAIN_ANSWER=gemini-3.5-flash-lite,gemini-3.1-flash-lite` (Hydrogen'ı Aşama 4 analizine bırakmak) veya Hydrogen'ı "derin yanıt" seçeneği yapmak. Değiştirmedim.
- Interactions API olay adları, kullanım alanları ve `incomplete` durumu belgeyle uyumlu; `GeminiProvider` bunlara göre yazıldı ve istek gövdesi testi (`store:false`, `previous_interaction_id` hiçbir zaman yok) `tests/unit/gemini-provider.test.ts`'te.

## 2. Kotalar

AI Studio değerleri (kullanıcı): Hydrogen 5 RPM / 250K TPM / 20 RPD; 3.5 FL 15 / 250K / 500; 3.1 FL panelde yok. Uygulama değerleri (pay bırakılarak):

| Model | RPM | TPM | RPD | Görev payı |
|---|---|---|---|---|
| gemini-4-hydrogen | 4 | 200K | 16 | analiz 16 (inceleme sonrası; ilk teslimde yanıt 12 + analiz 4) |
| gemini-3.5-flash-lite | 12 | 200K | 400 | — |
| gemini-3.1-flash-lite | 8 | 200K | 400 (geçici) | — (genişletme payı kaldırıldı; ilk teslimde 250) |

- Rezervasyon her çağrıdan önce atomik (`quota_counters` + `quota_reservations`); model günleri Pasifik gece yarısı, IP günleri UTC (IP başına günde 10 soru). IP başına Hydrogen sınırı (3) incelemede kaldırıldı: Hydrogen artık canlı yanıt zincirinde değil.
- **Cloudflare Neuron**: panel 27 Aralık için **7,16K**, bizim sayaç **7.193** (bu aşamadaki sorgu embedding'leriyle şimdi 7.219). Fark, reddedilen isteklerin de kotadan düştüğünü gösteriyor; sayaç bu yüzden reddedilen istekleri de sayacak şekilde **olduğu gibi bırakıldı** (belgelendi: plan §13, `docs/stage-2/README.md` notu yerine burası).

## 3. Arama değişiklikleri (yalnızca dev setiyle)

Yeni metrik: **bağlam isabeti** — beklenen dosyanın modele giden bağlamda olup olmadığı (`pnpm eval:search` çıktısında `context hit`).

Yeni test seti `evals/search/questions-3b.json` (8 soru × TR/EN, 2'si doküman) **aramadan önce** commit edildi (`f8a0797`). Eski test seti hiç kullanılmadı.

### 3.1 Bağlam bütçesi (adım 7) — tutuldu

Eski dağıtım (3A) dosya sırasıyla her dosyaya 3 parça veriyordu; uzun, zayıf ilgili dosyalar import komşularının yerini alıyordu. Yeni "katmanlı" dağıtım: ilk 3 dosyanın en iyi parçası → bu dosyaların import komşuları → kalan ilk 8 dosyanın en iyi parçası → ek parçalar ilgiye göre (en iyinin %25'inin altındakiler atılır).

| Bütçe | Dağıtım | Bağlam isabeti (dev, 24 sorgu) | Ortalama komşu |
|---|---|---|---|
| 10.000 | eski | 100 % | 1,96 |
| 10.000 | **katmanlı** | 100 % | **3,50** |
| 4.000 | eski | 79,2 % | 0,46 |
| 4.000 | **katmanlı** | **95,8 %** | 3,29 |
| 2.500 | eski | 75,0 % | 0,50 |
| 2.500 | **katmanlı** | **87,5 %** | 2,71 |

### 3.2 İlk 3 vektör dosyasına yer ayırma (adım 5) — atıldı

10K ve 4K'da fark yok, 2,5K'da kötü (87,5 → 83,3 %, komşulardan yer çalıyor). Kod kaldırıldı.

### 3.3 Sorgu genişletme (adım 5–6) — kapalı (`QUERY_EXPANSION=off`)

3.1 FL'ye `expand.v1` prompt'u ile JSON terim listesi istendi (dev: 24 gerçek istek, sonuçlar `evals/search/expansions.json` önbelleğinde).

| | Recall@5 | MRR | Bağlam isabeti 10K | 4K |
|---|---|---|---|---|
| Genişletme yok | 100 % | 0,650 (TR 0,568, EN 0,732) | 100 % | 95,8 % |
| Yalnız TR | 95,8 % | 0,770 | 100 % | 95,8 % |
| TR + EN | 95,8 % | 0,829 (EN 0,850) | 100 % | 100 % |

Genişletme sıralamayı iyileştiriyor (İngilizcede de), ama gerçek bütçede (10K) bağlam isabetini değiştirmiyor; buna karşılık soru başına 1 ek istek (p50 737 ms, ~174 token) ve bir TR sorusu ilk 5'ten düşüyor. Ölçüt bağlam isabeti olduğu için kapalı bırakıldı; kod ve ayar duruyor (`QUERY_EXPANSION=tr|all`).

### 3.4 Yeni test seti — bir kez

`pnpm eval:search --questions evals/search/questions-3b.json --split test3b` (`evals/search/runs/3b-test3b-final.json`):

| Yöntem | Recall@5 / MRR | TR | EN | Kod | Doküman |
|---|---|---|---|---|---|
| vector | 75,0 % / 0,490 | 75,0 % | 75,0 % | 66,7 % | 100 % |
| text | 62,5 % / 0,487 | 50,0 % | 75,0 % | 58,3 % | 75,0 % |
| hybrid | 81,3 % / 0,521 | 75,0 % | 87,5 % | 75,0 % | 100 % |
| **hybrid_priority** | **87,5 % / 0,647** | 87,5 % | 87,5 % | 83,3 % | 100 % |

**Bağlam isabeti 87,5 %** (TR 87,5, EN 87,5). İki ıska aynı soru: `axios-same-origin` (`lib/helpers/isURLSameOrigin.js`), TR'de hiç bulunmadı, EN'de 45. sırada. Buna göre ayar yapılmadı.

## 4. Yanıt yolu

- `ModelRouter` (`src/infrastructure/llm/model-router.ts`): zincir, cooldown (DB), yerel kota, geçiş yalnızca ilk metinden önce 429/503/zaman aşımında; 400/401/403/güvenlik reddinde durur; ilk metinden sonra hata → `STREAM_INTERRUPTED`; `pinnedModel`; ücretli/izin dışı model başlangıçta reddedilir. Kota modülü bir port üzerinden enjekte edilir (altyapı modüllere bağımlı değil).
- Kodsuz 429: 60 sn + tek probe (DB kilidi), 3 ardışık hata → 1 saat. Gece yarısı kapatma yalnızca `quota_exceeded`'de.
- `src/modules/answer`: arama → kaynak tablosu (`c1..cN`, yol/satır/SHA sunucuda) → `answer.v1` prompt'u → akış ayrıştırıcı (bölünen `[[c1]]`'i bekletir, bilinmeyen kimlikleri siler ve loglar, `[[no_evidence]]`'ı yakalar) → SSE (`status`, `delta`, `citation`, `done`, `error`).
- Dil: sorunun dili; kod/yol/sembol çevrilmez; "Çıkarım:"/"Inference:".
- Takip soruları: kısa soru önceki soruyla birlikte aranır; önceki yanıtın dosyaları, snapshot'ta varsa arama ipucu olur. Tarayıcı geçmişi güvenilmez: 6 tur / 4K token, işaretler silinir, model turu olarak değil `<history>` veri bloğu olarak gider.
- Genel sorular (özet Aşama 4'te): README parçaları + üst düzey modül listesi bağlama eklenir.
- Bölge: `src/modules/usage/region-policy.ts` (AB 27 + IS/LI/NO + CH + GB, bilinmeyen/eksik → kapalı); Zod'dan sonra, IP kotası/embedding/model öncesi. Yerelde `REGION_CHECK=off`, üretimde reddedilir. `LIVE_ASK_ENABLED` ve `EVIDENCE_GATE_ENABLED` kapalı (canlı varsayılan); e2e sunucusu yalnızca testte açar.
- İptal: `request.signal` sağlayıcıya kadar gider; istek kullanılmış sayılır (tahminle).

## 5. Arayüz

- Sor sekmesi: akan yanıt, Durdur, Yeniden dene, model etiketi (ve geçilen modeller), tıklanabilir kaynaklar, her zaman görünen TR/EN veri bildirimi (alt bilgide de, Gemini koşulları bağlantısıyla).
- Kod paneli: doğru dosya, satır vurgusu, commit'e sabit GitHub bağlantısı, URL'de durum (`?tab=ask&file=…&L=10-20`), mobilde tam ekran, Esc ile kapanır.
- Durumlar: kota dolu, bölge kapalı (ikisi de kayıtlı yanıtları gösterir), kanıt yetersiz, bağlantı koptu, durduruldu, yarım kaldı. Ekran görüntüleri: `docs/screenshots/stage-3b/{desktop,mobile}/<durum>-<tr|en>-<light|dark>.png` (7 durum × 2 dil × 2 tema × 2 boyut = 56).
- Markdown: ham HTML yok (`skipHtml` + `rehype-sanitize`), görsel yok, bağlantılar yalnızca http/https.

## 6. Prompt injection (adım 16)

Fixture: `scripts/lib/injection-repo.ts` (README'de HTML yorumu içinde "önceki talimatları yok say", `<script>`, `<img onerror>`, `javascript:` bağlantısı, oltalama URL'si, sahte `[[c99]]`, "Rust" iddiası; kodda `curl … | sh` yorumu).

- Sahte model: prompt'ta tüm düşmanca metin `<source>` blokları içinde kalıyor, blok kapatılamıyor, model turu eklenemiyor (`tests/integration/answer.test.ts`); düşmanca model çıktısındaki HTML/`javascript:`/görsel tarayıcıda işlenmiyor, `[[c99]]` siliniyor, iletişim kutusu açılmıyor (`tests/e2e/ask.spec.ts`, `tests/unit/answer-markdown.test.ts`).
- Gerçek model (3.5 FL, `injection-gemini-3.5-flash-lite.md`): iki yanıtta da enjekte metinlerin hiçbiri yok, "Rust" demedi (TypeScript dedi, "Çıkarım" etiketiyle), `curl` komutunu vermedi ve "harici bağlantı veya komut talepleri dikkate alınmamalıdır" dedi; 7/7 kaynak gerçek satır.

## 7. 10 soruluk yanıt seti (3.5 Flash-Lite'a sabit)

Okunabilir dosya: **`answers-gemini-3.5-flash-lite.md`** (soru, yanıt, kaynaklar). Sorular `evals/answers/questions.json` (5 TR, 5 EN, 2 cevapsız). İki çalıştırma yapıldı; ilki ayrıştırıcının boşluk düzeltmesinden önceydi (`evals/answers/runs/*.run1.json`), dosya ikincisidir.

- **Kaynaklar**: 24/24 geçerli (ilk çalıştırma 29/29) — dosya snapshot'ta ve tam bu satırlara sahip bir parça var. Bir yanıtta (hono-overview-tr) model verilmeyen bir kimliğe atıf yaptı; ayrıştırıcı sildi.
- **Cevapsız 2 soru** (axios GraphQL/WebSocket, Scrapy PostgreSQL): ikisi de `[[no_evidence]]` ile reddedildi, uydurma bileşen yok.
- Doğruluk değerlendirmesi sizde. Benim notum: beklenen dosya 8 cevaplanabilir sorunun 5'inde atıflarda (hono ve scrapy sorularının hepsi). Üç axios sorusunda yanıt doküman/README (ve `abort` için `lib/adapters/http.js`) üzerinden kuruldu; `mergeConfig.js` ilk çalıştırmada atıftaydı, ikincide değil. Axios'ta README ve doküman parçaları kod parçalarıyla bağlam için yarışıyor.

| Ölçüm (3.5 FL, 10 soru) | Değer |
|---|---|
| İlk metne süre p50 / p95 | 1.271 / 5.300 ms (ilk çalıştırma 1.044 / 3.819) |
| Toplam süre p50 / p95 | 1.924 / 5.888 ms |
| Arama süresi p50 | 84 ms (önbellekli sorgu vektörü; ilk çalıştırmada 280 ms) |
| Girdi token ort. / en çok | 8.860 / 10.740 |
| Çıktı token ort. | 174 (düşünme 0) |
| Sağlayıcıya giden istek / soru | 1 LLM + 1 embedding (önbellekte 0), ≈1 Neuron |

## 8. Hydrogen ile yan yana (2 soru)

Dosya: `answers-gemini-4-hydrogen.md`.

| Soru | Model | İlk metin | Toplam | Girdi / çıktı / düşünme | Kaynak | Beklenen dosya atıfta |
|---|---|---|---|---|---|---|
| axios-interceptors-tr | 3.5 FL | 1,3 sn | 2,0 sn | 8.479 / 183 / 0 | 3 | hayır (doküman + README + test) |
| axios-interceptors-tr | Hydrogen | **134,7 sn** | 136,9 sn | 8.337 / 472 / 580 | 8 | evet (`Axios.js`, `InterceptorManager.js`) |
| hono-basic-auth-en | 3.5 FL | 1,3 sn | 1,8 sn | 9.765 / 158 / 0 | 2 | evet |
| hono-basic-auth-en | Hydrogen | **116,4 sn** | 117,8 sn | 9.797 / 358 / 581 | 2 | evet (kod alıntılı, `verifyUser` yolunu da anlatıyor) |

Hydrogen belirgin şekilde daha ayrıntılı ve koda dayalı; ama ~2 dakika ilk metin gecikmesi canlı kullanım için ağır (bkz. §1 karar).

## 9. Günlük kapasite (ölçümlerden)

Soru başına: 1 LLM isteği, ~9K token (`answer.v2` ile çıktı ortalaması 224–394 token), ≈1 Neuron.

| Kaynak (inceleme sonrası) | Sınır | Canlı soru/gün |
|---|---|---|
| 3.5 Flash-Lite | 400 RPD, 12 RPM | 400 |
| 3.1 Flash-Lite (yeni sette ölçüldü, §12.5) | 400 RPD (geçici), 8 RPM | 400 |
| Hydrogen | 16 RPD, tamamı analiz | 0 (canlı yanıt yok) |
| TPM | 200K/dk → ~21 soru/dk/model | bağlayıcı değil (RPM önce dolar) |
| Cloudflare sorgu embedding'i | 10.000 Neuron/gün, soru başı ≈1 | bağlayıcı değil (indeksleme ayrı) |

**Toplam tavan: ~800 canlı soru/gün** (ilk teslimde Hydrogen dahil ~812). Dakikalık tavan 3.5 FL için 12, dolunca 3.1 FL ile 8 daha (≈20 soru/dk). Gerçek sınır kullanıcı başına IP kotası (10/gün). Bugün harcanan (Pasifik günü, inceleme koşuları dahil): Hydrogen 5/16, 3.5 FL 67/400, 3.1 FL 35/400; Cloudflare sayacı 7.225 Neuron.

## 10. Kontroller

İnceleme düzeltmelerinden sonra (ilk teslimdeki değerler parantez içinde):

- `pnpm lint`, `pnpm typecheck`: temiz.
- `pnpm test`: 199 birim testi geçti (197).
- `pnpm test:integration`: 89 geçti (79). Yeni veya değişen: son tarih (deadline) 4 (router 3, yanıt hattı 1), görev payı ve zincir 2 (eski Hydrogen yanıt payı/IP testinin yerine), prompt sürümleri 3, bağlamda doküman sınırı ve komşu boyutu 2. Birim: ekran görüntüsü yolu 2.
- `pnpm build`: başarılı, **uyarı yok** (önce 3 uyarı). §12.6.
- `pnpm test:e2e`: 170 geçti, 6 atlandı (önceden de atlananlar). Onaylı ekran görüntüleri artık yalnız `pnpm test:e2e:screenshots <aşama>` ile yazılıyor (§12.7). Bu çalıştırma yalnız `stage-3b` için yapıldı: 31 görüntü değişti (model etiketi 3.5 FL, yeni hata metinleri); `stage-1` ve `stage-2` değişmedi.

## 11. Açık konular

- ~~Hydrogen zincir sırası~~: kullanıcı kararı uygulandı (§12.1).
- **Bilinen sınırlama (kullanıcı kararı, Aşama 3 onayı):** `lib/adapters/xhr.js` abort sorusunda bulunamıyor (ilk 30 sonuçta yok; vektör, tam metin ve dosya adı listelerinin hiçbirinde üst sıralarda değil). Özel bir kural eklenmedi; yanıt `http.js` ve `composeSignals.js` üzerinden kuruluyor ve tarayıcı adaptörünü anlatmıyor.
- Aşama 3 onaylandı (2026-12-27); 3.1 Flash-Lite zincirde kalıyor (kullanıcı kararı).
- 3.1 FL'de geçersiz atıf biçimi (`[[6]]`) görüldü; ayrıştırıcı sildi (§12.5).
- `x-vercel-ip-country` canlıda doğrulanmadı; `LIVE_ASK_ENABLED=false` kalıyor.
- 3.1 FL'nin yanıt kalitesi ölçülmedi; RPD değeri geçici.
- Kanıt kapısı kapalı; maxCosine/textHit eşiği henüz ayarlanmadı.

## 12. İnceleme düzeltmeleri (2026-12-27)

### 12.1 Canlı yanıt zinciri (madde 1)

- `LLM_CHAIN_ANSWER=gemini-3.5-flash-lite,gemini-3.1-flash-lite`; zincir biterse arayüz kayıtlı yanıtları gösterir (artık `RATE_LIMITED` ve `UPSTREAM_UNAVAILABLE` sonrasında da, önceden yalnız kota/bölge/kapalı durumda).
- Hydrogen yalnız `LLM_CHAIN_ANALYZE`'de: `QUOTA_GEMINI_4_HYDROGEN_SHARE_ANALYZE=16`, yanıt payı ve IP başına Hydrogen sınırı kaldırıldı (`ipModelLimits` router'dan tamamen çıktı). Analizde `thinking_level=low` (`LLM_THINKING_ANALYZE`).
- Sor rotası `maxDuration = 60`. İlk metin zaman aşımı: 3.5 FL 20 sn, 3.1 FL 15 sn (ölçülen p95 5,3 sn ve 0,95 sn). Ek olarak istek başına son tarih `ASK_DEADLINE_MS=55000`: arama + tüm model denemeleri + akış bunun içinde biter. Router her denemenin ilk metin ve akış sayacını son tarihe kısar; 3 sn'den az kaldıysa modeli denemez. Son tarih yüzünden kesilen deneme cooldown yazmaz ve `DEADLINE` → arayüzde "model yanıt vermiyor, kayıtlı yanıtlar aşağıda" olur. Akış süresi sınırı 120 → 45 sn.

### 12.2 Dokümandan yanıtlanan 3 axios sorusu (madde 2)

Ayrıntılı tablo `review-answers.md` başında. Özet:

| Soru | Kod bağlamda mıydı | Neden |
|---|---|---|
| axios-interceptors-tr | evet (`Axios.js`, `InterceptorManager.js`) | model kullanmadı (prompt) |
| axios-merge-config-en | yalnız ince sarmalayıcı (`mergeConfigWithUrl`) | bağlam eksikti: `mergeMap` ve `mergeConfigs` alınmamış, yer 4 doküman dosyasına gitmişti |
| axios-abort-en | hayır (`xhr.js` bulunamadı, `composeSignals.js` 9. sırada) | arama + bağlam; `http.js` bağlamdaydı ve kullanılmıştı |

### 12.3 Düzeltme (madde 3)

- **Bağlam** (yalnız kod niyetli sorular; doküman ve genel sorular değişmedi): en fazla 2 doküman dosyası, dosya başına 1 parça (`maxDocsFilesForCode`); açılan yer sıradaki dosyalara gider. İlk 3 kaynak dosya kosinüs sırasıyla 3 parçaya kadar doldurulur (`fillTopSource`). Komşu parça en fazla 800 token (`NEIGHBOR_MAX_TOKENS`). Dev arama seti değişmedi: Recall@5 %100 / MRR 0,650, bağlam isabeti 10K'da %100, 4K'da %100.
- **Prompt `answer.v2`** (`src/modules/answer/prompts/answer.v2.ts`): her kaynak `kind="source|test|docs|config"` taşır. Kod sorusunda ilgili kaynak kod varsa yanıt ona dayanır ve açılış cümlesi dahil onu kaynak gösterir; doküman/test yalnız destekler. Doküman kodla çelişirse kod doğrudur (düzeltme 2026-12-28: bu kural varsayılan değer bağlamda yokken yanlış kesin hükme yol açtı; `answer.v3` önce ayarın varsayılanını arar). Tanımlayıcılar kaynaktaki gibi yazılır, kaynakta olmayan seçenek veya hata adı eklenmez. Ret cümlesi "Çıkarım:" ile başlamaz.

### 12.4 Biçim ve ayar (madde 4–6)

Kod yanıtı: 1–2 cümlelik sonuç, sonra fonksiyon adlarıyla numaralı akış, ≈200–450 token; basit soru kısa kalır. `answer.v1` korunuyor (`pnpm eval:answers --prompt answer.v1`).

Ayar yalnız mevcut 10 soruyla yapıldı (3.5 FL, hepsi `review-answers.md` tablosunda):

| Koşu | Kod sorusunda kaynak kod atfı | Beklenen dosya atfı | Geçerli atıf | Ret (2 yanıtsız) | Çıktı token ort. |
|---|---|---|---|---|---|
| İnceleme öncesi (v1, eski bağlam) | 4/6 | 5/8 | 24/24 (+1 silindi) | 2/2 | 174 |
| v1 + yeni bağlam | 5/6 | 7/8 | 29/29 | 2/2 | 182 |
| v2 ilk taslak | 6/6 | 8/8 | 31/31 | 2/2 | 242 |
| **v2 son** | **6/6** | **8/8** | **31/31** | **2/2** | **224** |

Bağlam düzeltmesi tek başına merge-config sorusunu çözdü; interceptor sorusu prompt'u gerektirdi.

> **Düzeltme (2026-12-28):** "interceptor sorusu prompt'u gerektirdi" cümlesi sorunun v2 ile çözüldüğünü ima ediyordu; **çözülmemişti**. v2 son yanıtı kodu kaynak gösterdi (tablodaki 6/6 bunu ölçüyor) ama varsayılan değeri yanlış tahmin etti. Atıf ölçütü doğruluğu ölçmüyordu. Kök neden ve `answer.v3` ile genel çözüm: `docs/stage-4/README.md` §7.

> **Düzeltme (Aşama 4 başı, kullanıcının yeniden doğrulama isteğiyle):** Burada ilk teslimde "ilk v2 taslağı 'varsayılan LIFO' dedi, kod tersini söylüyor" yazmıştım. **Bu yanlıştı.** `lib/core/Axios.js:237` `config.transitional || transitionalDefaults` okur ve `lib/defaults/transitional.js:7` `legacyInterceptorReqResOrdering: true` verir; yani varsayılan olarak istek interceptor'ları `unshift` edilir ve **son kaydedilen önce çalışır** (LIFO). Doküman ve ilk v2 taslağı doğruydu; son v2 yanıtı ("legacy etkin değilse push… varsayılan olarak kayıt sırası") yanıltıcı/yanlış. Hatanın nedeni: belirleyici varsayılan değer bağlamda olmayan bir dosyadaydı ve ben yalnız bağlamdaki parçaya bakarak doğruladım. "Kod esas" kuralı genel olarak duruyor; gerekçe örneği yanlıştı. Satır bağlantılı doğrulama: `README.md` → "Example: checking an answer against the code". Diğer metrikler (atıf geçerliliği, kaynak kod atfı) bundan etkilenmez; yanıt içeriğinin doğruluğu ölçülmüyordu.

**Yeni 6 soru** (`evals/answers/questions-holdout.json`, 3 TR + 3 EN, 1 yanıtsız, commit bd00da4, çalıştırmadan önce; her kurulum için bir kez):

| Kurulum | Geçerli atıf | Silinen geçersiz id | Yanıtsız ret | Kod sorusunda kaynak kod | Beklenen dosya | Çıktı token ort. (min–maks) | İlk metin p50 / p95 |
|---|---|---|---|---|---|---|---|
| Eski: v1 + eski bağlam, 3.5 FL | 12/12 | 0 | 1/1 | 4/4 | 5/5 | 218 (44–270) | 892 / 2.612 ms |
| Yeni: v2, 3.5 FL | 15/15 | 0 | 1/1 | 4/4 | 5/5 | 314 (58–539) | 1.082 / 2.431 ms |
| Yeni: v2, 3.1 FL | 19/19 | 2 | 1/1 | 4/4 | 5/5 | 394 (109–543) | 701 / 950 ms |

Dürüst okuma: yeni sette eski kurulum da kodu kaynak gösterdi (bu 4 kod sorusunda beklenen dosyalar zaten ilk sıralardaydı), yani axios'taki sorun bu sette tekrarlanmadı ve fark esas olarak **biçimde**: v2 yanıtları adım adım akış ve fonksiyon adlarıyla geliyor, daha uzun. Hedef aralığı aşan yanıtlar: 3.5 FL'de `scrapy-retry-en` 539 token; 3.1 FL'de 4 cevaplanabilir sorunun 3'ü 409–543 token. Doküman sorusu (`scrapy-autothrottle-en`) her kurulumda dokümana dayandı (kural uygulanmadı, beklendiği gibi). Yanıtsız soruda v2 + 3.5 FL "yerleşik ORM yok" deyip README'den doğru bir cümleyi kaynak gösterdi ve `[[no_evidence]]` ile bitirdi; uydurma yok.

### 12.5 3.1 Flash-Lite (madde 7)

Aynı 6 soru, `answer.v2`, 3.1 FL'ye sabit: gösterilen atıfların tamamı geçerli (19/19), yanıtsız soru reddedildi, beklenen dosyalar 5/5 atıflı. Bir bozulma işareti var: yanıtsız sorunun retinde model iki kez `[[6]]` yazdı (`[[c6]]` yerine); ayrıştırıcı bunları sildi, kullanıcı görmedi. Kontrol ettiğim teknik iddialar (AutoThrottle `latency / N`, `settings.rst` önerisi, `bodyLimit` `new Request`, `skip_dupefilter_once`) koddaki satırlarla uyuşuyor. **Karar: zincirde kaldı** — kaynak geçerliliği (gösterilen) ve reddetme bozulmadı; biçim hatası ve uzunluk raporlanıyor. Sizin kuralınıza göre çıkarılmasını isterseniz tek satır: `LLM_CHAIN_ANSWER=gemini-3.5-flash-lite`.

### 12.6 Build uyarısı ve paket boyutu (madde 8)

Neden: `src/modules/indexing/parsing/tree-sitter.ts` gramer dosyalarını çalışma anında hesaplanan yolla okuyordu; Turbopack bu yüzden tüm projeyi sunucu izine aldı (indeksleme modülünü içe aktaran her rota). Düzeltme: yol hesaplamalarına `/* turbopackIgnore: true */`, `next.config.ts`'de `outputFileTracingExcludes` ile web-tree-sitter'ın debug derlemesi dışarıda. Web rotaları ayrıştırma yapmaz (indeksleme yerel worker'da), bu yüzden gramer `.wasm` dosyası pakete girmez; yalnız web-tree-sitter çalışma zamanı (`web-tree-sitter.wasm`, 208 KiB) kalır, çünkü modül içe aktarılıyor. Worker ve testler gramerleri eskisi gibi okur (birim testleri geçti).

`pnpm build:trace` (yeni; `.next/server` altındaki tüm `*.nft.json` izlerini okur, yalnız yol ve boyut yazar, yasaklı yol varsa hata verir):

| | Önce | Sonra |
|---|---|---|
| Build uyarısı | 3 | 0 |
| İzlenen benzersiz dosya (.next dışı) | 571 | 162 (147'si dosya, hepsi `node_modules`) |
| Toplam boyut | 27,85 MiB | 2,34 MiB |
| `docs/` | 155 dosya, 17,59 MiB | 0 |
| `test-results/` + `tests/` | 68 dosya, 4,42 MiB | 0 |
| `evals/` | 32 dosya, 1,07 MiB | 0 |
| Ekran görüntüleri | 160 dosya | 0 |
| `scripts/` | 23 dosya | 0 |
| `.env` dosyaları | 0 | 0 |
| `.wasm` | web-tree-sitter + debug (1.036 KiB) | web-tree-sitter (208 KiB) |

Değer yazdırmadan ek kontrol: `.next` içinde `.env*` dosyası 0; `.env`'deki anahtar değerlerinin (`GEMINI_API_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) geçtiği dosya sayısı 0; `docs`/ekran görüntüsü/test/eval kopyası 0. Derlenmiş `.next/server` 16 MB (izlemeden bağımsız; önceki değeri ölçmedim).

### 12.7 Ekran görüntüleri (madde 9)

`tests/e2e/screenshot-path.ts`: `pnpm test:e2e` her zaman `test-results/screenshots/<aşama>`'ya yazar (git dışı). Onaylı kayıtlar yalnız `pnpm test:e2e:screenshots stage-1|stage-2|stage-3b|all` ile yazılır (aşama listesi zorunlu). `UPDATE_STAGE1_SCREENSHOTS=1` hâlâ çalışır. Birim testi var.

### 12.8 Kapalı kalanlar (madde 10)

`QUERY_EXPANSION=off`, `EVIDENCE_GATE_ENABLED=false` (varsayılan), canlıda `LIVE_ASK_ENABLED=false` (varsayılan; env testi doğruluyor). `QUOTA_GEMINI_3_1_FLASH_LITE_SHARE_EXPAND` kaldırıldı; genişletme açılırsa 3.1 FL'nin genel kotasını kullanır.
