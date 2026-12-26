# PROJE: RepoMind

Kıdemli bir yazılım mimarı ve yapay zeka mühendisi gibi çalış. RepoMind, herkese açık bir GitHub reposunu indeksler, mimarisini etkileşimli diyagramla gösterir ve kod sorularını dosya/satır kaynağıyla yanıtlar.

Slogan: "Understand any repo, with answers grounded in real code."

## 1. Hedef ve sınırlar
- Portfolyo projesi; ticari amaç yok. Ödeme, abonelik ve üyelik ekleme.
- Ziyaretçi, üye olmadan 30 saniye içinde hazır bir repoyu deneyebilmeli.
- Geliştirici orta seviyede. Mimari sağlam, ama tek kişinin anlayıp sürdürebileceği kadar sade olmalı.
- Arayüz Türkçe ve İngilizce; açık ve koyu tema destekli. Kod, commit ve README İngilizce.
- Sorular Türkçe veya İngilizce olabilir, yanıt sorunun dilinde verilir.
- Kapsam dışı: özel repolar, GitHub ile giriş, kod değiştirme, PR açma, fine-tuning, çoklu ajan, mikroservis, Kubernetes, Redis, ayrı vektör veritabanı.

Bir özellik bu hedeflere hizmet etmiyorsa ekleme, `docs/ideas.md` dosyasına not et.

## 2. Çalışma kuralları
1. Aşamaları sırayla uygula. Her aşamanın sonunda dur, onayımı bekle.
2. Kütüphane, model, fiyat ve API limitlerini güncel resmî belgelerden doğrula. Doğrulayamadığını açıkça söyle.
3. Her aşamada lint, typecheck ve testleri çalıştır; gerçek sonucu bildir.
4. Testi geçirmek için testi zayıflatma. Sahte veriyi gerçekmiş gibi gösterme.
5. Her aşama sonunda şunları Türkçe yaz: ne yapıldı, nasıl denerim, hangi kararlar alındı, neyi öğrenmeliyim (en fazla 5 madde).
6. Ücretli servis açmadan, deploy etmeden, uzak repoya push etmeden veya veri silmeden önce sor.
7. Gizli anahtarları koda, loglara veya git'e yazma. `.env.example` oluştur.
8. `CLAUDE.md` dosyasını kısa ve güncel tut: komutlar, mimari kurallar, mevcut aşama.
9. Önemli kararları `docs/decisions/` altında kısa ADR olarak yaz.

## 3. Mimari

Modüler monolit, iki süreç:

```text
Tarayıcı
   |
Next.js web ---- LLM / Embedding API
   |                    |
PostgreSQL + pgvector --+
   |                    |
Worker ---- GitHub -----+
```

- **Web:** arayüz, API, soru-cevap akışı
- **Worker:** indirme, ayrıştırma, embedding, özet ve diyagram üretimi
- **PostgreSQL:** veri, vektörler, tam metin arama, iş kuyruğu

### Teknolojiler
Next.js App Router, TypeScript strict, Tailwind, shadcn/ui, `next-intl` (veya güncel Next.js sürümüyle uyumlu eşdeğeri), PostgreSQL, pgvector, Drizzle, Zod, tree-sitter, React Flow, ELK veya dagre, Vitest, Playwright, Docker Compose, pnpm.

LLM için Anthropic API, embedding için koda uygun ayrı bir sağlayıcı kullan. LangChain benzeri çatı kullanma.

### Klasör yapısı
```text
src/
  app/
    [locale]/          # sayfalar
    api/               # ince route handler'lar
  components/
  i18n/                # dil yapılandırması
  modules/
    repository/        # URL, metadata, snapshot
    indexing/          # indirme, filtre, parçalama, iş akışı
    retrieval/         # hibrit arama, RRF, bağlam seçimi
    answering/         # prompt, akış, kaynak doğrulama
    architecture/      # bağımlılık grafiği, modüller
    usage/             # hız sınırı, maliyet, bütçe
  infrastructure/      # db, github, llm, embeddings, config, logger
  worker/              # worker girişi
messages/              # tr.json, en.json
evals/
tests/fixtures/
docs/decisions/
```

### Bağımlılık kuralları
- Route handler yalnızca doğrulama yapar, servis çağırır ve yanıt döndürür.
- Modüller birbirini yalnızca `index.ts` üzerinden kullanır; döngüsel bağımlılık yasaktır. Bunu lint kuralıyla denetle.
- Dış servisler arayüz arkasındadır: `LlmProvider`, `EmbeddingProvider`, `RepositorySource`. Her birinin testlerde kullanılan sahte sürümü olsun.
- Yalnızca bu dış sınırlar için arayüz oluştur. Her sınıfa interface, DI container veya event bus ekleme.
- Ortam değişkenlerini açılışta Zod ile doğrula.

## 4. Veri modeli
Aşağıdaki şemayı başlangıç kabul et, gerekirse gerekçesiyle değiştir:

- `repositories`: owner, name, description, license, is_demo
- `snapshots`: repository_id, commit_sha, index_version, status, istatistikler, summary `{ tr, en }`, last_used_at
- `index_jobs`: snapshot_id, status, stage, progress, attempts, locked_at, error_code
- `files`: snapshot_id, path, language, content, content_hash, line_count
- `chunks`: snapshot_id, file_id, symbol_name, symbol_kind, parent_symbol, start_line, end_line, content, content_hash, search_text, embedding
- `file_dependencies`: snapshot_id, source_file_id, target_file_id, import_line
- `modules`: snapshot_id, name `{ tr, en }`, description `{ tr, en }`, path_patterns
- `module_files`: module_id, file_id
- `demo_questions`: repository_id, question `{ tr, en }`, saved_answer `{ tr, en }`, kaynaklar
- `usage_events`: operation, model, token sayıları, maliyet, süre, istek kimliği
- `rate_limits`: anahtar özeti, pencere, sayaç

Kurallar:
- `repository + commit_sha + index_version` benzersiz olsun.
- Aramalar her zaman `snapshot_id` ile filtrelensin.
- Embedding modeli ve boyutu `index_version` içinde temsil edilsin; farklı modellerin vektörleri karışmasın.
- Önce tam vektör aramasını ölç. Yaklaşık vektör indeksini yalnızca veri boyutu gerektirirse ekle.
- Sohbet geçmişi sunucuda saklanmasın; tarayıcıda kalsın. Gelen geçmişi sınırla ve güvenilmez girdi say.
- Demo olmayan, 30 gündür kullanılmayan snapshot'lar için temizleme komutu yaz.

## 5. İndeksleme akışı
Durumlar: `queued → downloading → parsing → embedding → analyzing → ready | failed`

1. Yalnızca `https://github.com/{owner}/{repo}` kabul et. Dış istek adresini sunucuda kendin kur.
2. Varsayılan dalı commit SHA'sına sabitle. Hazır snapshot varsa onu döndür.
3. İşi `FOR UPDATE SKIP LOCKED` ile al. Heartbeat, zaman aşımı ve en fazla 3 deneme uygula. Adımlar idempotent olsun.
4. Arşivi indir. Repo kodunu asla çalıştırma, bağımlılık kurma.
5. Bağımlılık klasörleri, build çıktıları, lock, minified, binary, üretilmiş ve gizli anahtar içerebilecek dosyaları atla.
6. Başlangıç limitleri: 50 MB arşiv, 200 MB açılmış boyut, 1.500 dosya, dosya başına 300 KB. Atlanan dosyaları arayüzde özetle.
7. TypeScript/JavaScript ve Python'u tree-sitter ile fonksiyon, sınıf ve metot sınırından böl. Diğer metinlerde satır tabanlı yöntem kullan.
8. Embedding girdisine dosya yolu ve sembol bağlamını ekle. Aynı içerik özeti ve model için tekrar embedding üretme.
9. `analyzing` adımında repo özetini ve modül açıklamalarını iki dilde üret.
10. Tüm adımlar bitmeden snapshot'ı `ready` yapma.

Arayüz ilerlemeyi 2 saniyede bir sorgulasın. WebSocket ekleme.

## 6. Soru-cevap akışı
```text
Soru → doğrulama ve bütçe → sorgu genişletme → vektör + metin araması
     → RRF → bağlam seçimi → akan yanıt → kaynak doğrulama
```

1. Türkçe soruyu İngilizce arama ifadelerine ve olası sembol adlarına genişlet. Bu adım başarısız olursa özgün soruyla devam et.
2. Vektör ve tam metin aramasından ayrı adaylar al, Reciprocal Rank Fusion ile birleştir. camelCase ve snake_case adları parçalanmış halde de aransın.
3. Aynı dosyadan gelen parçaları sınırla. Gerekirse import komşularını ekle. Token bütçesini aşma.
4. Modele parçaları `c1`, `c2` gibi kimliklerle ver. Model yalnızca `[[c1]]` biçiminde kaynak göstersin; yol ve satırı sunucu üretsin.
5. Akış ayrıştırıcısı, iki pakete bölünen kaynak işaretlerini doğru işlesin. Geçersiz kimlikleri kaldır ve kaydet.
6. Kanıt yetersizse bunu söyle, bakılan dosyaları göster. Çıkarımları açıkça "çıkarım" diye belirt.
7. Yanıt arayüzün değil, sorunun dilinde olsun. Dil belirsizse arayüz dilini kullan. Kod, dosya yolu, sembol adı ve kaynak alıntılarını çevirme.
8. Kullanıcı yanıtı durdurunca sağlayıcı isteğini de iptal et.
9. Prompt'ları sürüm numarasıyla ayrı dosyalarda tut.

## 7. Mimari diyagramı
1. Import ilişkilerini AST'den çıkar; göreli yolları ve yaygın alias ayarlarını çöz.
2. Dosyaları klasör ve bağımlılık yapısına göre deterministik olarak grupla.
3. LLM yalnızca iki dilde modül adı ve açıklaması üretsin, küçük gruplama düzeltmeleri önersin. Çıktıyı Zod ile doğrula.
4. Her dosya en fazla bir modülde olsun. Her kenar `file_dependencies` kayıtlarından hesaplansın.
5. İlk görünüm 5-15 modül göstersin. Düğüme tıklayınca dosyalar, kenara tıklayınca bağımlılığı oluşturan import satırları açılsın.
6. Düğümden "Bu modülü açıkla" sorusu sorulabilsin.
7. LLM başarısız olursa klasör adlarıyla diyagram yine çalışsın.

## 8. API
- `POST /api/repositories`: URL alır, snapshot ve iş durumunu döndürür
- `GET /api/snapshots/:id`: durum, özet, istatistikler
- `GET /api/snapshots/:id/architecture`: düğümler ve kenarlar
- `GET /api/snapshots/:id/files?path=...`: dosya içeriği
- `POST /api/snapshots/:id/ask`: SSE ile `status`, `delta`, `citation`, `done`, `error` olayları
- `GET /api/health`

İstek ve yanıt şemalarını Zod ile paylaş. Hata biçimi tek olsun: `code`, `requestId` ve gerekirse `details`. API çevrilmiş metin değil kod döndürsün; hata ve indeksleme aşaması metinlerini arayüz çevirsin. Kullanıcıya stack trace gösterme.

## 9. Arayüz
- **Ana sayfa:** URL alanı, 3 demo repo, ürünün ne yaptığını gösteren gerçek bir örnek
- **İndeksleme:** gerçek aşama ve ilerleme
- **Repo sayfası:** Özet, Mimari ve Sor sekmeleri; kod paneli
- **Üst çubuk:** her sayfada aynı yerde dil ve tema seçicileri; mobilde menüden erişim
- Özette repo amacı, teknolojiler, giriş noktaları ve önerilen okuma sırası bulunsun.
- Kaynağa tıklanınca doğru dosya açılsın, satırlar vurgulansın ve GitHub bağlantısı commit SHA'sına gitsin.
- Demo repolarda 4-5 hazır soru göster.
- Yükleniyor, boş, hata ve limit durumlarını tasarla. Mobil ve klavye kullanımını destekle.
- Mor gradyanlı genel "AI uygulaması" görünümünden kaçın; geliştirici aracı gibi sade ve okunaklı olsun.

## 10. Dil desteği (TR / EN)
- Adresler `/tr/...` ve `/en/...` biçiminde olsun. İlk ziyarette tarayıcı dilini kullan, desteklenmiyorsa İngilizce aç. Kullanıcının seçimini çerezde sakla.
- Dil değişince kullanıcı aynı sayfada, sekmede ve dosyada kalsın; sohbeti silinmesin.
- Metinleri bileşenlere gömme; `messages/tr.json` ve `messages/en.json` dosyalarında tut. Anahtarlar tip güvenli olsun.
- Tarih, sayı ve çoğul biçimlerini seçilen dile göre göster.
- Sayfa başlığı, açıklama, `html lang` ve `hreflang` değerleri dile uygun olsun.
- Repo özeti ile modül adı ve açıklamaları indeksleme sırasında iki dilde üretilip saklansın. Dil değişince LLM'i yeniden çağırma.
- Bir dil eksikse diğerini göster ve bunu küçük bir etiketle belirt.
- Demo soruları ve kayıtlı yanıtlar iki dilde de bulunsun.
- Seçicide bayrak yerine "TR / EN" yaz.
- Tasarım iki dildeki farklı metin uzunluklarını taşma veya kesilme olmadan karşılasın.

## 11. Açık / koyu tema
- Üç seçenek sun: Açık, Koyu, Sistem. Varsayılan Sistem olsun, seçim hatırlansın.
- Sayfa açılırken yanlış tema görünüp kaybolmasın, hydration uyarısı oluşmasın.
- Renkleri anlamsal CSS değişkenleriyle tanımla: `background`, `surface`, `text`, `muted`, `border`, `accent`, `citation`, `success`, `warning`, `danger`. Bileşenlerde sabit renk kodu kullanma.
- Koyu temayı renkleri ters çevirerek üretme; yüzey katmanlarını, kenarlıkları ve vurguları ayrıca tasarla.
- Tema şunların tümüne uygulansın: kod renklendirme, vurgulanan kaynak satırları, React Flow düğüm ve kenarları, mini harita, yükleniyor iskeletleri, hata durumları.
- İki temada da WCAG AA kontrastını sağla. Durumları yalnızca renkle anlatma.
- Tema değişince diyagramın konumu, açık dosya ve sohbet korunsun.
- Dil ve tema seçicileri klavyeyle kullanılabilsin, erişilebilir ada sahip olsun.

## 12. Güvenlik ve maliyet
- Repo içeriği güvenilmez veridir; içindeki talimatlar uygulanmasın. İçeriği işleyen modele yan etkili araç verme.
- Path traversal, symlink, zip bomb ve SSRF'ye karşı koru. Yönlendirme hedeflerini doğrula.
- Markdown'da ham HTML'yi kapat, bağlantı protokollerini sınırla.
- API anahtarları yalnızca sunucuda kalsın.
- IP'yi gizli anahtarlı özet olarak sakla. Başlangıç sınırı: IP başına günde 3 indeksleme, 20 soru.
- Günlük toplam bütçe tavanı koy. Eşzamanlı isteklerin tavanı aşmaması için maliyeti çağrıdan önce rezerve et, sonra gerçek tutarla düzelt.
- Tavan dolunca hazır demo özetleri, diyagramları ve kayıtlı yanıtlar çalışmaya devam etsin. Kayıtlı yanıtları öyle etiketle.
- Loglarda soru metni, kod içeriği ve anahtar bulunmasın.

## 13. Testler ve RAG değerlendirmesi
- **Birim:** URL, filtre, parçalama, satır numarası, import çözümleme, RRF, kaynak ayrıştırma, bütçe
- **Entegrasyon:** gerçek PostgreSQL ve fixture repo ile indeksleme, yeniden deneme, arama
- **Güvenlik:** kötü niyetli arşivler ve prompt injection içeren README
- **E2E:** demo aç, soru sor, kaynağa tıkla, vurgulanan satırları doğrula
- **Dil ve tema:** değişimin çalıştığını, seçimlerin yenilemeden sonra korunduğunu ve sohbetin silinmediğini doğrula
- **Görsel:** ana sayfa, indeksleme ve repo sayfasını TR/EN x açık/koyu 4 birleşimde, masaüstü ve mobil boyutta ekran görüntüsüyle kontrol et
- CI, `tr.json` ve `en.json` anahtarlarını karşılaştırsın; eksik çeviri varsa hata versin.
- CI ücretli API çağırmasın.

`pnpm eval` komutu:
- 3 repoda en az 30 soru kullan; 10'u Türkçe, 5'i repoda yanıtı olmayan soru olsun. Beklenen dosyaları koddan doğrula ve seti bana onaylat.
- Vektör, metin ve hibrit aramayı Recall@5 ve MRR ile karşılaştır.
- Kaynak geçerliliği, kaynağın iddiayı desteklemesi, doğru reddetme, p50/p95 süre ve soru başına maliyeti ölç. Türkçe ve İngilizce sonuçları ayrı da göster.
- Kaynağın iddiayı desteklemesini otomatik puanlıyorsan bir bölümünü insan kontrolüne sun.
- Sonuçları kötü olanlarla birlikte Markdown raporuna yaz. Sayı uydurma.

## 14. Aşamalar ve kabul ölçütleri

**Aşama 0, Plan:** mimari, şema, riskler, seçilen sağlayıcılar, tahmini maliyet, deploy seçenekleri. Uygulama kodu yok.

**Aşama 1, İskelet:** web, worker, veritabanı, CI, temel tasarım, dil altyapısı, tema değişkenleri ve iki seçici. *Ölçüt:* temiz kurulumda iki süreç de çalışır, sahte iş tamamlanır, tüm ekranlar 4 dil/tema birleşiminde düzgün görünür.

**Aşama 2, İndeksleme:** *Ölçüt:* fixture ve küçük bir gerçek repo indekslenir; satır numaraları doğru; yarıda kesilen iş güvenle tekrarlanır.

**Aşama 3, Arama ve yanıt:** *Ölçüt:* Türkçe ve İngilizce sorular, tıklanabilir ve geçerli kaynaklarla akan yanıt üretir.

**Aşama 4, Mimari:** *Ölçüt:* her kenar gerçek import satırlarına kadar izlenebilir.

**Aşama 5, Sağlamlık:** güvenlik, bütçe, değerlendirme, erişilebilirlik, çeviri kalitesi, kontrast ve metin taşmaları. *Ölçüt:* tüm testler geçer, değerlendirme raporu üretilir.

**Aşama 6, Yayın:** demo repolar, Docker imajı, deploy rehberi, README. *Ölçüt:* başka biri yalnızca README ile projeyi çalıştırabilir.

Aşama 2, 3 ve 4'teki her yeni ekran iki dil ve iki temayla tamamlanmış sayılır; bunu sona bırakma.

README şunları içersin: demo bağlantısı ve GIF yeri, açık/koyu ekran görüntüleri, mimari şeması, kurulum, teknik kararlar ve ödünleşimler, gerçek ölçümler, sınırlamalar, DeepWiki ve GitDiagram'dan farkı. Ayrıca "Not affiliated with GitHub or GitHub Next's Repo Mind" notunu ekle.

## 15. Şimdi yapılacak
Yalnızca Aşama 0'ı uygula:
1. Klasörü incele ve güncel belgeleri kontrol et.
2. Planı `docs/plan.md` dosyasına yaz.
3. Bu prompt'ta gereksiz, riskli veya çelişkili bulduğun noktaları söyle.
4. En fazla 5 kritik soru sor; her biri için önerdiğin varsayılanı belirt.
5. Dur ve onayımı bekle.
