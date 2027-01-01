# RepoMind — Aşama 0 Planı (rev. 3)

> Durum: **Onaylandı (rev. 3)** · Tarih: 2026-12-27
> rev. 2, kullanıcının 2026-12-26 tarihli düzeltme mesajını uygular. O mesaj, PROMPT.md ve rev. 1'deki model, bütçe, kota ve barındırma kararlarının yerine geçer.
> rev. 3, 2026-12-27 onay mesajındaki kararları işler (aşağıda). Doğrulama durumu §13'te.
> **Aşama 6 (2027-01-01), barındırma değişti**: Vercel kullanılmıyor. Web, Northflank Sandbox'ta (Frankfurt) tek Docker imajıyla sürekli açık çalışır; Neon kalıyor, worker yerelde. Bölge kontrolü canlıda `strict` (ülke kaynağı yok, herkes kayıtlı yanıt alır), istemci IP'si yalnızca `X-Envoy-External-Address`'ten. Aşağıdaki Vercel ayrıntıları (§2, §8.1, §8.3, §10, §13, R16, R19) bu karar için geçersizdir: [ADR-0007](decisions/0007-northflank-docker-image.md), rehber `docs/deploy.md`.
> **Aşama 2 uygulandı (2026-12-27)**: uygulamada netleşen ayrıntılar ilgili bölümlere "Aşama 2:" notu olarak eklendi; ölçümler `docs/stage-2/README.md`'de.
> **Aşama 3A (2026-12-27)**: Aşama 3 ikiye bölündü: 3A arama (LLM yok), 3B Gemini ile yanıt ve arayüz. 3A uygulandı; notlar "Aşama 3A:" ile işaretli, ölçümler `docs/stage-3a/README.md`'de.
> **Aşama 3B (2026-12-27)**: Gemini yanıtı, ModelRouter, kota, bölge, Sor sekmesi ve kod paneli uygulandı; notlar "Aşama 3B:" ile işaretli, ölçümler `docs/stage-3b/README.md`'de.
> **Aşama 3B incelemesi (2026-12-27)**: kullanıcı 3B'yi 10 düzeltme şartıyla kabul etti: canlı yanıt zinciri 3.5 FL → 3.1 FL → kayıtlı yanıt (Hydrogen yalnız analizde, 16 isteğin tamamı analize), IP Hydrogen sınırı kaldırıldı, Sor rotası 60 sn, prompt `answer.v2`, kod sorularında bağlamda doküman sınırı, build izleme düzeltmesi, onaylı ekran görüntüleri yalnız özel komutla. Notlar "Aşama 3B incelemesi:" ile işaretli; ayrıntı `docs/stage-3b/README.md` §12.
> **Aşama 2 kabul adımları (2026-12-27)**: gerçek bge-m3 ile probe, üç demo repo + fixture gerçek embedding ile indekslendi, axios'ta yalnızca vektörle arama denendi, fake embedding'li üç demo snapshot silindi. Yeni notlar "Aşama 2 kabul:" ile işaretli.

**rev. 3 kararları (özet):**
- Profiller **üç** tanedir: `fake`, `free`, `paid` (önceki mesajdaki "dört profil" ifadesi hataydı).
- TPM varsayılanı model başına **200.000** (sınırsız değil). AI Studio'daki gerçek değerler **Aşama 3'ten önce** kullanıcıdan istenecek (hatırlatma §12).
- Tek Google projesi, faturalandırma kapalı; ayrı proje yok.
- Demo repolar: `honojs/hono` (TS), `scrapy/scrapy` (Python), `axios/axios` (JS). Aşama 2'de lisans, boyut, dosya sayısı, klasör yapısı doğrulanır; limitlere sığmayan veya 5–15 anlamlı modül üretmeyen için alternatif önerilir, **limitler kendiliğinden yükseltilmez**.
- Eval hakemi: §11.
- 429 kodsuz kuralı: §4.1. Kanıt eşiği kuralı: §9.2. Canlı soru, ülke başlığı canlıda doğrulanana kadar kapalı: §8.1.
- Interactions API çağrılarında `store=false`, `previous_interaction_id` yok (§3.2). Bildirim metni değişmez.
- ADR-0002 Superseded, yerine ADR-0006.

---

## 1. Özet

RepoMind tek kod tabanından iki süreç çalıştıran modüler bir monolittir:

- **web** (Next.js 16, App Router): arayüz, ince API route'ları, soru-cevap SSE akışı. Canlıda **Vercel Hobby** üzerinde.
- **worker** (Node, aynı `src/modules` kodu): indirme, ayrıştırma, embedding, özet, diyagram. **Yalnızca yerelde** çalışır.

Durum deposu PostgreSQL + pgvector: yerelde Docker Compose, canlıda **Neon Free**. İki ortamın veritabanları ayrıdır.

Ürün varsayılan olarak **ücretsiz profilde** (`APP_PROFILE=free`) çalışır: LLM Google Gemini'nin ücretsiz katmanı, embedding Cloudflare Workers AI. Ücretli profil (Claude + Voyage) yalnızca belgelenir. Ücretli bir modele hiçbir koşulda otomatik geçilmez.

### 1.1 Mimari şema

```text
                         ┌───────────────────────── CANLI (Vercel Hobby) ─────────────────────────┐
Tarayıcı ──HTTP/SSE──>   │ web (Next.js)                                                          │
                         │  ├─ bölge kontrolü (x-vercel-ip-country) ── ModelRouter'dan önce        │
                         │  ├─ ModelRouter ──> Gemini API (3.5 FL → 3.1 FL → kayıtlı yanıt)          │
                         │  ├─ sorgu embedding ──> Cloudflare Workers AI (bge-m3)                   │
                         │  └─ GitHub (yalnızca INDEXING_ENABLED=true iken: metadata + SHA sabitleme)│
                         └───────────────┬────────────────────────────────────────────────────────┘
                                         ▼
                              Neon Free (PostgreSQL + pgvector)   ◄── pnpm demo:publish (tek yön)
                                                                              ▲
                         ┌──────────────────────────── YEREL ─────────────────┴───────────────────┐
                         │ web (Next.js, INDEXING_ENABLED=true) ──> GitHub (metadata, SHA sabitleme) │
                         │ worker ──> GitHub (tarball, codeload)                                     │
                         │        ──> Cloudflare Workers AI (parça embedding)                         │
                         │        ──> ModelRouter ──> Gemini (repo analizi: Hydrogen → 3.5 FL)        │
                         │ Docker Compose: PostgreSQL + pgvector                                      │
                         └──────────────────────────────────────────────────────────────────────────┘
```

**SHA sabitleme web'dedir**: `POST /api/repositories` varsayılan dalı commit SHA'sına çevirir. Hazır snapshot varsa onu döndürür, yoksa işi kuyruğa ekler. Canlıda `INDEXING_ENABLED=false` olduğu için web GitHub'a gitmez; URL yalnızca yayımlanmış demo repolarla `owner/name` üzerinden eşleştirilir.

Ziyaretçinin "30 saniyede dene" deneyimi önceden indekslenmiş 3 demo repo ve kayıtlı yanıtlarla sağlanır.

---

## 2. Teknolojiler (doğrulanmış sürümler)

`pnpm view` ile 2026-12-26'da alındı.

| Alan | Seçim | Sürüm | Not |
|---|---|---|---|
| Çalışma ortamı | Node.js | 26.x | `engines` ile sabit |
| Paket yöneticisi | pnpm | 10.34.x | `packageManager` alanı |
| Çatı | next | 16.5.3 | `middleware.ts` → `proxy.ts` (Next 16) |
| UI | react | 19.3.x | |
| Dil | **typescript 6.0.x** | latest 7.1.2 **kullanılmayacak** | R1, ADR-0004 |
| Stil | tailwindcss 4.3 + shadcn/ui | | |
| i18n | next-intl | 4.17.x | `proxy.ts` desteği resmî belgede |
| Tema | next-themes | 0.4.6 | Aşama 1'de React 19.3 ile test |
| ORM | drizzle-orm / drizzle-kit | 0.45.x / 0.31.x | |
| DB sürücüsü | postgres (porsager) 4.4 | | Canlıda Neon **pooled** bağlantı dizesi, `prepare: false`; gerekirse `@neondatabase/serverless` 1.2 |
| Doğrulama | zod | 4.6.x | |
| Ayrıştırıcı | web-tree-sitter (WASM) | 0.27.x | R2, ADR-0003 |
| Diyagram | @xyflow/react 13.1 + @dagrejs/dagre 3.1 | | |
| Kod renklendirme | shiki 4.8 | | |
| Mimari lint | eslint-plugin-boundaries 7.4 + dependency-cruiser 18.9 | | |
| Lint / test | eslint 10, typescript-eslint 8.77, vitest 5.1, @playwright/test 1.66 | | |
| Gemini SDK | @google/genai | 3.12.x | Interactions API (bkz. §3.2) |
| Cloudflare | `fetch` ile REST | — | `POST https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`, `Authorization: Bearer` |
| Ücretli profil SDK | @anthropic-ai/sdk 1.25 | | Yalnızca belgelenir; free profilde bağımlılık yüklenmez ya da dinamik import edilir |

---

## 3. Profiller ve sağlayıcılar

### 3.1 Profil mekanizması

- `APP_PROFILE=free | paid | fake`. **Geliştirmede ve CI'da varsayılan `fake`**: anahtarsız, deterministik sahte sağlayıcılar. **Canlıda varsayılan `free`**. `paid` şimdilik yalnızca belgelenir.
- Profil yalnızca `src/infrastructure/config` içinde çözülür: hangi `LlmProvider` ve `EmbeddingProvider` uygulamalarının kurulacağı, model zincirleri ve kota tablosu. **Modül kodu profil bilmez.**
- Her model zinciri env ile değiştirilebilir (örn. `LLM_CHAIN_ANSWER="gemini-3.5-flash-lite,gemini-3.1-flash-lite"`). Açılışta Zod, zincirdeki her modelin profilin izinli model listesinde olduğunu doğrular. Free profilde ücretli model kimliği yazılırsa uygulama **başlamaz**.
- Free profil izin listesi: `gemini-4-hydrogen`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `@cf/baai/bge-m3`. **Groq ve `gemini-3.8-flash` izin listesinde değildir.**
- Gemini anahtarının bağlı olduğu Google Cloud projesinde faturalandırma **açık olmamalı**. Açıksa "ücretsiz" istekler ücretli katmana düşebilir. Deploy rehberinde kontrol adımı olarak yer alır; kod bunu doğrulayamaz (R13).

### 3.2 Free profil

| Görev | Zincir | Son durak |
|---|---|---|
| Canlı yanıt | `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` (Aşama 3B incelemesi: Hydrogen çıkarıldı, ilk metne ~2 dk) | Kayıtlı demo yanıtı (yalnızca demo sorusuysa; değilse kayıtlı soruların listesi + açıklama) |
| Repo analizi (worker) | `gemini-3.5-flash-lite` (Aşama 4 sonrası; Hydrogen yalnız `LLM_CHAIN_ANALYZE` ile seçilir: 2026-12-27'de 503 ve 240 sn zaman aşımı) | Klasör adlı deterministik modüller, özet `null` |
| Sorgu genişletme | `gemini-3.1-flash-lite` | Özgün soru |
| Embedding | Cloudflare `@cf/baai/bge-m3`, 1024 boyut | — (zorunlu; yoksa indeksleme ve canlı arama hata verir) |

Resmî belgelerden doğrulananlar (aistudio.google.com/docs, 2026-12-26):

| Model | Durum | Girdi / çıktı limiti | Yapılandırılmış çıktı | Thinking | Ücretsiz katman | Kapanış |
|---|---|---|---|---|---|---|
| `gemini-4-hydrogen` | Stable (Kasım 2026) | 1.048.576 birleşik / 65.536 çıktı | Destekli | low…xhigh | Var; veri ürün geliştirmede kullanılır | Açıklanmadı |
| `gemini-3.5-flash-lite` | Stable (Temmuz 2026) | 1.048.576 / 65.536 | Destekli | Destekli | Var; aynı | Açıklanmadı |
| `gemini-3.1-flash-lite` | Stable (Mayıs 2026) | 1.048.576 / 65.536 | Destekli | `thinking_level` | Var; aynı | **En erken 7 Mayıs 2027**, önerilen yerine geçen: 3.5 Flash-Lite |

- **API yüzeyi**: Yapılandırılmış çıktı belgesi **Interactions API** üzerinden anlatılıyor (`POST /v1beta/interactions`, `response_format: { type: "text", mime_type: "application/json", schema }`, JS SDK'da `client.interactions.create(...)`, akış için `stream: true`). Hata kodu belgesi de bu API için. Gemini sağlayıcısı bu API ile yazılacak. Aşama 3'te ilk iş olarak gerçek bir çağrıyla akış ve şema birlikte denenecek.
- **Durumsuz çağrı**: Her Interactions API çağrısında `store: false` gönderilir; `previous_interaction_id` **hiç** kullanılmaz (sohbet geçmişi her istekte açıkça gönderilir, §9.3). Sağlayıcı birim testi, giden istek gövdesinde `store === false` olduğunu ve `previous_interaction_id` alanının bulunmadığını doğrular. Bu, ücretsiz katmanın veri kullanım şartlarını değiştirmez; bildirimde "saklanmaz" denmez (§8.2).
- **Kullanım şartları (Gemini API Additional Terms, yürürlük 23 Mart 2026)**:
  - Ücretsiz hizmetlerde girdi ve çıktılar Google ürünlerini geliştirmek için kullanılır; insan incelemeciler okuyabilir.
  - "AEA, İsviçre veya Birleşik Krallık'taki kullanıcılara API istemcisi sunarken yalnızca ücretli hizmetler kullanılabilir." → §8.1 bölge kontrolü.
  - API'yi kullanmak için 18 yaş ve üzeri olmak gerekir. API istemcisi 18 yaş altına yönelik olmamalı ya da onların erişmesi muhtemel olmamalı. → §8.2 bildirim.
  - Türkiye ve ABD desteklenen bölgeler listesinde.
- **Kotalar**: Limitler **API anahtarı başına değil, proje başına** uygulanır. Günlük istek kotası (RPD) **Pasifik saatiyle gece yarısı** sıfırlanır. Bu modellerin ücretsiz katman değerleri resmî olarak yayımlanmıyor, yalnızca AI Studio'da görünüyor. Bu yüzden değerler env'den okunur (§5).

**Cloudflare Workers AI — `@cf/baai/bge-m3`**:
- Çok dilli ("Multi-Linguality"), bağlam penceresi 60.000 token, sıfır veri saklama (zero data retention).
- Fiyat: 1.075 Neuron / 1M girdi token. Ücretsiz katman günde 10.000 Neuron, **00:00 UTC'de** sıfırlanır; aşılınca istekler hata verir. 9.000 Neuron'luk tavan yaklaşık 8,4M token/gün demektir.
- Embedding limiti: dakikada 3.000 istek.
- **Belgede yazmayanlar**: çıktı boyutu (1024 bekleniyor), batch üst sınırı, lisans. Aşama 2'de gerçek bir çağrıyla doğrulanacak; boyut 1024 değilse açılış doğrulaması hata verir.
- **Aşama 2 kabul (ölçüldü)**: boyut **1024**. 101 metinlik batch kabul edildi (belge 100 diyor; bizim tavanımız 100 kalır). Tek girdi 8.192 token'ı aşarsa HTTP 400, kod 8007 "Sequence too long"; kesilmez. Belgedeki "60.000 token bağlam" **istek başınadır ve dolguludur**: her girdi istekteki en uzun girdiye doldurulur, `metin sayısı × en uzun` ≤ 60.000 olmalı (aşılınca HTTP 400, kod 8007 "Max context reached"). İstekler kısadan uzuna (UTF-8 bayt) sıralanıp tahmini 40.000 dolgulu token'a kadar doldurulur; reddedilen istek ikiye bölünür, tek başına reddedilen girdi atlanır ve sayılır (`provider_rejected`).

### 3.3 Paid profil (yalnızca belge; uygulanmayacak)

Doğrulama tarihi 2026-12-26.

| İş | Model | $/MTok girdi / çıktı |
|---|---|---|
| Yanıt + analiz | `claude-opus-5-6` (effort `medium`) | 4 / 20 (önbellek okuma 0.20) |
| Alternatif | `claude-sonnet-5-6` | 2 / 10 |
| Sorgu genişletme | `claude-haiku-5-5` | 0.10 / 0.50 (≤100K prompt) |
| Embedding | `voyage-code-4`, 1024 boyut | 0.12 (ilk 200M token ücretsiz) |

Tahmini işlem maliyetleri:

| İşlem | Opus 5.6 | Sonnet 5.6 | Haiku 5.5 |
|---|---|---|---|
| Soru yanıtı (~14K girdi, ~2.5K çıktı) | ~$0.11 | ~$0.05 | ~$0.003 |
| Sorgu genişletme | ~$0.009 | ~$0.005 | ~$0.0003 |
| Repo analizi (~40K / ~8K) | ~$0.32 | ~$0.16 | ~$0.008 |
| Embedding (orta repo, ~1.2M token) | voyage-code-4: ~$0.14 | | |

Notlar: Bu modellerde zorunlu `tool_choice` 400 döner, prefill yok, `refusal` durdurma nedeni ele alınmalı. Paid profil kendi `index_version`'ını üretir; free profilde indekslenen snapshot'lar paid profilde yeniden indekslenir.

### 3.4 GitHub

- Kimliksiz REST limiti IP başına saatte 60 istek; sunucuda **yetkisiz (no-scope) fine-grained PAT** ile saatte 5.000.
- Yalnızca `INDEXING_ENABLED=true` iken çağrılır: web'de metadata + SHA, worker'da tarball. Yönlendirme yalnızca `codeload.github.com`'a izinlidir.

---

## 4. ModelRouter

`src/modules/answering` değil, `src/infrastructure/llm/model-router.ts`. Tüm LLM çağrıları ondan geçer; **hiçbir modül model seçmez**, yalnızca görev adı verir (`answer | analyze | expand`).

### 4.1 Akış

```text
route(task, request, ctx) →
  for model in chain(task):
    if cooldown(model) aktif         → atla (neden: cooldown)
    if !reserve(model, tahmin)       → atla (neden: quota_local)      # beklemeden
    stream = provider.stream(model, request)
    ilk metin parçasından ÖNCE hata:
       429 rate_limit_exceeded / too_many_requests → kısa cooldown, rezervasyonu kapat, sonraki
       429 quota_exceeded             → Pasifik gece yarısına kadar cooldown, sonraki
       429 kodsuz                     → 60 sn cooldown + probe kuralı (aşağıda), sonraki
       503 / zaman aşımı              → kısa cooldown, sonraki
       400 geçersiz istek, 401/403, güvenlik reddi → DUR, hata döndür (geçiş yok)
    ilk metin parçası gönderildi → model kilitlenir
    akış ortasında hata → yanıt "yarım" işaretlenir, rezervasyon tahminle kapanır,
                          istemciye error{code:"STREAM_INTERRUPTED", retryable:true}; birleştirme yok
  tüm zincir bitti:
    hepsi dakikalık sınırda → error{code:"RATE_LIMITED", retryAfterSec}
    en az biri günlük sınırda ve kalanlar da dolu → kayıtlı yanıt yoluna düş
```

- **429 sınıflandırması**: Interactions API belgesi 429 için üç kod tanımlıyor: `rate_limit_exceeded` (dakika/saniye), `quota_exceeded` (günlük), `too_many_requests` (kısa süreli). Esas alınan Google'ın yanıtıdır. **Gece yarısına kadar kapatma yalnızca açık `quota_exceeded` kodunda** uygulanır.
- **Kodsuz 429 (probe kuralı)**: model 60 sn devre dışı kalır. Süre bitince modele **tek bir deneme (probe) isteği** gider; probe sırasında başka istek o modele gitmez (`model_cooldowns.probe_in_flight`, DB kilidiyle). Probe başarılıysa model açılır. Probe yine kodsuz 429 alırsa 60 sn daha beklenir. Aralarında en az 60 sn olan **3 ardışık** deneme 429 alırsa model **1 saat** devre dışı kalır, sonra aynı döngü (tek probe) yeniden başlar. Sayaç başarılı yanıtla sıfırlanır.
- **Cooldown durumu**: süreç belleğinde ve `model_cooldowns` tablosunda tutulur. Vercel'de her çağrı ayrı bir örnekte çalışabileceği için DB şarttır. Yerel ve canlı ortam ayrı DB kullanır ve aynı Google projesini paylaşır; yerel sayaçlar canlı tüketimi görmez. Bu kabul edilmiştir ve Google'ın 429'u her zaman son sözdür.
- **Güvenlik reddi**: Gemini bunu HTTP 200 içinde bir blok/bitiş nedeni olarak bildirebilir. Sağlayıcı bunu `SafetyBlocked` hatasına çevirir; geçiş yapılmaz.
- **Aynı sözleşme**: tüm modeller aynı prompt sürümünü, aynı `[[cN]]` kaynak biçimini, aynı akış ayrıştırıcıyı ve aynı Zod doğrulamasını kullanır. Model başına yalnızca `contextTokens` (vars. 10K; 8–12K aralığı), `maxOutputTokens` (vars. 1.500) ve `thinking` seviyesi env/config ile ayarlanır.
- **Görünürlük**: yanıtın altında "Model: Gemini 4 Hydrogen" (çevrilmiş etiket; kayıtlı yanıtta "Kayıtlı yanıt · <model> · <tarih>"). `usage_events`: `requested_model`, `used_model`, `fallback_reason` (`cooldown | quota_local | rate_limited | quota_exhausted | unavailable | timeout`), `attempt`.

- **Aşama 3B:** ilk metin zaman aşımı model başına (`LLM_FIRST_TEXT_TIMEOUT_MS`: Hydrogen 150 sn, 3.5 FL 30 sn, 3.1 FL 20 sn); aşılırsa `timeout` sayılır, 30 sn cooldown, sonraki model. Ölçüm: Hydrogen ücretsiz katmanda ilk metne **107–135 sn** (düşünme seviyesinden bağımsız), bu yüzden Sor rotası `maxDuration=300`. Düşünme token'ları `max_output_tokens`'a sayılır: Hydrogen çıktı sınırı 4.000, cevapta `thinking_level=low`. Zincir sırası (Hydrogen önce mi) kullanıcı kararı olarak açık.
- **Aşama 3B incelemesi (2026-12-27):** Hydrogen canlı yanıt zincirinden çıktı. Zaman aşımları 3.5 FL 20 sn, 3.1 FL 15 sn (ölçülen ilk metin p95 5,3 sn / 0,95 sn); akış sınırı 45 sn; Sor rotası `maxDuration=60`. İstek başına son tarih `ASK_DEADLINE_MS=55000` (`RouteContext.deadlineAt`): her denemenin sayaçları son tarihe kısılır, 3 sn'den az kalınca model denenmez, son tarihle kesilen deneme cooldown yazmaz ve `DEADLINE` → `UPSTREAM_UNAVAILABLE` + kayıtlı yanıtlar. Arayüz kayıtlı yanıtları `RATE_LIMITED` ve `UPSTREAM_UNAVAILABLE` sonrasında da gösterir. Hydrogen'ın analizdeki düşünme seviyesi `LLM_THINKING_ANALYZE` (low).
- **Aşama 3B:** kota modülü `QuotaPort` ile enjekte edilir (`modules/usage/llm-quota.ts`); altyapı modüllere bağımlı değildir. IP sayaçları UTC gününe, model sayaçları Pasifik gününe bağlıdır. **Aşama 3B incelemesi (2026-12-27):** IP başına Hydrogen sınırı (`QUOTA_IP_HYDROGEN_PER_DAY`, router'daki `ipModelLimits`) kaldırıldı.

### 4.2 Eval modu

`ModelRouter` `pinnedModel` parametresiyle zinciri kapatır: tek model, geçiş yok. Kota yoksa eval o parçada durur, ilerlemeyi kaydeder ve kaldığı yerden devam eder (§11).

---

## 5. Kota

Dolar bütçesi yoktur. Kota sağlayıcı + model başına istek ve token olarak tutulur. Başlangıç değerleri env'den okunur (`QUOTA_*`). Gerçek ücretsiz sınırlar AI Studio panelinden alınmalı (Soru 1).

### 5.1 Başlangıç tablosu

Aşama 3B: AI Studio değerleri (kullanıcı, 2026-12-27) Hydrogen 5 RPM / 250K TPM / 20 RPD, 3.5 FL 15 / 250K / 500; 3.1 FL panelde görünmüyor. Uygulama değerleri pay bırakarak aşağıdadır. Ölçülen kapasite: soru başına 1 LLM isteği (~9K token) + ≈1 Neuron; günlük tavan ~812 soru (Hydrogen 12 + 3.5 FL 400 + 3.1 FL 400), `docs/stage-3b/README.md` §9. **Aşama 3B incelemesi (2026-12-27):** Hydrogen'ın 16 isteği tamamen analize; canlı tavan ~800 soru/gün (3.5 FL 400 + 3.1 FL 400); 3.1 FL'nin genişletme payı kaldırıldı.

| Model / sağlayıcı | Dakika | Gün | Ayrılmış paylar | Gün sınırı |
|---|---|---|---|---|
| `gemini-4-hydrogen` | 4 istek | 16 istek | `analyze` 16 (canlı yanıtta yok) | Pasifik gece yarısı |
| `gemini-3.5-flash-lite` | 12 istek | 400 istek | — | Pasifik gece yarısı |
| `gemini-3.1-flash-lite` | 8 istek | 400 istek (geçici; panelde yok) | — (genişletme payı kaldırıldı) | Pasifik gece yarısı |
| Cloudflare `bge-m3` | — | 9.000 Neuron | — | **00:00 UTC** |
| Token kotası (TPM, girdi+çıktı tahmini) | model başına 200.000 (env) | — | | |

- **IP başına**: günde 10 soru. (**Aşama 3B incelemesi (2026-12-27):** Hydrogen canlı yanıtta olmadığı için IP başına Hydrogen sınırı kaldırıldı.)
- **IP günü**: UTC. Model günleri sağlayıcının sıfırlama saatine göredir.
- Payların ortamlara dağılımı: `analyze` payı yalnızca yerel worker'da, `answer` payı canlıda harcanır. Ayrı DB'ler bu bölünmeyi doğal olarak sağlar (aynı Google projesi, bkz. R14).

### 5.2 Tablolar

**quota_counters** — `provider, model, scope ('model' | 'task:<ad>' | 'ip:<hash>' | 'ip_model:<hash>:<model>'), window ('minute' | 'day'), window_start, limit, used_requests, used_tokens, reserved_requests, reserved_tokens` · PK `(provider, model, scope, window, window_start)`

**quota_reservations** — `id, counter_keys (dakika + gün + pay + IP), requests, est_tokens, status ('open' | 'committed' | 'expired' | 'released'), actual_tokens, created_at, expires_at, request_id`

Kurallar:
1. **Atomik rezervasyon**: Tek transaction'da ilgili sayaç satırları `INSERT ... ON CONFLICT DO NOTHING` ile açılır, sonra `UPDATE ... SET reserved = reserved + :n WHERE used + reserved + :n <= limit RETURNING`. Satırlar sabit sırada kilitlenir (kilitlenme önleme). Bir satır bile başarısızsa transaction geri alınır ve model "yer yok" sayılır.
2. **Commit**: Çağrı biter, gerçek token sayısı yazılır. Rezerve edilen düşülür, kullanılan eklenir, **rezervasyonun açıldığı pencereye** işlenir.
3. **İptal**: Kesin token sayısı yoksa üst tahmin (`girdi + maxOutputTokens`) kullanılmış sayılır.
4. **Süresi dolan rezervasyon** (`expires_at`, vars. 5 dk): bir sonraki rezervasyonda tembelce ya da temizleme işiyle `expired` olur ve **kullanılmış sayılır**.
5. **Sağlayıcıya ulaşmadan reddedilen istek** (yerel doğrulama hatası): `released`, sayaçtan düşülür. Google'a giden her istek kullanılmış sayılır.
6. **Worker da rezervasyon yapar** (analyze, embedding Neuron'ları).
7. **Neuron tahmini**: `ceil(tokens × 1.075 / 1000)`; token sayısı yaklaşık (karakter/4 × 1.3 güvenlik payı).
   Aşama 2 kabul: "karakter" yerine **ağırlık** kullanılır (ASCII dışı her karakter 3 sayılır; Çince metin ~1 token/karakter, kod ~0,3). Rezervasyon **dolgulu** token üzerinden yapılır (`metin × en uzun`, üst sınır); gerçek token tahmini de `neuronsUnpadded` olarak saklanır. Cloudflare hangisini faturalıyor, belgede yok: panel değeriyle karşılaştırılacak (`docs/stage-2/README.md`). Reddedilen (400) istekler de kullanılmış sayılır.

---

## 6. Veri modeli

rev. 1 şeması temel alındı; değişiklikler **kalın**.

**repositories** — `id, owner, name, description, license_spdx, default_branch, is_demo, created_at` · unique `(lower(owner), lower(name))`

**snapshots** — `id, repository_id, commit_sha, index_version, status, **last_completed_stage**, stats jsonb, summary jsonb {tr,en}, **summary_model**, error_code, last_used_at, created_at, ready_at` · unique `(repository_id, commit_sha, index_version)`
- Aşama 3A: `file_class_version` (dosya sınıflandırma kurallarının sürümü; yerinde güncellenir, embedding'e dokunmaz).
- `index_version` örneği: `v1|cf-bge-m3|1024|chunker-v1` (Aşama 2 kabul: gerçek değer `v1|cloudflare:@cf/baai/bge-m3|1024|chunker-v2`; uzun parçaların satırdan bölünmesiyle `chunker-v2`). Embedding modeli, boyut veya parçalayıcı sürümü değişirse yeni değer üretilir ve repo yeniden indekslenir. Eski snapshot'lar sorgulanmaz.

**index_jobs** — `id, snapshot_id, status, stage, progress, attempts, **lease_version bigint**, locked_by, locked_at, heartbeat_at, run_after, error_code, created_at, updated_at`

**files** — `id, snapshot_id, path, language, content, content_hash, line_count, size_bytes` · unique `(snapshot_id, path)`
- Aşama 3A: `kind` (`source | test | docs | config`), `doc_group` (çevirileri aynı olan doküman sayfalarının ortak anahtarı), `doc_lang` (yoldaki dil işareti; temel sayfada `null`). Yalnızca yoldan hesaplanır.

**chunks** — `id, snapshot_id, file_id, symbol_name, symbol_kind, parent_symbol, start_line, end_line, content, content_hash, embedding_input_hash, search_text, search_tsv (generated, 'simple'), embedding vector(1024)`

**file_dependencies** — `id, snapshot_id, source_file_id, target_file_id, import_line, specifier, kind` · unique `(snapshot_id, source_file_id, target_file_id, import_line)`

**modules** — `id, snapshot_id, slug, name jsonb, description jsonb, path_patterns text[], origin ('folder' | 'llm_adjusted')`
**module_files** — `module_id, file_id` · unique `(file_id)`

**demo_questions** — `id, repository_id, snapshot_id, position, question jsonb {tr,en}, saved_answer jsonb {tr,en}, citations jsonb, **answer_model, answered_at**`

**usage_events** — `id, request_id, operation, **requested_model, used_model, fallback_reason, attempt**, provider, input_tokens, output_tokens, **neurons**, duration_ms, status, snapshot_id?, created_at` (soru metni, kod, IP yok)

**rate_limits** — `key_hash, scope ('ask' | 'repo_submit'), window_start, count`

**quota_counters**, **quota_reservations** — §5.2. (**`daily_budgets` kaldırıldı.**)

**model_cooldowns** — `provider, model, until, reason, updated_at` · PK `(provider, model)`

**query_embeddings** (Aşama 3A) — `key (sha256: sağlayıcı, model, boyut, metin), model, embedding vector(1024), hits, created_at, last_used_at`. Soru metni saklanmaz.

### 6.1 Depolama sınırı (Neon: 1 GB/proje; hedef ≤ 700 MB)

- Tahmin: orta bir repo (~4K parça) ≈ 16 MB vektör + ~2× metin (files + chunks) + tsvector/GIN ≈ 40–60 MB. 3 demo repo ≈ 150–200 MB.
- **Aşama 2 ölçümü**: üç demo repo (13.070 parça) yerel veritabanında toplam **135 MB** (chunks tablosu indeksleriyle 120 MB, files 5 MB). Tahminin altında; 700 MB hedefine uygun.
- `demo:publish`, hedefin `pg_database_size()` değerini yayın öncesi ve sonrası ölçer. Yayın sonrası tahmini boyut 700 MB'ı aşacaksa **yazmadan önce durur**.
- Neon Free'de egress proje başına 5 GB; aşılırsa compute askıya alınır ve HTTP 402 döner (R15).

---

## 7. İndeksleme (yalnızca yerel worker)

Durumlar: `queued → downloading → parsing → embedding → analyzing → ready | failed`

1. **URL doğrulama** (web): yalnızca `https://github.com/{owner}/{repo}`. Dış istek URL'si sunucuda kurulur.
2. **Gönderim sınırı** (`repo_submit`): IP başına dakikada 5, günde 20 deneme. GitHub'a istek atmadan **önce** kontrol edilir. Ayrıca IP başına günde 3 yeni indeksleme; hazır snapshot dönmesi sayılmaz.
3. **SHA sabitleme** (web): metadata → varsayılan dal → SHA → `(repo, sha, index_version)`. Hazırsa döndürülür, çalışıyorsa mevcut iş döndürülür.
4. **İş alma ve lease**:
   ```sql
   UPDATE index_jobs SET lease_version = lease_version + 1, locked_by = $w,
          locked_at = now(), heartbeat_at = now(), status = 'running'
   WHERE id = (SELECT id FROM index_jobs
               WHERE (status = 'queued' AND run_after <= now())
                  OR (status = 'running' AND heartbeat_at < now() - interval '2 minutes')
               ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
   RETURNING id, lease_version;
   ```
   Worker'ın **her yazma transaction'ı** önce `SELECT 1 FROM index_jobs WHERE id=$1 AND lease_version=$2 FOR UPDATE` çalıştırır. Satır yoksa (lease başkasına geçmiş) transaction geri alınır ve worker işi bırakır. Heartbeat de aynı koşulla güncellenir; 15 sn'de bir.
5. **Devam etme**: her aşama sonunda aynı transaction içinde `snapshots.last_completed_stage` güncellenir. Yeniden denemede iş `last_completed_stage`'den sonraki aşamadan başlar.
   - `downloading` ve `parsing` aşamaları kendi satırlarını silip yeniden yazar (idempotent).
   - `embedding` aşaması **hazır embedding'leri silmez**; yalnızca `embedding IS NULL` parçaları işler, gruplar halinde ve her grup ayrı transaction'da. Aşama 2: grup boyutu `EMBEDDING_BATCH_SIZE` (varsayılan 64; Cloudflare en fazla 100 kabul eder). Aşama 2 kabul: grup ayrıca dolgulu token bütçesiyle sınırlanır (§3.2); boyut reddi denemeyi harcamaz, istek bölünerek tekrarlanır.
   - Aşama 2: düzgün kapanışta (SIGTERM) iş deneme hakkı harcanmadan kuyruğa geri verilir, hiçbir embedding çağrısı boşa gitmez. Sert öldürmede en fazla **bir grup** (yanıtı alınmış ama yazılmamış) kaybolur; axios üzerinde ölçüldü: 64 metin.
   - `parsing` yeniden çalışırsa parçalar `embedding_input_hash` ile eşleştirilip mevcut vektörler korunur.
   - En fazla 3 deneme, üstel bekleme (`run_after`).
6. **Failed snapshot yeniden gönderilirse**:
   - Aynı `(repo, sha, index_version)` → aynı snapshot `queued` olur, `attempts = 0`, `last_completed_stage` korunur, kaldığı yerden devam eder.
   - `error_code` kalıcı bir hataysa (`ARCHIVE_TOO_LARGE`, `UNPACKED_TOO_LARGE`, `TOO_MANY_FILES`, `TEXT_TOO_LARGE`, `ARCHIVE_INVALID`, `REPO_NOT_FOUND`, `EMBEDDING_INPUT_TOO_LONG`, `EMBEDDING_DIMENSION_MISMATCH`) yeniden denenmez; arayüz nedeni TR/EN gösterir. Aşama 2: GitHub özel repolar için de 404 döndüğünden `REPO_PRIVATE` ayrı kod değildir, `REPO_NOT_FOUND` olarak gösterilir.
   - Varsayılan dal yeni bir SHA'ya geçtiyse yeni snapshot oluşur; eski failed snapshot temizlemeye kalır.
   - Aşama 2 kabul: operatör için `pnpm job:retry <snapshotId> [--from <aşama>]` eklendi (denemeler sıfırlanır, `last_completed_stage`'den ya da verilen aşamadan devam eder, hiçbir şey silinmez). Aşama 3A: web'den yeniden gönderim artık yukarıdaki kuralı uygular: failed snapshot aynı işle yeniden kuyruğa alınır (`attempts = 0`, `last_completed_stage` ve embedding'ler korunur); hata girdinin kendisiyle ilgiliyse (yukarıdaki liste) alınmaz. IP sınırları geçerlidir: gönderim sınırı GitHub'dan önce, yeniden kuyruğa alma da günlük 3 yeni indekslemeden biri sayılır. `MAX_ATTEMPTS` ve geçici hatalar yeniden denenir.
7. **İndirme ve arşiv güvenliği**: akış halinde `.tar.gz` çözümü. Sıkıştırılmış ≤ 50 MB, açılmış ≤ 200 MB, ≤ 1.500 dosya, dosya başına ≤ 300 KB. **Saklanan metin snapshot başına ≤ 40 MB.** Symlink, hardlink ve aygıt girdileri atlanır; `..` ya da mutlak yollar reddedilir; diske yazılmaz; kod çalıştırılmaz.
   Aşama 2: açılmış boyut hem tar başlıklarından hem de açılan baytlardan sayılır (başlıklarla aldatılamaz). Sınır aşımı kalıcı hatadır; akış hatası ("Premature close") onu ezemez. Yollar bayt olarak korunur (Unicode normalize edilmez, büyük/küçük harf katlanmaz); kontrol ve bidi karakterli yollar reddedilir.
8. **Filtre, parçalama, import çıkarımı**:
   - Atlananlar: `node_modules`, `vendor`, `dist`, `build`, `.next`, `target`, `__pycache__`, lock dosyaları, `*.min.*`, binary, üretilmiş dosyalar, gizli anahtar içerebilecekler (`.env*`, `*.pem`, `id_rsa*`, `*.key`, `credentials*`). Nedenler `stats` içinde sayılır ve arayüzde özetlenir.
   - TS/JS/Python: tree-sitter ile fonksiyon/sınıf/metot sınırları; çok uzun gövdeler satır pencerelerine bölünür, sembol bağlamı korunur. Diğer metinler: 60 satırlık pencereler, 10 satır örtüşme. Satırlar 1 tabanlı ve kapsayıcı; CRLF testli.
   - Importlar aynı AST geçişinde çıkarılır: göreli yollar, `tsconfig/jsconfig` `paths` + `baseUrl`, uzantı/`index.*` çözümü, Python paket-göreli importları. Dış paketler kenar olmaz, `stats` içinde sayılır.
   - Aşama 2: 5.000 karakterden uzun satırı olan her dosya "küçültülmüş ya da çok uzun satırlı" olarak atlanır. Böylece hiçbir parça 8.000 karakteri, hiçbir embedding girdisi 12.000 karakteri (~4K token; bge-m3 bağlamı 8.192) aşmaz. Daha uzun girdi kesilmez, iş `EMBEDDING_INPUT_TOO_LONG` ile durur.
   - Aşama 2 kabul: iş artık durmaz. Ağırlığı (ASCII dışı ×3) 12.000'i aşan girdi satır sınırından ardışık parçalara bölünür; sembol, tür ve üst sembol korunur, satır aralıkları tamdır. Tek başına sığmayan satır atlanır, `line_too_long` olarak `yol:satır` örnekleriyle sayılır ve snapshot sayfasında "Atlanan kod parçaları" altında gösterilir. `EMBEDDING_INPUT_TOO_LONG` yalnızca eski kayıtlar için çeviride kalır.
   - Aşama 2 kabul: `build/` altındaki TypeScript kaynakları (`.ts/.tsx/.mts/.cts`, `.d.ts` hariç) atlanmaz; derleyiciler `.ts` üretmez, bunlar elle yazılmış betiklerdir (hono `build/dts-plugins.ts`, 10 import bu yüzden çözülemiyordu). Derlenmiş `.js`, `.d.ts` ve Python `build/lib` kopyaları atlanmaya devam eder.
   - Aşama 2: import çözümü yalnızca snapshot'ın kendi dosya kümesine bakar (diske değil), büyük/küçük harfe duyarlıdır; Windows ve Linux'ta aynı sonucu verir (`pnpm fixture:digest` ile doğrulandı).
9. **Embedding**: girdi `path + sembol yolu + içerik`. Önbellek anahtarı `(embedding_input_hash, index_version)`. Her grup için Neuron rezervasyonu yapılır. Kota biterse iş `run_after = sonraki 00:00 UTC` ile beklemeye alınır; bu durum yeniden deneme hakkından düşmez.
10. **analyzing**: deterministik gruplama → ModelRouter `analyze` (3.5 FL; Aşama 4 sonrası Hydrogen yalnız env ile). Zincir biterse klasör adlı modüller kullanılır, özet `null` olur ve snapshot yine `ready` olur.
    - Aşama 2: LLM çağrılmaz; modüller klasör adlıdır, özet `null`. Sonuç `snapshots.analysis_version` ile işaretlenir. Aşama 4'te sürüm değişince `pnpm analysis:rerun <id>` yalnızca bu adımı yeniden çalıştırır; embedding'lere dokunulmaz.
    - **Aşama 4 (2026-12-27):** `src/modules/indexing/analyze-stage.ts`. Deterministik: klasör modülleri, tip-only importlar (`file_dependencies.type_only`: TS `import type`/`export type`, Python `if TYPE_CHECKING:`), teknolojiler / giriş noktaları / lisans (`package.json`, `pyproject.toml`, `setup.cfg`, `requirements*.txt`, `jsr.json`, `tsconfig.json`, `__main__.py`, LICENSE metni; her bilgi kaynak satırıyla), dil dağılımı, modül kenarları ve döngüler (Tarjan, yalnızca çalışma zamanı importları). LLM (`analyze.v1`, JSON şema): yalnızca TR/EN modül adı ve açıklaması, amaç, öne çıkanlar, okuma sırası, en fazla 8 dosya taşıma. Zod + anlamsal doğrulama (her yol snapshot'ta var, bağlantı/HTML yok, her modül adlı, taşımalar testlere dokunmaz). En fazla 2 çağrı (analiz + hata listesiyle bir onarım). Başarısız çalışma önceki iyi analizi silmez (`kept_previous`); önceki yoksa klasör adları. Hydrogen için 240 s ilk metin, 20 s'de bir heartbeat. Sonuç `snapshots.analysis` (jsonb). Yalnızca bilgileri yenilemek: `pnpm analysis:facts <id>` (LLM yok).
    - Aşama 2: kodun %35'inden fazlasını tutan klasör (ör. hono'nun `src/`) alt klasörlerine bölünür, sonra en az bağlantılı küçük gruplar birleştirilerek 15'e indirilir. Testler ayrı "Testler" modülüdür.

---

## 8. Güvenlik ve gizlilik

### 8.1 Bölge kontrolü (ModelRouter'dan önce)

- Canlıda ülke **yalnızca sunucuda**, Vercel'in `x-vercel-ip-country` başlığından okunur. İstemci tarafından gönderilen değerlere güvenilmez.
- Yasaklı: AEA (27 AB ülkesi + İzlanda, Lihtenştayn, Norveç), İsviçre, Birleşik Krallık ve **başlık yok ya da tanınmıyorsa**. Bu durumda canlı soru kapanır (`REGION_UNAVAILABLE`), kayıtlı yanıtlar gösterilir ve TR/EN açıklama verilir.
- Kontrol, soru akışının ilk adımıdır: Zod doğrulamasından sonra, IP kotası ve **sorgu genişletmeden önce** (genişletme de Gemini'ye gider). Sorgu embedding'i de (Cloudflare) çağrılmaz.
- `REGION_CHECK=vercel | off`. Yerelde Vercel başlığı olmadığından **yerelde `off`**. Canlıda `off` değeri açılışta reddedilir (`VERCEL_ENV=production` ise).
- Liste `src/modules/usage/region-policy.ts` içinde, testli.
- **Canlı soru anahtarı**: `LIVE_ASK_ENABLED=false` varsayılan. `x-vercel-ip-country` başlığının istemci değerini ezdiği canlıda elle doğrulanana kadar (R16) canlıda `false` kalır; kapalıyken yalnızca kayıtlı yanıtlar ve açıklama gösterilir. Kontrol bölge kontrolüyle aynı yerde, ModelRouter'dan önce.

### 8.2 Bildirim

Soru kutusunun yanında, her zaman görünür (TR/EN):

> Sorular Google'ın ücretsiz Gemini API'sine gönderilir. Google bunları ürün geliştirmede kullanabilir ve insanlar inceleyebilir. Kişisel veya gizli bilgi yazmayın. Bu uygulama 18 yaş ve üzeri içindir.

Footer'da aynı metin ve Gemini şartlarına bağlantı.

### 8.3 IP

- Canlıda (`TRUSTED_PROXY=vercel`) istemci IP'si `x-real-ip`'ten, yoksa `x-forwarded-for` başlığının **ilk** değerinden alınır; IP biçiminde değilse `unknown` sayılır. Vercel bu başlıkların üzerine yazar ve dış değerleri iletmez (resmî belge). `TRUSTED_PROXY=none` iken bu başlıklar **hiç okunmaz** (sahte başlıkla IP sınırı aşılamaz; tüm istekler tek kova). `REGION_CHECK=vercel` ve production, `TRUSTED_PROXY=vercel` ister (açılışta doğrulanır). Aşama 5.
- Saklanan değer `HMAC-SHA256(secret, ip)`; IPv6 için /64 önek.

### 8.4 Diğer

- SSRF: sabit host listesi (`github.com`, `api.github.com`, `codeload.github.com`); yönlendirmeler elle izlenir, arşiv isteği `redirect: "error"`, kimlik başlığı yalnızca API'ye. Aşama 5 testleri: `tests/unit/security.test.ts`.
- Başlıklar (Aşama 5): sayfalarda istek başına nonce'lu CSP (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `connect-src 'self'`); API'de `default-src 'none'`; tümünde HSTS, `nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy`, COOP/CORP. Kaynak: `src/security-headers.ts`, `src/proxy.ts`. Nonce kullanımı sayfaları dinamik yapar (statik önbellek yok).
- Zip bomb, path traversal ve symlink: §7.7.
- Prompt injection: repo içeriği ayrı bloklarda "veri" olarak işaretlenir; araçsız çağrı; kaynaklar sunucuda doğrulanır.
- Markdown sanitize; loglarda soru, kod ve anahtar yok (Aşama 5: kayıt tutan logger ile entegrasyon testi + `src/` içindeki tüm log çağrılarının alan adları için statik test).
- Bağımlılık taraması (`pnpm audit`, Aşama 5): production bağımlılıklarında açık yok; tek orta düzey bulgu (esbuild ≤0.24.2, GHSA-67mh-4wv8-2f99) yalnızca `drizzle-kit` geliştirme CLI zincirinde ve esbuild'in `serve` geliştirme sunucusuyla ilgili; bu zincir `serve` çağırmaz, etkilemez.
- Repo kodu (herkese açık) Gemini'ye gider. Bu, bildirimde ve README'de belirtilir.

---

## 9. Arama ve yanıt

```text
POST /ask → Zod → bölge kontrolü → IP kotası (10/gün)
  → sorgu genişletme (3.1 FL; hata → özgün soru)
  → vektör araması: [özgün soru] + [genişletilmiş EN sorgu]   (bge-m3 çok dilli)
  → FTS: genişletilmiş terimler + sembol adları, OR, ts_rank_cd
  → RRF (k=60) yalnızca SIRALAMA için
  → kanıt yeterliliği (aşağıda) → bağlam seçimi (aynı dosyadan ≤3, import komşuları, ~10K token)
  → ModelRouter.answer (akış) → [[cN]] ayrıştırma → citation olayları → done
```

### 9.1 FTS sorgusu

- Terimler: genişletilmiş İngilizce ifadelerin kelimeleri + önerilen sembol adları + bu adların camelCase/snake_case parçaları + özgün sorudaki kod benzeri tokenlar (örn. backtick içindekiler, `foo_bar`, `FooBar`). Stop-word'ler atılır, en fazla 24 terim.
- `to_tsquery('simple', 'a | b | c:*')` biçiminde OR ile; sembol adlarına önek eşleşmesi. Terimler `websearch_to_tsquery` kullanılmadan, kaçışlı olarak kurulur (sözdizimi enjeksiyonu yok).
- Sıralama `ts_rank_cd(search_tsv, q)`.
- **Test**: uzun doğal dil sorusu (örn. 40+ kelimelik TR ve EN cümle) boş olmayan, ilgili sonuç döndürmeli. AND mantığı burada sıfır sonuç verirdi; test bunu yakalar.
- Aşama 3A (sorgu genişletme yokken): terimler özgün sorudan çıkarılır (TR + EN stop-word, kesme işaretinden sonraki Türkçe ek atılır, hafif İngilizce kök, 4+ harfli terimlere önek). Snapshot parçalarının **%30'undan fazlasında** geçen terimler sorgudan çıkarılır (projenin kendi adı gibi; `ts_rank_cd` IDF kullanmaz). Hepsi yaygınsa en nadiri kalır.

### 9.1.1 Aşama 3A: aday üretimi, birleştirme, bağlam

- Dört aday listesi, hepsi `snapshot_id` ile süzülür: vektör (tam tarama, 100 parça), FTS (100 parça), sembol adı (sorgu kelimesi ya da iki kelimenin birleşimi, örn. `body limit` → `bodylimit`), dosya adı (`index.ts`/`__init__.py` için klasör adı).
- RRF (k=60) dosya sıraları üzerinde; vektör listesi 2 kat sayılır (geliştirme setiyle ayarlandı).
- Dosya türü önceliği: soru türü LLM'siz kestirilir (kullanıcı ağzından soru → doküman, diğerleri → kod; Türkçede birinci tekil kip). Kod sorusunda puan çarpanları source 1 / docs 0,7 / test 0,6 / config 0,5; doküman sorusunda docs 1 / source 0,9 / test 0,6 / config 0,5. Hiçbir dosya çıkarılmaz.
- Çeviriler: aynı `doc_group`'tan en fazla bir sayfa gösterilir; sorunun dili, yoksa temel (İngilizce) sayfa.
- Bağlam: ilk 8 dosya, dosya başına en fazla 3 parça, ilk 3 dosyanın en fazla 4 import komşusu (iki yön, önce source, birer parça), toplam ~10.000 token.
- Sorgu embedding'leri `query_embeddings`'te önbelleğe alınır; gerçek çağrı öncesi Neuron rezervasyonu yapılır, `usage_events`'e metinsiz yazılır. CI sahte sağlayıcıyla aynı yolu kullanır.
- **Aşama 3B:** sorgu genişletme (3.1 FL, `expand.v1`, JSON terim listesi yalnız FTS/sembol/dosya adı listelerine girer) dev setinde MRR'ı 0,650 → 0,829 yükseltti ama 10K bütçede bağlam isabetini değiştirmedi; soru başına ek istek nedeniyle **kapalı** (`QUERY_EXPANSION=off`; `tr`/`all` seçenek olarak durur). Aşama 5'te yanıt eval'inin dev setinde bir kez yeniden denendi (`all`): Recall@5 %66,7 → %62,5, ölçüt tutmadı, **kapalı kaldı**.
- **Aşama 3B:** bağlam bütçesi katmanlı: ilk 3 dosyanın en iyi parçası → bunların import komşuları → kalan ilk 8 dosyanın en iyi parçası → ek parçalar ilgiye göre (en iyi puanın %25'i altı atılır). Dev: 4K bütçede bağlam isabeti 79 → 96 %, 10K'da komşu sayısı 1,96 → 3,50. İlk 3 vektör dosyasına yer ayırma denendi, kazanç yok, kaldırıldı. Yeni test seti (`questions-3b.json`, bir kez): Recall@5 87,5 %, bağlam isabeti 87,5 %.
- **Aşama 3B incelemesi (2026-12-27):** kod niyetli sorularda bağlama en fazla 2 doküman dosyası, dosya başına 1 parça (`maxDocsFilesForCode`); ilk 3 kaynak dosya kosinüs sırasıyla 3 parçaya doldurulur (`fillTopSource`); komşu parçası en fazla 800 token. Neden: 3 axios sorusundan biri bağlam eksikliğiydi (`mergeConfig.js`'in yalnız sarmalayıcısı alınmıştı, yer 4 doküman dosyasına gitmişti). Dev arama seti değişmedi (Recall@5 %100, bağlam isabeti 10K ve 4K'da %100). `LEGACY_3B_CONTEXT` eski seçimi ölçüm için korur.

### 9.2 Kanıt yeterliliği

RRF puanı **kullanılmaz** (sıra tabanlıdır, mutlak benzerlik göstermez). Üç sinyal birlikte değerlendirilir:

1. `maxCosine`: vektör adaylarındaki en yüksek kosinüs benzerliği.
2. `textHit`: FTS'te sembol adı tam eşleşmesi veya `ts_rank_cd` ≥ eşik.
3. Modelin sinyali: prompt modelden kanıt yoksa yanıtın başına `[[no_evidence]]` işareti koymasını ister; ayrıştırıcı bunu yakalar.

Karar:
- **Genel sorular** ("Bu proje ne yapıyor?", "What does this repo do?" gibi; sınıflandırıcı: kalıp listesi + sorgu genişletmenin `intent: overview` alanı): bağlama **repo özeti ve README** eklenir, aşağıdaki çağırmama kuralı **uygulanmaz**.
- **Çağırmama kuralı** (`EVIDENCE_GATE_ENABLED`, **varsayılan `false`**): yalnızca `textHit` **hiç yoksa ve** `maxCosine < T_low` (çok düşük) ise model çağrılmaz; "yeterli kanıt bulunamadı" + bakılan dosyalar gösterilir. Eşik eval ile ayarlanana kadar kural kapalıdır; kapalıyken model her zaman çağrılır ve sinyaller yalnızca loglanır (soru metni olmadan).
- Model çağrılırsa ve `[[no_evidence]]` gelirse yanıt "kanıt yetersiz" biçiminde gösterilir.
- `T_low` ve `textHit` eşiği **eval ile ayarlanır**; bge-m3 kosinüs dağılımı Aşama 3 eval'inde ölçülür, kural ancak bundan sonra açılır.

### 9.3 Diğer

- Yanıt dili sorunun dilidir (sezgisel tespit; belirsizse arayüz dili). Kod, yol ve sembol çevrilmez. Çıkarımlar "Çıkarım:" / "Inference:" etiketiyle yazılır.
- Kaynak ayrıştırıcı bir durum makinesidir: paket sınırında bölünen `[[c1]]` işaretlerini tamponlar, geçersiz kimlikleri metinden çıkarıp loglar. Yol, satır ve SHA sunucuda üretilir.
- Kullanıcı durdurursa `request.signal` sağlayıcı isteğini iptal eder; rezervasyon §5.2 kural 3'e göre kapanır.
- Sohbet geçmişi sunucuda saklanmaz: tarayıcıda `sessionStorage`'da tutulur. Sunucu son 6 tur / 4K token ile sınırlar ve güvenilmez girdi sayar. Prompt'lar sürümlü dosyalarda tutulur (`answer.v1.ts`).
- Akış ortasında hata: kısmi metin "yarım kaldı" etiketiyle kalır, altında "Yeniden dene" düğmesi çıkar. Yeni deneme yeni bir istektir ve kota harcar.
- Kayıtlı yanıtlar: `demo_questions` (TR/EN), "Kayıtlı yanıt · model · tarih" etiketiyle. Kota bitince, bölge kapalıyken veya canlı model zinciri bittiğinde gösterilir.
- **Aşama 3B:** takip soruları: 12 kelimeye kadar olan soru önceki soruyla birlikte aranır; önceki yanıtın atıf yaptığı dosyalar snapshot'ta varsa arama ipucu olur. Geçmiş modele tur olarak değil `<history>` veri bloğu olarak gider, `[[cN]]` işaretleri silinir. Genel sorularda (kalıp listesi) README parçaları (≤3K token) + üst düzey modül listesi bağlama girer; Aşama 4: doğrulanmış repo özeti (amaç, öne çıkanlar, teknolojiler, giriş noktaları, modül adları) `<repo_layout>` bloğunun başına eklenir (alıntılanamaz); README kaynak olarak kalır; `answer.v2` metni değişmedi. **Aşama 4 sonrası (2026-12-28):** canlı prompt `answer.v3`: kod veya doküman sorusunda bağlamdaki kodun okuduğu ayarların değer atandığı parçalar (`defines="x"`, yalnız kaynak/config) eklenir; varsayılan görünmüyorsa tahmin edilmez, şablon değeri varsayılan sayılmaz, doküman-kod farkında önce ayar aranır. `LIVE_ASK_ENABLED=false` iken rota `LIVE_ASK_DISABLED` döner, arayüz kayıtlı yanıtları gösterir. Hata kodları: `src/contracts/ask.ts`.
- **Aşama 3B incelemesi (2026-12-27):** prompt `answer.v2` varsayılan, `answer.v1` korunur (`AnswerDeps.prompt`). v2: her kaynakta `kind` (source/test/docs/config); kod sorusunda ilgili kaynak kod varsa yanıt ona dayanır ve onu kaynak gösterir, doküman yalnız destekler; doküman kodla çelişirse kod doğrudur; önce kısa sonuç, sonra fonksiyon adlarıyla adım adım akış, ≈200–450 token. Doküman ve genel sorular bu kurala girmez. Ölçüm: 10 soruluk ayar setinde kaynak kod atfı 4/6 → 6/6, beklenen dosya 5/8 → 8/8; önceden commit edilen 6 soruluk yeni sette (`evals/answers/questions-holdout.json`) iki prompt da kodu kaynak gösterdi, v2 daha yapılı ve uzun (ort. 218 → 314 token). 3.1 FL aynı sette: atıflar geçerli, ret doğru, iki biçim hatası (`[[6]]`) ayrıştırıcıda silindi; zincirde kaldı.

### 9.4 Mimari diyagramı

1. Kenarlar yalnızca `file_dependencies`'ten hesaplanır; modül kenarı = modüller arası dosya kenarlarının toplamı. Her kenar import satırlarına kadar izlenebilir.
2. Deterministik gruplama: kaynak kökü (`src/`, `lib/`, `app/`, paket kökü) altındaki 1. ve 2. seviye klasörler aday modüldür. 15'ten fazlaysa en çok bağlı küçük adaylar birleştirilir, 5'ten azsa en büyük aday bölünür. Kök dosyalar "root" modülüne gider.
3. LLM (ModelRouter `analyze`) yalnızca TR/EN ad ve açıklama üretir, en fazla N dosya taşıma önerir. Zod ile doğrulanır; "her dosya tek modülde" kuralını bozan öneri reddedilir. LLM yoksa klasör adları kullanılır.
4. React Flow + dagre. Düğüme tıklayınca dosyalar, kenara tıklayınca import satırları açılır. "Bu modülü açıkla" Sor sekmesine hazır soru gönderir.

### 9.5 API, i18n, tema

- **API**: `POST /api/repositories`, `GET /api/snapshots/:id`, `/architecture`, `/files?path=`, `POST /ask` (SSE: `status`, `delta`, `citation`, `done`, `error`), `GET /api/health`. Route handler'lar yalnızca Zod parse → servis → yanıt yapar. Tek hata biçimi `{ code, requestId, details? }`. Yeni kodlar: `INDEXING_DISABLED`, `REGION_UNAVAILABLE`, `RATE_LIMITED`, `QUOTA_EXHAUSTED`, `STREAM_INTERRUPTED`.
- **i18n**: next-intl, `/tr` ve `/en`, `NEXT_LOCALE` çerezi, Accept-Language yedeği → `en`, tip güvenli anahtarlar, CI'da anahtar eşitliği. Dil değişince sekme, dosya ve satır URL'de korunur (`?tab=ask&file=…&L=10-20`); sohbet `sessionStorage`'da kalır.
- **Tema**: next-themes (`system` varsayılan); anlamsal CSS değişkenleri (`--background, --surface, --text, --muted, --border, --accent, --citation, --success, --warning, --danger`). Koyu tema ayrıca tasarlanır. Shiki, React Flow ve iskeletler aynı değişkenleri kullanır. Kontrast token düzeyinde test edilir.
- **Markdown**: ham HTML kapalı, `rehype-sanitize`, bağlantılar yalnızca `http/https`.

---

## 10. Yayın

| Bileşen | Yer | Not |
|---|---|---|
| web | Northflank Sandbox (Aşama 6, ADR-0007; önceden Vercel Hobby) | Tek sürekli açık konteyner, 0,2 vCPU / 512 MB; imaj GHCR'de SHA etiketiyle. Yanıt süresi `ASK_DEADLINE_MS` 55 sn ile sınırlı |
| DB | Neon Free | 1 GB/proje, 100 CU-saat/ay, 5 dk'da sıfıra ölçekleme (kapatılamaz), 5 GB egress |
| worker | Yalnızca yerel | `INDEXING_ENABLED=false` canlıda |
| Yerel DB | Docker Compose (`pgvector/pgvector:pg17` ya da güncel tag) | Docker Desktop kullanıcı tarafından kurulacak |

- **Canlıda indeksleme kapalı**: Ana sayfadaki URL alanı açık kalır. Yayımlanmış bir demo reposuyla eşleşmeyen URL için "Canlı sitede yeni repo indekslenmiyor; yerelde çalıştırmak için GitHub'daki adımlara bakın" mesajı ve README bağlantısı gösterilir. `POST /api/repositories`, `INDEXING_DISABLED` döner; GitHub'a gidilmez.
- **`pnpm demo:publish`**:
  1. Yerel DB'de `is_demo=true` ve `ready` olan snapshot'ları seçer.
  2. Hedefin şema sürümünü kontrol eder (Drizzle migration tablosu); eşleşmezse durur.
  3. Boyut tahmini yapar (§6.1); 700 MB'ı aşacaksa durur.
  4. Tek transaction'da, doğal anahtarla (`owner/name`, `commit_sha`, `index_version`) upsert eder. Hedefte aynı repo için **eski demo snapshot'ları** varsa yalnızca `--prune` bayrağıyla siler (veri silme → açık onay). Uygun ID eşleme tablosu ile files/chunks/dependencies/modules/demo_questions kopyalanır.
  5. Tekrar çalıştırılabilir: aynı girdi ikinci çalıştırmada değişiklik üretmez.
  6. Varsayılan `--dry-run`; yazmak için `--confirm`. Hedef URL `NEON_DATABASE_URL` (yerel `.env`, git'e girmez).
- SSE: Node runtime + `ReadableStream`; SIGTERM'de Next.js süren akışları bitirip kapanır (imaj testinde ölçüldü).

---

## 11. Testler ve değerlendirme

- **ModelRouter** (Aşama 3, sahte sağlayıcı + gerçek PostgreSQL):
  - günlük kota bitişi (`quota_exceeded` → Pasifik gece yarısı cooldown, sonraki model)
  - dakikalık sınır (`rate_limit_exceeded` → kısa cooldown)
  - 503 ve zaman aşımı
  - akış ortasında hata (birleştirme yok, `STREAM_INTERRUPTED`)
  - eşzamanlı son kota isteği (iki eşzamanlı rezervasyondan yalnızca biri başarılı olur)
  - tüm modellerin tükenmesi (dakikalık → `RATE_LIMITED`; günlük → kayıtlı yanıt)
  - 400, 401 ve güvenlik reddinde geçiş olmaması
  - free profilde ücretli model kimliğinin açılışta reddi
  - kodsuz 429: 60 sn cooldown → tek probe; ≥60 sn arayla 3 ardışık 429 → 1 saat; gece yarısı kapatma yalnızca `quota_exceeded`'da
  - Gemini sağlayıcısı: her istek gövdesinde `store: false`, `previous_interaction_id` yok (sahte HTTP katmanıyla)
- **Kanıt kuralı**: `EVIDENCE_GATE_ENABLED=false` iken model her zaman çağrılır; açıkken yalnızca "metin eşleşmesi yok + düşük kosinüs"te atlanır; genel sorularda hiç uygulanmaz ve bağlamda özet + README bulunur.
- **Kota**: süresi dolan rezervasyon, iptalde üst tahmin, gün sınırları (Pasifik / UTC; yaz saati geçişi dahil), istek son tarihi.
- **Bölge**: AEA/CH/UK/başlıksız → kapalı, TR/US → açık; ModelRouter ve embedding çağrılmadığı sahte sağlayıcı sayaçlarıyla doğrulanır.
- **Prompt injection**: README'sinde talimat bulunan fixture repo.
- **Worker**: eski lease ile yazmanın reddi, kaldığı aşamadan devam, embedding'lerin korunması.
- **Aşama 2**: `db:cleanup` (kuru çalışma varsayılan) ve arşiv güvenliği testleri (zip bomb, `..`, symlink, hardlink, büyük dosya, çok dosya).
- **Eval**:
  - Aşama 3'te 10 soru (5 TR, 5 EN; 2'si yanıtsız).
  - Aşama 5'te 30 soru (`evals/answers/questions-stage5.json`): 15 geliştirme / 15 test, repo başına 10, 15 TR, 6 yanıtsız ve 6 varsayılan ayar sorusu (iki sete eşit). Beklenen dosyalar ve kısa yanıtlar koddan yazıldı, ölçümden önce commit edildi (`a01688e`). Koşucu: `pnpm eval` (`scripts/eval.ts`); ham sonuçlar `evals/runs/<tarih>-<split>-<etiket>/` altında, ekleme yapılır, üzerine yazılmaz. Sonuçlar: `docs/stage-5/README.md`.
  - Eval sırasında `pinnedModel` ile zincir kapalıdır. Parçalara bölünür: her çalıştırma kotaya sığan N soru işler, sonuçlar `evals/runs/<id>/state.json`'a yazılır, `pnpm eval --resume <id>` kaldığı yerden devam eder.
  - Karşılaştırmalar: vektör (özgün TR soru) ↔ vektör (genişletilmiş) ↔ FTS ↔ hibrit için Recall@5 / MRR; Hydrogen ↔ 3.5 Flash-Lite küçük örnekte (Aşama 5).
  - **Hakem** ("kaynak iddiayı destekliyor mu"): geliştirmede `pinnedModel=gemini-3.5-flash-lite`. Aşama 5'in son raporunda `gemini-4-hydrogen`; Hydrogen kotasına göre günlere bölünür (`--resume`). Hakem prompt'unda yanıtı üreten model **bilgisi yoktur** (model etiketi ve `usage_events` alanları hakeme gitmez). Örneklerin **%30'u** rastgele (sabit tohum) seçilip kullanıcıya insan kontrolü için sunulur (`evals/runs/<id>/human-review.md`); rapor hakem–insan **uyuşma oranını** verir.
- **Aşama 3A arama eval'i** (`evals/search/questions.json`, `pnpm eval:search`): üç demo repodan 20 soru (12 geliştirme, 8 test; 5 doküman sorusu), her biri TR ve EN. Beklenen dosyalar aramadan önce koddan belirlendi ve commit edildi. Ayarlar yalnızca geliştirme setiyle yapıldı, test seti en sonda bir kez çalıştırıldı. Test seti, hibrit + dosya önceliği: Recall@5 %87,5, MRR 0,762 (hedef ≥ %80). Ayrıntı: `docs/stage-3a/README.md`.
- CI: `APP_PROFILE=fake`, ağ çağrısı yok.

---

## 12. Aşamalar

| Aşama | Ana çıktılar (rev. 2 eklemeleri **kalın**) | Kabul ölçütü |
|---|---|---|
| 1 İskelet | pnpm, Compose, Drizzle şema, env Zod, **profil çözücü + sahte sağlayıcılar**, web + worker, sahte iş, i18n, tema, seçiciler, CI, `.env.example` | Temiz kurulum, iki süreç, sahte iş, 4 birleşim |
| 2 İndeksleme | GitHub, tarball, filtre, tree-sitter, importlar, **Cloudflare bge-m3**, kuyruk + **lease_version**, **devam etme**, **`db:cleanup`**, **arşiv güvenliği testleri**, indeksleme ekranı | Fixture + küçük gerçek repo; satırlar doğru; kesilen iş güvenle tekrar |
| 3 Arama ve yanıt ✅ 2026-12-27 (3A arama; 3B yanıt + arayüz, düzeltmelerle onaylandı; 3.1 FL zincirde; `xhr.js` abort sorusu bilinen sınırlama) | FTS (OR) + vektör (TR + EN) + RRF, kanıt yeterliliği, **ModelRouter, kota tabloları, bölge kontrolü, bildirim**, SSE, Sor sekmesi + kod paneli, **prompt injection testleri**, **10 soruluk eval** | TR/EN sorular, geçerli kaynaklı akan yanıt; ModelRouter testleri geçer |
| 4 Mimari + özet ✅ 2026-12-28 (onay sonrası: `answer.v3` varsayılan değerler, analizde 3.5 FL varsayılan, diyagram etiketleri; `docs/stage-4/README.md` §7) | Gruplama, LLM adlandırma, Mimari sekmesi, **repo özeti ve Özet sekmesi** | Her kenar import satırına izlenebilir (`pnpm verify:architecture`: 3094/3094 import, 20/20 GitHub ile aynı) |
| 5 Sağlamlık ✅ 2026-12-28 (17 düzeltmeyle onaylandı, `docs/stage-5/README.md` §9: hazırlanmış kayıtlı yanıt etiketi, RST temizliği, okunur ölçekte diyagram + tam ekran, TR terim listesi / `analyze.v2`; sorgu genişletme dev'de denendi, kapalı kaldı) | **30 soruluk eval**, **Hydrogen ↔ Flash-Lite karşılaştırması**, a11y, kontrast, taşma, görsel testler; kayıtlı yanıt taslakları, güvenlik testleri ve başlıklar, sayfa hızı | Tüm testler geçer, rapor |
| 6 Yayın | **`demo:publish`**, Vercel + Neon, deploy rehberi, README | README ile başkası çalıştırabilir |

> **Hatırlatmalar**: Aşama 2 başında demo repoları (`honojs/hono`, `scrapy/scrapy`, `axios/axios`) doğrula. **Aşama 3'ten önce kullanıcıdan AI Studio'daki gerçek RPM/TPM/RPD değerlerini iste.** (Aşama 3B'de alındı: Hydrogen 5/250K/20, 3.5 FL 15/250K/500, 3.1 FL panelde yok; uygulama değerleri §5.1.)
>
> Not: Özet `analyzing` adımında Aşama 2'de üretilmeye başlar (veri), Özet sekmesi arayüzü Aşama 4'tedir. Aşama 2–3'te repo sayfası Özet sekmesi olmadan açılır.

---

## 13. Doğrulama durumu (2026-12-26)

| Bilgi | Kaynak | Durum |
|---|---|---|
| Gemini model kimlikleri (4 Hydrogen, 3.5 FL, 3.1 FL), stable durumu, limitler, yapılandırılmış çıktı desteği | aistudio.google.com/docs/models (+ model sayfaları) | ✅ |
| 3.1 Flash-Lite kapanışı en erken 7 Mayıs 2027 | aistudio.google.com/docs/deprecations | ✅ |
| Gemini şartları: ücretsiz veri kullanımı, insan incelemesi, AEA/CH/UK, 18+ | Gemini API Additional Terms (yürürlük 23 Mart 2026) | ✅ |
| Türkiye ve ABD desteklenen bölgeler | aistudio.google.com/docs/available-regions | ✅ |
| Kotalar proje başına, RPD Pasifik gece yarısı sıfırlanır | aistudio.google.com/docs/rate-limits | ✅ |
| Bu modellerin ücretsiz kota değerleri | — | ❌ resmî olarak yayımlanmıyor, yalnızca AI Studio'da (Soru 1) |
| 429 kodları (`rate_limit_exceeded` / `quota_exceeded` / `too_many_requests`) | aistudio.google.com/docs/api-errors | ⚠️ **Interactions API** için belgelenmiş; Aşama 3B'de gerçek 429 alınmadı (testler belgedeki biçimle) |
| Interactions API: model kimliği, `store:false`, akış olayları, kullanım alanları, düşünme token'larının çıktı sınırına sayılması | `pnpm llm:probe` (Aşama 3B, 2026-12-27) | ✅ üç model; `store:false` ile interaction id dönmüyor; Hydrogen ilk metne ~107 sn |
| Yapılandırılmış çıktı alan adları (`response_format`) | aistudio.google.com/docs/structured-output | ⚠️ Interactions API; akışla birlikte kullanımı Aşama 3'te test |
| @google/genai 3.12.0 | npm | ✅ |
| bge-m3: ID, çok dillilik, 60K bağlam, 1.075 Neuron/M, ZDR | developers.cloudflare.com | ✅ |
| bge-m3 çıktı boyutu (1024), batch sınırı, uzun girdi davranışı | `pnpm embeddings:probe` (2026-12-27) | ✅ 1024; uzun girdi 400/8007 ile reddedilir, kesilmez; istek başına dolgulu 60.000 token sınırı gerçek indekslemede bulundu |
| Sıkılaştırılmış gruplama (40.000 bütçe, bayt sırası, ağırlıklı tahmin) Çince + İngilizce karışık isteklerde | `pnpm batching:probe` (Aşama 3A, 2026-12-27) | ✅ 4/4 istek kabul, 0 ret, ≈170 Neuron; biri en uzun girdisi Çince olan istek |
| bge-m3 batch `text` dizisi en fazla 100; `truncate_inputs` varsayılanı false | developers.cloudflare.com + probe | ⚠️ 101 de kabul edildi; tavanımız 100 |
| Cloudflare'in Neuron faturası (dolgu ve reddedilen istekler sayılıyor mu) | Cloudflare paneli (kullanıcı, 27 Aralık) | ✅ panel 7,16K, sayacımız 7.193: reddedilen istekler de kotadan düşüyor; sayaç onları da sayıyor ve böyle bırakıldı |
| Workers AI: 10.000 Neuron/gün, 00:00 UTC sıfırlama, embedding 3.000 istek/dk | developers.cloudflare.com | ✅ |
| Vercel `x-vercel-ip-country`, `x-forwarded-for` üzerine yazılır | vercel.com/docs/headers/request-headers | ✅; `x-vercel-ip-country`'nin istemci değerini ezdiği **açıkça yazmıyor** (R16) |
| Vercel Hobby: 300 sn süre (akış dahil), 2 GB | vercel.com/docs | ✅; "ticari olmayan kullanım" şartı okunan sayfada yok, Vercel fair use sayfasında olabilir — doğrulanmadı |
| Neon Free: 1 GB/proje, 100 CU-saat, 5 dk scale-to-zero, 5 GB egress → 402 | neon.com/docs/introduction/plans (2026-12-23) | ✅ (rev. 1'deki 0.5/1 GB çelişkisi çözüldü) |
| Neon'da pgvector ve Postgres sürümleri | — | ⚠️ okunan sayfada yok; Aşama 1'de `CREATE EXTENSION vector` ile |
| npm sürümleri, TS 7 ↔ typescript-eslint uyumsuzluğu (peer `typescript <6.1.0`), pgvector 1.0 (HNSW ≤2.000 boyut), GitHub limitleri (60 / 5.000 saat) | npm, github.com/pgvector, docs.github.com | ✅ |
| Tree-sitter gramerlerinin WASM ABI uyumu | web-tree-sitter 0.27.3 + resmî gramer paketleri | ✅ Aşama 2 testi: ABI 14/15, çalışma aralığı 13–15 |
| Windows/Linux aynı indeksleme sonucu | `pnpm fixture:digest` (win32-x64, linux-x64 container) | ✅ aynı özet |
| Demo repolar: lisans, boyut, dosya, modül | GitHub API + `pnpm inspect:repo` | ✅ üçü de sığıyor (`docs/stage-2/`) |
| Paid profil fiyatları (Claude, Voyage) | rev. 1 | ✅ (yalnızca belge) |

---

## 14. Riskler

| # | Risk | Önlem |
|---|---|---|
| R1 | TS 7 ↔ typescript-eslint | TS 6.0.x sabit |
| R2 | Native tree-sitter derlemesi | web-tree-sitter WASM |
| R3 | Docker yok | Kullanıcı Docker Desktop kuracak |
| R4 | GitHub 60/saat | PAT |
| R5 | Neon 1 GB | Saklanan metin ≤ 40 MB/snapshot, `demo:publish` 700 MB koruması |
| R6 | IP kotası kolay aşılır | Model kotaları küresel tavandır; kötü durumda yalnızca ücretsiz kota tükenir, para harcanmaz |
| R7 | Görsel testlerde işletim sistemi farkı | Baseline yalnızca Playwright Docker imajında |
| R8 | Kayıtlı yanıtlar commit'e bağlı | `demo_questions.snapshot_id`, sabit SHA |
| R9 | Lisans | Demo için MIT/BSD/Apache |
| R11 | LLM uydurması | Yol doğrulama, Zod |
| **R13** | Google projesinde faturalandırma açıksa ücretsiz sanılan istekler ücretlenebilir | Yerel ve canlı için tek, faturalandırması kapalı proje; deploy rehberinde kontrol; free profil izin listesi |
| **R14** | Yerel ve canlı aynı Google projesini paylaşır ama sayaçları ayrıdır | Paylar ortama göre ayrık (`analyze` yerel, `answer` canlı); Google'ın 429'u esas |
| **R15** | Neon egress 5 GB aşılırsa 402 → site çalışmaz | Dosya içeriğini sayfa başına değil istek üzerine getir; HTTP önbellek başlıkları; Neon kullanım panelini izle |
| **R16** | `x-vercel-ip-country` sahteciliğe karşı korunuyor mu belgede açık değil | `LIVE_ASK_ENABLED=false` ile canlı soru kapalı başlar; Aşama 6'da başlığı elle gönderip canlıda test et, ancak sonra aç |
| **R17** | Ücretsiz katman kalitesi ve kota dalgalanması; Google limitleri önceden haber vermeden değiştirebilir | Zincir + kayıtlı yanıtlar; değerler env'de; kota hatası arayüzde açıkça anlatılır |
| **R18** | bge-m3 genel amaçlı, koda özel değil | Hibrit arama (FTS ağırlığı), eval ile ölçüm |
| **R19** | Vercel soğuk başlangıç + Neon scale-to-zero ilk istekte gecikme yaratır | Demo verisi için ISR/önbellek; ilk ziyaret için iskelet ekranları |
| **R20** | Interactions API'nin akış + şema davranışı belgelendiği gibi değilse | Aşama 3'ün ilk görevi gerçek çağrıyla doğrulamak; sağlayıcı arayüzü sayesinde değişiklik tek dosyada kalır |
| **R21** | 18+ şartı: bildirim, yaşı doğrulamaz | Bildirim + footer; çocuklara yönelik içerik yok |

---

## 15. Ortam değişkenleri (Aşama 1'de `.env.example`)

```text
# Genel
APP_PROFILE=fake            # fake | free | paid  (dev/CI: fake, canlı: free)
DATABASE_URL=
INDEXING_ENABLED=true       # canlı: false
REGION_CHECK=off            # canlı: vercel (production'da off reddedilir)
LIVE_ASK_ENABLED=false      # canlı: ülke başlığı doğrulanana kadar false
EVIDENCE_GATE_ENABLED=false # eval ile eşik ayarlanana kadar false
TRUSTED_PROXY=none          # canlı: vercel
IP_HASH_SECRET=
PUBLIC_BASE_URL=
LOG_LEVEL=info

# Free profil
GEMINI_API_KEY=
CLOUDFLARE_ACCOUNT_ID=
CLOUDFLARE_API_TOKEN=       # yalnızca Workers AI izni
LLM_CHAIN_ANSWER=gemini-3.5-flash-lite,gemini-3.1-flash-lite   # Aşama 3B incelemesi: Hydrogen yok
LLM_CHAIN_ANALYZE=gemini-4-hydrogen,gemini-3.5-flash-lite
LLM_CHAIN_EXPAND=gemini-3.1-flash-lite
EMBEDDING_MODEL=@cf/baai/bge-m3
EMBEDDING_DIM=1024
LLM_CONTEXT_TOKENS=10000    # model bazında: LLM_CONTEXT_TOKENS__GEMINI_4_HYDROGEN=...
LLM_MAX_OUTPUT_TOKENS=1500
LLM_MAX_OUTPUT_TOKENS_BY_MODEL=gemini-4-hydrogen=4000      # Aşama 3B: düşünme token'ları dahil
LLM_FIRST_TEXT_TIMEOUT_MS=gemini-4-hydrogen=150000,gemini-3.5-flash-lite=20000,gemini-3.1-flash-lite=15000
LLM_STREAM_TIMEOUT_MS=45000
LLM_THINKING_ANSWER=
LLM_THINKING_ANALYZE=gemini-4-hydrogen=low
ASK_DEADLINE_MS=55000       # Sor rotası maxDuration 60 sn
QUERY_EXPANSION=off         # off | tr | all (Aşama 3B ve Aşama 5 ölçümü: kapalı)

# Kota (AI Studio panelindeki değerlerle güncellenecek)
QUOTA_GEMINI_4_HYDROGEN_RPM=4
QUOTA_GEMINI_4_HYDROGEN_RPD=16
QUOTA_GEMINI_4_HYDROGEN_SHARE_ANALYZE=16
QUOTA_GEMINI_3_5_FLASH_LITE_RPM=12
QUOTA_GEMINI_3_5_FLASH_LITE_RPD=400
QUOTA_GEMINI_3_1_FLASH_LITE_RPM=8
QUOTA_GEMINI_3_1_FLASH_LITE_RPD=400
QUOTA_GEMINI_4_HYDROGEN_TPM=200000
QUOTA_GEMINI_3_5_FLASH_LITE_TPM=200000
QUOTA_GEMINI_3_1_FLASH_LITE_TPM=200000
QUOTA_CF_NEURONS_PER_DAY=9000
QUOTA_IP_ASK_PER_DAY=10
QUOTA_IP_REPO_SUBMIT_PER_MIN=5
QUOTA_IP_REPO_SUBMIT_PER_DAY=20
QUOTA_IP_INDEX_PER_DAY=3

# Yerel indeksleme
GITHUB_TOKEN=               # yetkisiz fine-grained PAT
NEON_DATABASE_URL=          # yalnızca demo:publish için

# Paid profil (yalnızca belge)
ANTHROPIC_API_KEY=
VOYAGE_API_KEY=
```

---

## 16. Kaynaklar

- Gemini modelleri: https://aistudio.google.com/docs/models · kullanım dışı bırakmalar: https://aistudio.google.com/docs/deprecations
- Gemini şartları: https://aistudio.google.com/docs/terms (ai.google.dev/gemini-api/terms adresinden yönlendirilir)
- Gemini bölgeleri: https://aistudio.google.com/docs/available-regions
- Gemini limitleri: https://aistudio.google.com/docs/rate-limits · hatalar: https://aistudio.google.com/docs/api-errors · sorun giderme: https://aistudio.google.com/docs/troubleshooting
- Gemini yapılandırılmış çıktı: https://aistudio.google.com/docs/structured-output
- Cloudflare bge-m3: https://developers.cloudflare.com/workers-ai/models/bge-m3/ · fiyat: https://developers.cloudflare.com/workers-ai/platform/pricing/ · limitler: https://developers.cloudflare.com/workers-ai/platform/limits/ · REST: https://developers.cloudflare.com/workers-ai/get-started/rest-api/
- Vercel başlıkları: https://vercel.com/docs/headers/request-headers · Hobby: https://vercel.com/docs/plans/hobby · fonksiyon limitleri: https://vercel.com/docs/functions/limitations
- Neon planları: https://neon.com/docs/introduction/plans
- Paid profil: https://platform.claude.com/docs/en/about-claude/pricing · https://docs.voyageai.com/docs/pricing
- Diğer (rev. 1): pgvector, GitHub REST limitleri, next-intl, Next.js destek politikası, TypeScript 7 duyurusu
