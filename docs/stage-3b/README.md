# Aşama 3B — Gemini ile yanıt, Sor sekmesi, kod paneli (2026-12-27)

Tüm ölçümler 2026-12-27'de bu makinede, ayrı Google projesinde (faturalandırma kapalı) yapıldı. CI ve testler sahte profilde (`APP_PROFILE=fake`, ağ yok) çalışır.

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
| gemini-4-hydrogen | 4 | 200K | 16 | yanıt 12, analiz 4 |
| gemini-3.5-flash-lite | 12 | 200K | 400 | — |
| gemini-3.1-flash-lite | 8 | 200K | 400 (geçici) | genişletme 250 |

- Rezervasyon her çağrıdan önce atomik (`quota_counters` + `quota_reservations`); model günleri Pasifik gece yarısı, IP günleri UTC (IP başına günde 10 soru, Hydrogen'a en fazla 3).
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

Soru başına: 1 LLM isteği, ~9,1K token (Hydrogen ~10K, düşünme dahil), ≈1 Neuron.

| Kaynak | Sınır | Soru/gün |
|---|---|---|
| Hydrogen yanıt payı | 12 RPD | 12 |
| 3.5 Flash-Lite | 400 RPD | 400 |
| 3.1 Flash-Lite (yanıt kalitesi ölçülmedi) | 400 RPD (genişletme kapalı, pay kullanılmıyor) | 400 |
| TPM | 200K/dk → ~21 soru/dk/model | bağlayıcı değil (RPM 12 önce dolar) |
| Cloudflare sorgu embedding'i | 10.000 Neuron/gün, soru başı ≈1 | bağlayıcı değil (indeksleme ayrı) |

**Toplam tavan: ~812 soru/gün** (Hydrogen + 3.5 FL ile 412; 3.1 FL yalnızca son yedek). Dakikalık tavan 3.5 FL için 12 soru/dk. Gerçek sınır kullanıcı başına IP kotası (10/gün) ve bugün harcanan değerler: Hydrogen 5/16, 3.5 FL 25/400, 3.1 FL 29/400 (27'si genişletme denemesi).

## 10. Kontroller

- `pnpm lint`, `pnpm typecheck`: temiz.
- `pnpm test`: 197 birim testi geçti (yeni: Gemini sağlayıcı, ayrıştırıcı, bölge, Markdown güvenliği, geçmiş).
- `pnpm test:integration`: 79 geçti (yeniler dahil: ModelRouter 17, yanıt hattı 12).
- `pnpm build`: başarılı. Uyarı: tree-sitter gramer okuma yolu (Aşama 2 kodu) Next'in dosya izlemesinde "tüm proje izleniyor" uyarısı veriyor; mevcut durum rotası üzerinden de gelen bir yol, 3B'de eklenmedi ama önceki commit'le karşılaştırarak doğrulamadım.
- `pnpm test:e2e`: 170 geçti, 6 atlandı (önceden de atlananlar). Aşama 2 ekran görüntüleri onaylı kayıtta tutuldu (e2e çalışması alt bilgideki yeni bildirim yüzünden onları yeniden yazıyor; geri alındı).

## 11. Açık konular

- Hydrogen zincir sırası (§1).
- `x-vercel-ip-country` canlıda doğrulanmadı; `LIVE_ASK_ENABLED=false` kalıyor.
- 3.1 FL'nin yanıt kalitesi ölçülmedi; RPD değeri geçici.
- Kanıt kapısı kapalı; maxCosine/textHit eşiği henüz ayarlanmadı.
