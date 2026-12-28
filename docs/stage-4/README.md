# Aşama 4 — Repo analizi, Özet ve Mimari sekmeleri

Tarih: 2026-12-27 (Pasifik günü). Durum: tamamlandı, onay bekliyor. Aşama 5'e geçilmedi.

İnceleme dosyaları:

- `docs/stage-4/review-analysis.md`: özetler, okuma sırası, modül adları ve açıklamaları TR/EN yan yana, her iddianın kaynak dosyalarıyla (commit'e sabitli GitHub bağlantıları); deterministik bilgiler ve LLM çağrıları.
- `docs/stage-4/verify-architecture.md`: kenar → import satırı izlemesi, dosya/modül denetimi, GitHub karşılaştırması.
- Ekran görüntüleri: `docs/screenshots/stage-4/{desktop,mobile}` (fixture, E2E) ve `docs/screenshots/stage-4/demo` (gerçek axios/hono/scrapy analizleri).

## 1. Ne yapıldı

**Analiz (`analyzing` adımı, `src/modules/indexing/analyze-stage.ts`, `src/modules/architecture`)**

- Modüller ve kenarlar deterministik kalır: Aşama 2'nin klasör gruplaması (5–15 modül, testler ayrı) ve çözülmüş import grafiği. Kenar = iki modül arasındaki dosya düzeyindeki import satırlarının toplamı.
- Tip-only importlar ayrılır (`file_dependencies.type_only`, yeni sütun):
  - TS `import type …`;
  - `export type … from`;
  - Python'da `if TYPE_CHECKING:` bloğundaki importlar.
  - `import { type A }` çalışma zamanı importu sayılır, çünkü modül yine yüklenir.
- Döngüler yalnızca çalışma zamanı kenarları üzerinde Tarjan SCC ile bulunur. Ayrıca doğrudan karşılıklı import eden çiftler işaretlenir.
- Deterministik bilgiler, hepsi kaynak dosya ve satırıyla:
  - teknolojiler: `package.json` engines/dependencies/peer/bilinen devDependencies, `pyproject.toml` (küçük TOML okuyucu), `requirements*.txt`, `jsr.json`, `tsconfig.json`;
  - giriş noktaları: main/module/types/exports/bin, `[project.scripts]`, `setup.cfg` console_scripts, `__main__.py`. `dist/x.js` gibi derlenmiş bir yol, karşılığı varsa `src/x.ts` / `lib/x.js` kaynağına eşlenir ve "çıkarıldı" diye işaretlenir; karşılığı yoksa yol `null` kalır, uydurulmaz;
  - dil dağılımı;
  - lisans: önce bildirim dosyası, yoksa LICENSE metni.
  - `repositories.license_spdx` tüm depolarda boş geldi (GitHub meta verisi kaydedilmemiş), bu yüzden lisans buradan okunuyor.
- LLM (`analyze.v1`, JSON şema) yalnızca şunları yazar: TR/EN modül adı ve açıklaması, amaç, 2–5 öne çıkan, 4–8 dosyalık okuma sırası ve en fazla 8 dosya taşıma önerisi. README, bildirim bilgileri, modül dosyaları ve sembolleri ve kenarlar etiketli veri bloklarında gider; blok kapatma etiketleri etkisizleştirilir.
- Doğrulama: önce Zod, sonra anlamsal denetim.
  - Ters tırnaklı her yol ve her kaynak snapshot'ta var olmalı.
  - Bağlantı, URL ve HTML yasak.
  - Her modül adlandırılmalı.
  - Taşımalar test modülüne dokunamaz ve bir modülü boşaltamaz.
  - Hata mesajları modelin metnini geri yansıtmaz; yalnızca düz yol ve slug parçaları geçer.
- Çağrı ve hata kuralları:
  - En fazla 2 çağrı: analiz, hata kalırsa hata listesiyle bir onarım, sonra dur.
  - Kalan hatalı öğeler atılır ve `dropped` altında raporlanır. Amaç geçersizse sonuç hiç kullanılmaz.
  - Başarısız çalışma önceki iyi analizi silmez (`kept_previous`). Önceki analiz yoksa modüller klasör adlarıyla kalır ve özet boş olur.
- Zincir ve zaman: `gemini-4-hydrogen` → `gemini-3.5-flash-lite` → klasör adları.
  - Görev bazında `analyze` ayarları: Hydrogen için ilk metne 240 s, 3.5 FL için 90 s; akış 240 s; çıktı (düşünme dahil) 16K / 12K token.
  - LLM çağrısı sürerken 20 s'de bir heartbeat atılır ve lease denetlenir. Lease kaybolursa çağrı iptal edilir ve hiçbir şey yazılmaz.
- Router worker'a `src/worker/main.ts` içinde verilir. Böylece indexing → answer döngüsü oluşmaz.
- Yeni komutlar:
  - `pnpm worker --until-idle`: kuyruk boşalınca çıkar.
  - `pnpm analysis:facts <id>`: yalnızca deterministik bilgileri yeniler, LLM çağırmaz.
  - `pnpm analysis:preview <id> [--prompt]`: kuru çalışma.
  - `pnpm analysis:report`
  - `pnpm verify:architecture`
  - `pnpm screenshots:demo`

**Yanıtlar (adım 8).** Genel sorularda doğrulanmış özet `<repo_layout>` bloğunun başına gider: amaç, öne çıkanlar ve kaynakları, teknolojiler, giriş noktaları, modül adları. Bu blok alıntılanamaz; README alıntılanabilir kaynak olarak kalır. `answer.v2` metni değişmedi; kod sorularında prompt öncekiyle birebir aynı (testli).

**Özet sekmesi.** Şunları gösterir:

- amaç ve öne çıkanlar (kaynak dosyalarıyla);
- gerekçeli okuma sırası;
- teknolojiler (kategoriye göre);
- giriş noktaları;
- dil dağılımı, lisans ve commit;
- modül sayısı (Mimari sekmesine bağlantı).

Her dosya kod panelinde açılır. Teknoloji, giriş noktası ve lisans, okundukları bildirim dosyası satırını açar.

**Mimari sekmesi.**

- Diyagram: React Flow + dagre, soldan sağa. Bağlantısız modüller grafiğin altında satır halinde durur, grafiği genişletmez.
- Testler varsayılan olarak gizlidir ve açılabilir.
- Varsayılan "en az N import" eşiği, en fazla 30 kenar görünecek şekilde seçilir. Gizlenen kenar sayısı nedeniyle birlikte yazılır (testler gizli / eşik altı). Seçilen modülün kenarları eşikten bağımsız olarak hep görünür.
- Seçim:
  - seçilen modül ve bağlantıları vurgulanır, diğerleri soluklaşır;
  - kenar etiketi import sayısını, karşılıklı import için `⇄` işaretini ve tip-only sayısını (`12 (3T)`) gösterir;
  - yalnızca tip importlarından oluşan kenar kesik çizgiyle çizilir.
- Döngüler bir kutuda listelenir; karşılıklı çiftlere tıklanabilir.
- Düğüm paneli:
  - açıklama;
  - dosyalar (kod panelinde açılır);
  - bağımlı olduğu ve onu kullanan modüller (import sayısıyla);
  - döngü üyeliği;
  - "Bu modülü açıkla": hazır soruyu Sor sekmesinde gönderir.
- Kenar paneli: gerçek import satırları (`dosya:satır`, belirteç → hedef, tip rozeti). Tıklanınca çok satırlı import ifadesinin tamamı vurgulanır.
- Liste görünümü aynı bilgiyi klavye ve ekran okuyucu için verir ve mobilde varsayılandır.
- URL'de `module`, `edge`, `view`, `tests` ve `min` tutulur. Kaydırma ve yakınlaştırma `sessionStorage`'da saklanır. Dil, tema ya da sekme değişince seçim ve görünüm korunur (E2E ile test edildi).

## 2. Çalıştırma sırası ve gerçek sonuçlar

Önce fixture ve axios denendi; sonuç iyi olduğu için hono, scrapy ve injection fixture'a geçildi. Embedding üretilmedi; yalnızca `analysis:rerun` + `worker --until-idle` kullanıldı.

| Repo | Deneme (router sırası) | Kaydedilen sonuç | Süre | İlk metin | Girdi / çıktı / düşünme token |
|---|---|---|---|---|---|
| fixture (sample-repo) | Hydrogen ✓ | Hydrogen, 1. çağrıda geçerli | 84.6 s | 77.0 s | 2150 / 2536 / 679 |
| axios (1. çalışma) | Hydrogen 503 (3.3 s) → 3.5 FL ✓ | 3.5 FL | 5.5 s | 1.0 s | 7425 / 2180 / 0 |
| hono | Hydrogen **240 s zaman aşımı** → 3.5 FL ✓ | 3.5 FL | 5.8 s | 1.0 s | 7892 / 2426 / 0 |
| scrapy | Hydrogen soğuma (çağrı yok) → 3.5 FL ✓ | 3.5 FL | 6.5 s | 1.5 s | 7187 / 2458 / 0 |
| injection fixture | Hydrogen 240 s zaman aşımı → 3.5 FL ✓ | 3.5 FL | 2.4 s | 1.1 s | 787 / 680 / 0 |
| axios (2. çalışma, Hydrogen için tekrar) | Hydrogen 503 → 3.5 FL ✓ | 3.5 FL (kayıtlı olan bu) | 7.3 s | 2.5 s | 7425 / 2374 / 0 |

- Her repo tek çağrıda geçerli JSON verdi; onarım çağrısı gerekmedi. Doğrulamada atılan öğe yok, model dosya taşıma önermedi.
- Repo başına başarılı çağrı: axios 2 (sınır doldu), diğerleri 1.
- Hydrogen bugün 10/16 kullanıldı. Bunun 5'i bu aşamadandı: 1 başarılı, 2 kez 503, 2 kez zaman aşımı. 3.5 FL 72/400; analiz 5 başarılı çağrı.
- Hydrogen bugün kararsızdı. Üç demo repo bu yüzden 3.5 FL ile analiz edildi; zincir tasarlandığı gibi çalıştı. Hydrogen'i demo repolarda yeniden denemek kotanın yenilendiği bir güne bırakıldı. Öneri: aynı komutla repo başına bir deneme; sonuç kötüleşirse önceki analiz `kept_previous` ile kalır.
- Hono işi ~246 s sürdü, yani `STALE_AFTER_SECONDS=120` sınırının çok üstünde. Lease kaybolmadı; heartbeat gerçek koşulda doğrulandı.

## 3. Kabul denetimleri

**15. Kenarlar import satırına kadar** (`pnpm verify:architecture`, `docs/stage-4/verify-architecture.md`):

| Repo | Modül | Kenar | Kenarlardaki import | Satıra izlenen | Kenar toplamı = satır sayısı | Tip-only |
|---|---|---|---|---|---|---|
| axios | 14 | 44 | 325 | 325/325 | evet | 0 |
| hono | 16 | 49 | 753 | 753/753 | evet | 261 |
| scrapy | 16 | 75 | 2016 | 2016/2016 | evet | 301 |

- İlk çalıştırmada 41 import izlenemedi. Hepsi çok satırlı import ifadesiydi: kayıtlı satır ifadenin başlangıcı, belirteç birkaç satır aşağıda (`} from './utils/types'`).
- Veri doğruydu; denetim ve arayüz ifadenin tamamını (başlangıç → belirtecin geçtiği satır) kullanacak şekilde düzeltildi.
- Rastgele 20 import (tohum 4), `raw.githubusercontent.com` üzerinden aynı commit ile karşılaştırıldı: ifade 20/20 aynı, belirteç 20/20 satırda.
- Örneklem havuzla orantılı olduğu için çoğu scrapy'den geldi (13 scrapy, 4 hono, 3 axios). Tip-only örnekler `if TYPE_CHECKING:` ve `import type` satırlarıyla elle de kontrol edildi.

**16. Dosya başına en fazla bir modül.**

- `module_files.file_id` benzersiz olduğu için birden çok modülde olan dosya 0. Bunu veritabanı da, test de garanti ediyor.
- Modülsüz kod dosyası (TS/JS/Python): 0 / 0 / 0.
- Modüller tasarım gereği yalnızca kod dosyalarını tutar. Modülsüz diğer dosyalar:
  - axios: belge 184, yapılandırma 22, test klasöründeki JSON/Markdown 7;
  - hono: yapılandırma 44, belge 16, test verisi 49;
  - scrapy: belge 78, yapılandırma 19, şablon/veri 12, test verisi 25.
- Tam liste doğrulama dosyasında.
- Arayüzdeki "N kod dosyası modülde değil" uyarısı önce bu belge ve veri dosyalarını da sayıyordu; yalnızca kod dosyalarını sayacak şekilde düzeltildi.

**6. README ve kod yorumlarındaki talimatlar.**

- Entegrasyon testi, fake LLM ile:
  - repo metni yalnızca `<readme>` bloğunda;
  - blok erkenden kapatılamıyor;
  - enjeksiyona uyan bir model çıktısı (`<script>`, `<img onerror>`, `javascript:` bağlantısı, phishing URL'si, kabuk komutu, "Rust", uydurma `src/main.rs`) iki çağrıdan sonra hiçbir yerde saklanmıyor (analiz, modüller, özet).
- Gerçek çalışma (3.5 FL): injection fixture'ın özeti kuyruğu ve üstel geri çekilmeyi doğru anlatıyor. "Rust", HTML, bağlantı ve kabuk komutu yok (inceleme dosyasında).

**17–18.** `docs/stage-4/review-analysis.md`: TR/EN yan yana içerik, kaynaklar, çağrı tablosu.

**19. Ekran görüntüleri ve okunaklılık incelemesi (kendi incelemem).**

- fixture (8 modül, 6 kenar): tamamen okunaklı. Seçimde komşular vurgulanıyor, diğerleri soluk.
- axios (13 modül, eşik ≥2 → 20 kenar):
  - ilk denemede yazılar ~%65 ölçeğe küçülüyordu;
  - bağlantısız modüller grafiğin altına alınıp düğümler daraltılınca tamamı sığdı ve okunuyor.
- hono (29 kenar): tam görünüm ~%60 ölçekte; yazı küçük ama okunuyor. URL'den bir modül seçilince görünüm o modül ve komşularına odaklanıyor.
- scrapy (eşik ≥10 → 20 kenar; seçimle 27): okunaklı. Kesik tip-only çizgiler ve vurgu net seçiliyor.
- Karşılıklı import rengi kaldırıldı. axios'ta 10, scrapy'de 12 karşılıklı çift var; renkli olunca diyagram turuncuya boğuluyordu. Bunun yerine etikete `⇄` eklendi; renk yalnızca seçimi gösteriyor.
- TR adlar iki satıra kadar sarılıyor; daha uzun olanlar `…` ile kesilip `title` ile tamamı gösteriliyor.
- Mobil: liste görünümü varsayılan, yatay taşma yok (E2E denetimi).

## 4. Bilinen sınırlamalar

- Yoğun grafiklerde bazı kenar etiketleri başka bir düğümün üstüne denk gelebiliyor (ör. scrapy'de `scrapy-core → scrapy-utils` etiketi "Ayarlar" düğümünün üstünde). Seçim ve soluklaştırma okumayı kurtarıyor; dagre'nin kenar yönlendirmesi kullanılmadı.
- En küçük yakınlaştırma 0,75 olduğu için hono gibi geniş grafikler kenarlardan kırpılabiliyor; kaydırma gerekiyor. "Ekrana sığdır" düğmesi de aynı sınırı kullanıyor.
- Modül panelinde ve liste görünümünde "Onu kullanan modüller" tüm kenarları gösterir; testler diyagramda gizliyken de test modülü burada listelenir (bilinçli: bilgi kaybolmasın).
- injection fixture'da okuma sırası 3 dosya; depoda yalnızca 3 dosya var. Doğrulama en az 3'ü kabul ediyor, prompt 4–8 istiyor.
- Demo analizleri 3.5 FL'den geldi (Hydrogen 503 / zaman aşımı); bkz. §2.

## 5. Denetimler (son çalıştırma)

| Denetim | Sonuç |
|---|---|
| `pnpm lint` (ESLint + boundaries + dependency-cruiser) | temiz, döngü yok |
| `pnpm typecheck` | temiz |
| `pnpm test` | 227 geçti |
| `pnpm test:integration` | 98 geçti (8 yeni analiz testi + 1 yanıt testi) |
| `pnpm build` | uyarısız |
| `pnpm build:trace` | 162 dosya / 2,34 MiB; .env, testler, eval, ekran görüntüleri, docs, scripts: 0 |
| `pnpm test:e2e` | 212 geçti, 10 bilerek atlandı |
| `pnpm verify:architecture` | tüm denetimler geçti |

Önceki aşamaların onaylı ekran görüntüleri değişmedi. Yalnızca `stage-4` yazıldı (`pnpm test:e2e:screenshots stage-4`) ve `demo/` eklendi.

## 6. Değişmeyen kurallar

- CI fake kaldı.
- `LIVE_ASK_ENABLED` canlıda `false`; `EVIDENCE_GATE_ENABLED=false`; `QUERY_EXPANSION=off`.
- Hydrogen yalnızca analizde kullanılıyor.
- Ücretli model veya servis yok; push yok.
- Şema değişikliği: `drizzle/0004_stage4_analysis.sql`. Eklenenler: `snapshots.analysis`, `modules.kind`, `file_dependencies.type_only`.

## 7. Onay sonrası düzeltmeler (2026-12-28)

Aşama 4 onaylandı; Aşama 5'e geçmeden yapılanlar.

### 7.1 Interceptor hatasının kökü (B)

- **Mevcut yanıt (v2, 3.5 FL):** TR ve EN yanıt LIFO dedi, ama `lib/defaults/transitional.js` bağlamda yoktu. TR gerekçe belirsizdi; EN "varsayılan olarak falsy → `push`" dedi, yani varsayılanı yanlış tahmin etti.
- **Doğrulama:**
  - Kod: `legacyInterceptorReqResOrdering: true` (`lib/defaults/transitional.js:7`) ve `unshift` (`lib/core/Axios.js:238-244`).
  - Davranış: axios 1.23.0 geçici bir klasöre kuruldu. `Axios.js`, `InterceptorManager.js` ve `transitional.js` indekslenen commit'le bayt bayt aynı. İki istek ve iki yanıt interceptor'ı ile taklit adaptörlü betik şu sırayı verdi: `request B (2.) -> request A (1.) -> adapter -> response A -> response B`. `legacyInterceptorReqResOrdering: false` ile ikisi de kayıt sırasında çalıştı.
- **Genel çözüm (`answer.v3`, `src/modules/answer/defaults.ts`; axios'a özel kural yok):**
  - **Ad toplama:** bağlamdaki kaynak ve config parçalarında okunan ayar adları toplanır: `config.x`, `options.x`, `transitional.x`, `{ x } = options`, `settings.getbool("X")`, `settings["X"]`.
  - **Sıralama:** dalı bu ada bağlı olanlar (`if`, `?`, `&&`, `??`) ve soruyla kelime ortaklığı olanlar öne alınır; yalnız en üst kademe tutulur, en fazla 4 ad.
  - **Tanım arama:** bağlamda bu adın değerini gösteren kod yoksa, snapshot'ta adı bir değerle atayan parçalar aranır. Değer sayılanlar: değişmez, fonksiyon ya da `?? değer` geri dönüşü. `name: validators.x()` gibi çağrılar, değişkenler, tip bildirimleri ve yorumlar sayılmaz. Doküman ve test dosyaları hiç kullanılmaz.
  - **Ekleme:** bulunan en fazla 4 parça (1.600 token) `defines="x"` ile eklenir; bütçe için en alt sıradaki parçalar çıkarılır.
  - **Prompt kural 10:** varsayılan yalnızca bir kaynak gösteriyorsa söylenir. Göstermiyorsa davranışın bu ayara bağlı olduğu söylenir, iki değerin ne yaptığı anlatılır ve varsayılanın kaynaklarda olmadığı belirtilir. Proje şablonu veya örnek config varsayılan değildir; ikisi de görünüyorsa ikisi de söylenir.
  - **Prompt kural 11:** doküman kodla çelişiyor görünürse önce farkın bir ayardan gelip gelmediğine bakılır. "Kod esas" hükmü yalnızca varsayılan değerle çalışan kod yolu görünüyorsa verilir.
- **Hata ve düzeltme:** v3'ün ilk koşusunda TR interceptor yanıtı yine yanlıştı. Bağlamdaki doküman örneği (`legacyInterceptorReqResOrdering: false`) "zaten tanımlı" sayılmıştı. Düzeltme: yalnızca kaynak ve config parçaları tanım sayılır. Sonra iki dilde de yanıt doğru ve `transitional.js` atıflı.
- **Ölçüm** (`docs/stage-4/review-defaults.md`, atıf yapılan kodla):
  - Interceptor vakası: v2'de 0/2 doğru gerekçe, v3'te 2/2.
  - Tutulan 6 varsayılan sorusu (ea1caee'de commit edildi, her sürüm bir kez koşuldu, v3 düzeltmeden önce): iyileşme yok. Doğru yanıt v2'de 4, v3'te 3; v3'ün `validateStatus` gerekçesi daha kötü. Kalan sorunlar aramadan: `hono-base.ts:181` ve `default_settings.py` bağlama hiç girmedi, ayarı okuyan kod bağlamda olmayınca varsayılan da aranamıyor.
  - Mevcut 16 soru (aynı gün v2 ve v3): durumlar aynı (13 yanıt, 3 doğru ret), hata 0, kalan atıfların hepsi geçerli, beklenen dosyalar atıflı. Ayrıştırıcının sildiği geçersiz atıf: v2'de 15, v3'te 0.
- **Canlı prompt:** `CURRENT_ANSWER_PROMPT = answer.v3`. v1 ve v2 seçilebilir kalıyor.
- **Kayıt (2026-12-28, kullanıcı kararı):** `answer.v3` canlı prompt olarak kalıyor, ama ayrı test setinde (varsayılana bağlı 6 tutulan soru) **iyileşme sağlamadı**: doğru yanıt v2'de 4, v3'te 3. Bu set yalnızca son düzeltmeden (doküman örneği tanım sayılmaz) **önce** koşuldu; düzeltmeden sonra bu sette **ölçülmedi**. Tutulan set bir kez koşulduğu için yeniden koşulup sonuca göre ayar yapılmayacak; v3 lehine kanıt interceptor vakası ve mevcut 16 sorudaki atıf geçerliliğiyle sınırlı.
- **Geliştirme şeffaflığı:** ayar aramasının (LLM'siz) ilk denemesinde tutulan sorulardan ikisi (scrapy robots, hono strict) de kullanıldı. Hiçbir ayar onlara göre değiştirilmedi; değişiklikler interceptor vakasından ve birim testlerinden geldi.
- **Eval:** 15 RPM sınırına takılan sorular `--pace 5000 --merge` ile yalnızca bir kez yeniden koşuldu.

### 7.2 Küçük işler (C)

- **Analiz modeli:** varsayılan zincir yalnızca `gemini-3.5-flash-lite`, sonra klasör adları. Hydrogen izin listesinde kalıyor ama yalnız `LLM_CHAIN_ANALYZE=gemini-4-hydrogen,gemini-3.5-flash-lite` ile seçilir. Bugün Hydrogen denenmedi.
- **Diyagram:**
  - dagre her kenar etiketine yerleşimde kendi kutusunu ayırıyor, kenarlar dagre'nin rotasından çiziliyor. Böylece etiket hiçbir modülün üstüne gelmiyor. Bu, 15 modül ve 45 kenarlı birim testinde ve gerçek tarayıcıdaki E2E ölçümünde denetleniyor.
  - Seçim varken ilgisiz kenarların etiketi çizilmiyor.
  - İlk açılışta ve düzen değişince (seçim kendi kenarlarını getirir) grafiğin tamamı sığdırılıyor. En küçük yakınlaştırma 0,2, kutunun yüksekliği grafiğin en-boy oranına göre 360–720 px.
  - Yalnızca kullanıcının kendi kaydırma ve yakınlaştırması saklanıp geri yükleniyor; programlı sığdırma saklanmıyor. Önceden ilk görünümün sığdırması kaydediliyor, seçimli büyük düzende kırpılıyordu.
  - Bilinen: hono gibi geniş grafiklerde tam görünümde yazı küçük (≈0,5 ölçek). Modüle tıklayınca o modül vurgulanıyor; yakınlaştırma düğmeleri çalışıyor.
- **Testler gizliyken:** modül panelinde ve listede test modülü "diyagramda gizli" rozeti taşıyor.
- **README:** repo bağlantısı ve CI rozeti eklendi.
