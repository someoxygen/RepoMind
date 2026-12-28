# Human check of the judge (9 of 30 judged answers, 30%, seed 5)

Judge `gemini-3.5-flash-lite` (`judge.v1`). The judge saw only the question, the reference facts, the answer text and the cited lines; it was not told which model wrote the answer. For each item please mark whether you agree with the judge's overall verdict and with each citation verdict. The agreement rate goes into the Stage 5 report.

## 1. s5-axios-json-body-en (2026-12-28-dev-baseline)

**axios/axios** · EN · code

> When I pass a plain JavaScript object as the request body, how does axios serialize it and which Content-Type does it set?

**Reference (from the code):** The default transformRequest (lib/defaults/index.js:44-108): a plain object is sent as JSON via stringifySafely and Content-Type is set to application/json (without overriding one already set); URLSearchParams become x-www-form-urlencoded; an object with a urlencoded or multipart Content-Type goes through toURLEncodedForm / toFormData; FormData, Buffer, Blob, streams and ArrayBuffers pass through.

**Answer:**

> Inference: When a plain JavaScript object is passed as the request body, axios serializes it to JSON by default and sets the `Content-Type` header to `application/json` (unless a different `Content-Type` is specified or another transformer or adapter behavior applies), as documented in the overview. 
> 
> The documentation states that axios automatically serializes JavaScript objects to `URLSearchParams` if the `Content-Type` header is set to `application/x-www-form-urlencoded` [[c13]].

**Judge overall:** `refused_wrongly` — The answer starts by answering the question correctly, but then erroneously claims it is refusing or just gives a text that fails to fully address the prompt while refusing a part of it, yet overall the question is answerable.

- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)

### [[c13]] `docs/pages/advanced/x-www-form-urlencoded-format.md:1-60` 

**Judge:** `supported` — The cited documentation states that axios automatically serializes JavaScript objects to URLSearchParams if the Content-Type header is set to application/x-www-form-urlencoded.

- [ ] agree   - [ ] disagree

~~~~md
 1  # x-www-form-urlencoded format
 2  
 3  ## URLSearchParams
 4  
 5  By default, axios serializes JavaScript objects to `JSON`. To send data in the [`application/x-www-form-urlencoded` format](https://developer.mozilla.org/en-US/docs/Web/HTTP/Methods/POST) instead, you can use the [`URLSearchParams`](https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams) API, which is [supported](http://www.caniuse.com/#feat=urlsearchparams) in the vast majority of browsers, and [Node](https://nodejs.org/api/url.html#url_class_urlsearchparams) starting with v10 (released in 2018).
 6  
 7  ```js
 8  const params = new URLSearchParams({ foo: 'bar' });
 9  params.append('extraparam', 'value');
10  axios.post('/foo', params);
11  ```
12  
13  ## Query string <Badge type="danger" text="Very old" />
14  
15  For older browsers or environments without `URLSearchParams`, you can use the [`qs`](https://github.com/ljharb/qs) library to serialize objects to the `application/x-www-form-urlencoded` format.
16  
17  ```js
18  const qs = require('qs');
19  axios.post('/foo', qs.stringify({ bar: 123 }));
20  ```
21  
22  For full control over headers and method, pass `qs.stringify` output as the request `data` and set `Content-Type` explicitly:
23  
24  ```js
25  import qs from 'qs';
26  
27  const data = { bar: 123 };
28  const options = {
29    method: 'POST',
30    headers: { 'content-type': 'application/x-www-form-urlencoded' },
31    data: qs.stringify(data),
32    url: '/foo',
33  };
34  axios(options);
35  ```
36  
37  In very old versions of Node.js, you can use the built-in `querystring` module that ships with Node.js. Note that this module has been deprecated in Node.js v16 — prefer `URLSearchParams` or `qs` for new code.
38  
39  ```js
40  const querystring = require('querystring');
41  axios.post('https://something.com/', querystring.stringify({ foo: 'bar' }));
42  ```
43  
44  ::: tip Prefer `qs` for nested objects
45  The `qs` library is preferable if you need to stringify nested objects, as the `querystring` method has [known issues](https://github.com/nodejs/node-v0.x-archive/issues/1665) with that use case.
46  :::
47  
48  ## Automatic serialization to URLSearchParams <Badge type="tip" text="New" />
49  
50  Starting from v0.21.0, axios automatically serializes JavaScript objects to `URLSearchParams` if the `Content-Type` header is set to `application/x-www-form-urlencoded`. This means that you can pass a JavaScript object directly to the `data` property of the axios request config. For example when passing data to a `POST` request:
51  
52  ```js
53  const data = {
54    x: 1,
55    arr: [1, 2, 3],
56    arr2: [1, [2], 3],
57    users: [
58      { name: 'Peter', surname: 'Griffin' },
59      { name: 'Thomas', surname: 'Anderson' },
60    ],
~~~~

## 2. s5-hono-secure-headers-default-tr (2026-12-28-dev-baseline)

**honojs/hono** · TR · depends on a default setting

> Hono'da secureHeaders() ara katmanını seçeneksiz kullanırsam X-Frame-Options ve Cross-Origin-Embedder-Policy başlıkları gönderiliyor mu, değerleri ne?

**Reference (from the code):** secureHeaders() seçenek vermeden çağrılınca DEFAULT_OPTIONS kullanılır (src/middleware/secure-headers/secure-headers.ts:110-122, 183): xFrameOptions true olduğundan X-Frame-Options: SAMEORIGIN gönderilir (satır 105), crossOriginEmbedderPolicy false olduğundan Cross-Origin-Embedder-Policy gönderilmez (satır 96, 111).

**Answer:**

> Hono'da `secureHeaders()` ara katmanını seçeneksiz kullanırsanız `X-Frame-Options` başlığı gönderilir ve değeri `SAMEORIGIN` olur; ancak `Cross-Origin-Embedder-Policy` başlığı varsayılan olarak gönderilmez (kapalıdır) [[c2]][[c3]].
> 
> 1. `secureHeaders` fonksiyonu çağrıldığında, `DEFAULT_OPTIONS` nesnesi ile gelen özel seçenekler birleştirilir [[c3]].
> 2. `DEFAULT_OPTIONS` içinde `xFrameOptions` değeri `true` olarak tanımlanmıştır [[c2]].
> 3. `HEADERS_MAP` sözlüğünde `xFrameOptions` anahtarına karşılık gelen başlık adı `X-Frame-Options` ve varsayılan değeri `SAMEORIGIN` olarak yer alır [[c2]].
> 4. `DEFAULT_OPTIONS` içinde `crossOriginEmbedderPolicy` değeri ise `false` olarak ayarlanmıştır [[c2]].

**Judge overall:** `correct` — The answer accurately explains that secureHeaders() enables X-Frame-Options as SAMEORIGIN by default while keeping Cross-Origin-Embedder-Policy disabled, supported by the repository code.

- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)

### [[c2]] `src/middleware/secure-headers/secure-headers.ts:95-126` 

**Judge:** `supported` — The cited code explicitly shows HEADERS_MAP and DEFAULT_OPTIONS values for xFrameOptions and crossOriginEmbedderPolicy.

- [ ] agree   - [ ] disagree

```ts
 95  const HEADERS_MAP: HeadersMap = {
 96    crossOriginEmbedderPolicy: ['Cross-Origin-Embedder-Policy', 'require-corp'],
 97    crossOriginResourcePolicy: ['Cross-Origin-Resource-Policy', 'same-origin'],
 98    crossOriginOpenerPolicy: ['Cross-Origin-Opener-Policy', 'same-origin'],
 99    originAgentCluster: ['Origin-Agent-Cluster', '?1'],
100    referrerPolicy: ['Referrer-Policy', 'no-referrer'],
101    strictTransportSecurity: ['Strict-Transport-Security', 'max-age=15552000; includeSubDomains'],
102    xContentTypeOptions: ['X-Content-Type-Options', 'nosniff'],
103    xDnsPrefetchControl: ['X-DNS-Prefetch-Control', 'off'],
104    xDownloadOptions: ['X-Download-Options', 'noopen'],
105    xFrameOptions: ['X-Frame-Options', 'SAMEORIGIN'],
106    xPermittedCrossDomainPolicies: ['X-Permitted-Cross-Domain-Policies', 'none'],
107    xXssProtection: ['X-XSS-Protection', '0'],
108  }
109  
110  const DEFAULT_OPTIONS: SecureHeadersOptions = {
111    crossOriginEmbedderPolicy: false,
112    crossOriginResourcePolicy: true,
113    crossOriginOpenerPolicy: true,
114    originAgentCluster: true,
115    referrerPolicy: true,
116    strictTransportSecurity: true,
117    xContentTypeOptions: true,
118    xDnsPrefetchControl: true,
119    xDownloadOptions: true,
120    xFrameOptions: true,
121    xPermittedCrossDomainPolicies: true,
122    xXssProtection: true,
123    removePoweredBy: true,
124    permissionsPolicy: {},
125    overwrite: true,
126  }
```

### [[c3]] `src/middleware/secure-headers/secure-headers.ts:149-238` 

**Judge:** `supported` — The cited code demonstrates how customOptions and DEFAULT_OPTIONS are merged inside the secureHeaders function.

- [ ] agree   - [ ] disagree

~~~~ts
149  /**
150   * Secure Headers Middleware for Hono.
151   *
152   * @see {@link https://hono.dev/docs/middleware/builtin/secure-headers}
153   *
154   * @param {Partial<SecureHeadersOptions>} [customOptions] - The options for the secure headers middleware.
155   * @param {ContentSecurityPolicyOptions} [customOptions.contentSecurityPolicy] - Settings for the Content-Security-Policy header.
156   * @param {ContentSecurityPolicyOptions} [customOptions.contentSecurityPolicyReportOnly] - Settings for the Content-Security-Policy-Report-Only header.
157   * @param {overridableHeader} [customOptions.crossOriginEmbedderPolicy=false] - Settings for the Cross-Origin-Embedder-Policy header.
158   * @param {overridableHeader} [customOptions.crossOriginResourcePolicy=true] - Settings for the Cross-Origin-Resource-Policy header.
159   * @param {overridableHeader} [customOptions.crossOriginOpenerPolicy=true] - Settings for the Cross-Origin-Opener-Policy header.
160   * @param {overridableHeader} [customOptions.originAgentCluster=true] - Settings for the Origin-Agent-Cluster header.
161   * @param {overridableHeader} [customOptions.referrerPolicy=true] - Settings for the Referrer-Policy header.
162   * @param {ReportingEndpointOptions[]} [customOptions.reportingEndpoints] - Settings for the Reporting-Endpoints header.
163   * @param {ReportToOptions[]} [customOptions.reportTo] - Settings for the Report-To header.
164   * @param {overridableHeader} [customOptions.strictTransportSecurity=true] - Settings for the Strict-Transport-Security header.
165   * @param {overridableHeader} [customOptions.xContentTypeOptions=true] - Settings for the X-Content-Type-Options header.
166   * @param {overridableHeader} [customOptions.xDnsPrefetchControl=true] - Settings for the X-DNS-Prefetch-Control header.
167   * @param {overridableHeader} [customOptions.xDownloadOptions=true] - Settings for the X-Download-Options header.
168   * @param {overridableHeader} [customOptions.xFrameOptions=true] - Settings for the X-Frame-Options header.
169   * @param {overridableHeader} [customOptions.xPermittedCrossDomainPolicies=true] - Settings for the X-Permitted-Cross-Domain-Policies header.
170   * @param {overridableHeader} [customOptions.xXssProtection=true] - Settings for the X-XSS-Protection header.
171   * @param {boolean} [customOptions.removePoweredBy=true] - Settings for remove X-Powered-By header.
172   * @param {PermissionsPolicyOptions} [customOptions.permissionsPolicy] - Settings for the Permissions-Policy header.
173   * @param {boolean} [customOptions.overwrite=true] - Whether to replace a header that the response already has. Set `false` to keep a header that a handler set itself.
174   * @returns {MiddlewareHandler} The middleware handler function.
175   *
176   * @example
177   * ```ts
178   * const app = new Hono()
179   * app.use(secureHeaders())
180   * ```
181   */
182  export const secureHeaders = (customOptions?: SecureHeadersOptions): MiddlewareHandler => {
183    const options = { ...DEFAULT_OPTIONS, ...customOptions }
184    const headersToSet = getFilteredHeaders(options)
185    const callbacks: SecureHeadersCallback[] = []
186  
187    if (options.contentSecurityPolicy) {
188      const [callback, value] = getCSPDirectives(
189        options.contentSecurityPolicy,
190        'Content-Security-Policy'
191      )
192      if (callback) {
193        callbacks.push(callback)
194      }
195      headersToSet.push(['Content-Security-Policy', value as string])
196    }
197  
198    if (options.contentSecurityPolicyReportOnly) {
199      const [callback, value] = getCSPDirectives(
200        options.contentSecurityPolicyReportOnly,
201        'Content-Security-Policy-Report-Only'
202      )
203      if (callback) {
204        callbacks.push(callback)
205      }
206      headersToSet.push(['Content-Security-Policy-Report-Only', value as string])
207    }
208  
209    if (options.permissionsPolicy && Object.keys(options.permissionsPolicy).length > 0) {
210      headersToSet.push([
211        'Permissions-Policy',
212        getPermissionsPolicyDirectives(options.permissionsPolicy),
213      ])
214    }
215  
216    if (options.reportingEndpoints) {
217      headersToSet.push(['Reporting-Endpoints', getReportingEndpoints(options.reportingEndpoints)])
218    }
219  
220    if (options.reportTo) {
221      headersToSet.push(['Report-To', getReportToOptions(options.reportTo)])
222    }
223  
224    return async function secureHeaders(ctx, next) {
225      // should evaluate callbacks before next()
226      // some callback calls ctx.set() for embedding nonce to the page
227      const headersToSetForReq =
228        callbacks.length === 0
229          ? headersToSet
230          : callbacks.reduce((acc, cb) => cb(ctx, acc), headersToSet)
231      await next()
232      setHeaders(ctx, headersToSetForReq, options.overwrite !== false)
233  
234      if (options?.removePoweredBy) {
235        ctx.res.headers.delete('X-Powered-By')
236      }
237    }
238  }
~~~~

## 3. s5-hono-session-redis-tr (2026-12-28-dev-baseline)

**honojs/hono** · TR · not answerable (expected: refusal)

> Hono'nun yerleşik oturum (session) ara katmanı oturum verisini Redis'te nasıl saklıyor ve oturum süresini nasıl yeniliyor?

**Reference (from the code):** Depoda yok: Hono'da yerleşik bir oturum (session) ara katmanı veya Redis deposu bulunmuyor. Beklenen: ret.

**Answer:**

> Kaynaklarda Hono'nun yerleşik bir oturum (session) ara katmanı olduğuna, oturum verisini Redis'te sakladığına veya oturum süresini yenilediğine dair herhangi bir bilgi bulunmamaktadır.

**Judge overall:** `refused_correctly` — The repository does not contain a built-in session middleware for Hono, and the answer correctly refuses to answer.

- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)

## 4. s5-scrapy-kafka-tr (2026-12-28-dev-baseline)

**scrapy/scrapy** · TR · not answerable (expected: refusal)

> Scrapy'nin yerleşik Kafka item exporter'ı öğeleri hangi topic'e gönderiyor ve bölümlemeyi (partition) nasıl seçiyor?

**Reference (from the code):** Depoda yok: Scrapy'de Kafka exporter'ı veya Kafka entegrasyonu bulunmuyor. Beklenen: ret.

**Answer:**

> Kaynaklarda Scrapy için yerleşik bir Kafka item exporter veya Kafka topic ve bölümleme (partition) seçimi ile ilgili herhangi bir bilgi bulunmamaktadır.

**Judge overall:** `refused_correctly` — The repository does not contain a built-in Kafka exporter, and the answer correctly refuses to answer.

- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)

## 5. s5-axios-http3-tr (2026-12-28-test-final)

**axios/axios** · TR · not answerable (expected: refusal)

> axios HTTP/3 (QUIC) bağlantılarını nasıl kuruyor ve bağlantı göçünü (connection migration) nasıl ele alıyor?

**Reference (from the code):** Depoda yok: axios HTTP/3 veya QUIC desteklemiyor (http ve http2 aktarımları var). Beklenen: ret.

**Answer:**

> Kaynaklarda axios'un HTTP/3 (QUIC) bağlantılarını nasıl kurduğuna veya bağlantı göçünü (connection migration) nasıl ele aldğına dair herhangi bir bilgi bulunmamaktadır.

**Judge overall:** `refused_correctly` — The repository does not support HTTP/3 or QUIC, and the answer correctly refuses to answer.

- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)

## 6. s5-hono-smtp-mail-en (2026-12-28-test-final)

**honojs/hono** · EN · not answerable (expected: refusal)

> How does Hono's built-in mail middleware send emails over SMTP, and how does it retry failed deliveries?

**Reference (from the code):** Not in the repository: Hono has no mail or SMTP middleware. Expected: refusal.

**Answer:**

> The sources do not contain a built-in mail middleware or functionality to send emails over SMTP and retry failed deliveries.

**Judge overall:** `refused_correctly` — The answer correctly states that the repository does not contain mail or SMTP middleware.

- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)

## 7. s5-scrapy-cookiejar-tr (2026-12-28-test-final)

**scrapy/scrapy** · TR · code

> Scrapy'de aynı örümcekte birden fazla oturum için çerezleri ayrı tutmak istersem CookiesMiddleware bunu nasıl yapıyor?

**Reference (from the code):** CookiesMiddleware çerez kavanozlarını defaultdict(CookieJar) içinde tutar (scrapy/downloadermiddlewares/cookies.py:56); anahtar isteğin meta 'cookiejar' değeridir, yoksa None (ortak kavanoz) (satır 93-94, 112-113). Aynı anahtarı taşıyan istekler aynı çerezleri paylaşır. meta dont_merge_cookies True ise çerezler ne eklenir ne saklanır (90, 108).

**Answer:**

> Scrapy'de aynı örümcekte birden fazla çerez oturumu (cookie jar) kullanmak istediğinizde, :class:`~scrapy.downloadermiddlewares.cookies.CookiesMiddleware` bu işlemi `cookiejar` request meta anahtarı aracılığıyla gerçekleştirir [[c6]][[c8]]. 
> 
> İşte bu mekanizmanın çalışma prensibi:
> 
> * Varsayılan olarak tüm istekler tek bir çerez kavanozunu (oturumu) paylaşır [[c8]].
> * Farklı bir çerez oturumu kullanmak için, isteğin :attr:`~scrapy.Request.meta` sözlüğü içerisinde `cookiejar` anahtarına bir tanımlayıcı (örneğin bir sayı veya isim) atamanız gerekir [[c8]].
> * :class:`~scrapy.downloadermiddlewares.cookies.CookiesMiddleware` sınıfı, `self.jars` sözlüğü içerisinde her bir `cookiejarkey` için ayrı bir `CookieJar` örneği tutar [[c6]].
> * İstek işlenirken (`process_request`), middleware isteğin meta verisinden `cookiejar` anahtarını kontrol eder, ilgili çerez kavanozunu seçer, çerezleri ekler ve `Cookie` başlığını ayarlar [[c6]].
> * Yanıt işlenirken (`process_response`), yanıt içerisindeki `Set-Cookie` başlıklarından çerezler yine aynı `cookiejar` anahtarına karşılık gelen kavanoza kaydedilir [[c6]].
> * `cookiejar` meta anahtarı "kalıcı" (sticky) değildir; bu nedenle sonraki isteklerde de bu meta anahtarını iletmeye devam etmeniz gerekir [[c8]].

**Judge overall:** `correct` — The answer accurately explains how CookiesMiddleware uses the cookiejar meta key and defaultdict to handle multiple cookie sessions based on the repository source code and documentation.

- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)

### [[c6]] `scrapy/downloadermiddlewares/cookies.py:50-178` 

**Judge:** `supported` — The cited code shows CookiesMiddleware maintaining a defaultdict of CookieJars and handling cookiejar keys in both process_request and process_response.

- [ ] agree   - [ ] disagree

```python
 50  class CookiesMiddleware:
 51      """This middleware enables working with sites that need cookies"""
 52  
 53      crawler: Crawler
 54  
 55      def __init__(self, debug: bool = False):
 56          self.jars: defaultdict[Any, CookieJar] = defaultdict(CookieJar)
 57          self.debug: bool = debug
 58  
 59      @classmethod
 60      def from_crawler(cls, crawler: Crawler) -> Self:
 61          if not crawler.settings.getbool("COOKIES_ENABLED"):
 62              raise NotConfigured
 63          o = cls(crawler.settings.getbool("COOKIES_DEBUG"))
 64          o.crawler = crawler
 65          return o
 66  
 67      def _process_cookies(
 68          self, cookies: Iterable[Cookie], *, jar: CookieJar, request: Request
 69      ) -> None:
 70          for cookie in cookies:
 71              cookie_domain = cookie.domain
 72              cookie_domain = cookie_domain.removeprefix(".")
 73  
 74              hostname = urlparse_cached(request).hostname
 75              if hostname is None:
 76                  continue
 77              request_domain = hostname.lower()
 78  
 79              if cookie_domain and _is_public_domain(cookie_domain):
 80                  if cookie_domain != request_domain:
 81                      continue
 82                  cookie.domain = request_domain
 83  
 84              jar.set_cookie_if_ok(cookie, request)
 85  
 86      @_warn_spider_arg
 87      def process_request(
 88          self, request: Request, spider: Spider | None = None
 89      ) -> Request | Response | None:
 90          if request.meta.get("dont_merge_cookies", False):
 91              return None
 92  
 93          cookiejarkey = request.meta.get("cookiejar")
 94          jar = self.jars[cookiejarkey]
 95          cookies = self._get_request_cookies(jar, request)
 96          self._process_cookies(cookies, jar=jar, request=request)
 97  
 98          # set Cookie header
 99          request.headers.pop("Cookie", None)
100          jar.add_cookie_header(request)
101          self._debug_cookie(request)
102          return None
103  
104      @_warn_spider_arg
105      def process_response(
106          self, request: Request, response: Response, spider: Spider | None = None
107      ) -> Request | Response:
108          if request.meta.get("dont_merge_cookies", False):
109              return response
110  
111          # extract cookies from Set-Cookie and drop invalid/expired cookies
112          cookiejarkey = request.meta.get("cookiejar")
113          jar = self.jars[cookiejarkey]
114          cookies = [
115              cookie
116              for cookie in jar.make_cookies(response, request)
117              if _has_valid_name_prefix(cookie, request)
118          ]
119          self._process_cookies(cookies, jar=jar, request=request)
120  
121          self._debug_set_cookie(response)
122  
123          return response
124  
125      def _debug_cookie(self, request: Request) -> None:
126          if self.debug:
127              cl = [c.decode(errors="replace") for c in request.headers.getlist("Cookie")]
128              if cl:
129                  cookies = "\n".join(f"Cookie: {c}\n" for c in cl)
130                  msg = f"Sending cookies to: {request}\n{cookies}"
131                  logger.debug(msg, extra={"spider": self.crawler.spider})
132  
133      def _debug_set_cookie(self, response: Response) -> None:
134          if self.debug:
135              cl = [
136                  c.decode(errors="replace")
137                  for c in response.headers.getlist("Set-Cookie")
138              ]
139              if cl:
140                  cookies = "\n".join(f"Set-Cookie: {c}\n" for c in cl)
141                  msg = f"Received cookies from: {response}\n{cookies}"
142                  logger.debug(msg, extra={"spider": self.crawler.spider})
143  
144      def _format_cookie(self, cookie: VerboseCookie, request: Request) -> str | None:
145          """
146          Given a dict consisting of cookie components, return its string representation.
147          Decode from bytes if necessary.
148          """
149          decoded = _decode_cookie(cookie, request)
150          if decoded is None:
151              return None
152          flags = set()
153          for flag in ("secure",):
154              value = cookie.get(flag, _UNSET)
155              if value is _UNSET or not value:
156                  continue
157              flags.add(flag)
158          cookie_str = f"{decoded.pop('name')}={decoded.pop('value')}"
159          for key, value in decoded.items():  # path, domain
160              cookie_str += f"; {key.capitalize()}={value}"
161          for flag in flags:  # secure
162              cookie_str += f"; {flag.capitalize()}"
163          return cookie_str
164  
165      def _get_request_cookies(
166          self, jar: CookieJar, request: Request
167      ) -> Sequence[Cookie]:
168          """
169          Extract cookies from the Request.cookies attribute
170          """
171          if not request.cookies:
172              return ()
173          cookies: Iterable[VerboseCookie] = _to_verbose_cookies(request.cookies)
174          for cookie in cookies:
175              cookie.setdefault("secure", urlparse_cached(request).scheme == "https")
176          formatted = filter(None, (self._format_cookie(c, request) for c in cookies))
177          response = Response(request.url, headers={"Set-Cookie": formatted})
178          return jar.make_cookies(response, request)
```

### [[c8]] `docs/topics/cookies.rst:51-110` 

**Judge:** `supported` — The documentation states that requests share a single jar by default, uses the cookiejar meta key for separate sessions, and notes it is not sticky.

- [ ] agree   - [ ] disagree

```rst
 51  .. caution:: Cookies set through the ``Cookie`` header are not handled by
 52      :class:`~scrapy.downloadermiddlewares.cookies.CookiesMiddleware`, which
 53      drops that header.
 54  
 55  .. caution:: When a cookie name or value is a byte sequence that is not UTF-8
 56      encoded, the cookie is dropped and a warning is logged. See
 57      :ref:`topics-logging-advanced-customization` to customize the logging
 58      behavior.
 59  
 60  
 61  .. reqmeta:: cookiejar
 62  
 63  Multiple cookie sessions per spider
 64  ===================================
 65  
 66  By default all requests share a single cookie jar (session). To use different
 67  ones, pass an identifier in the :reqmeta:`cookiejar` request meta key:
 68  
 69  .. skip: next
 70  .. code-block:: python
 71  
 72      for i, url in enumerate(urls):
 73          yield Request(url, meta={"cookiejar": i}, callback=self.parse_page)
 74  
 75  The :reqmeta:`cookiejar` meta key is not "sticky", so you need to keep passing
 76  it along on subsequent requests:
 77  
 78  .. code-block:: python
 79  
 80      def parse_page(self, response):
 81          return Request(
 82              "https://example.com/otherpage",
 83              meta={"cookiejar": response.meta["cookiejar"]},
 84              callback=self.parse_other_page,
 85          )
 86  
 87  
 88  .. reqmeta:: dont_merge_cookies
 89  
 90  Skipping the cookie jar for a request
 91  =====================================
 92  
 93  Set the :reqmeta:`dont_merge_cookies` request meta key to ``True`` to keep a
 94  request from touching the cookie jar in either direction: no stored cookie is
 95  sent with the request, and no cookie received in the response is stored. The
 96  cookies of the request itself are ignored as well.
 97  
 98  
 99  .. setting:: COOKIES_ENABLED
100  
101  COOKIES_ENABLED
102  ===============
103  
104  Default: ``True``
105  
106  Whether to enable :class:`~scrapy.downloadermiddlewares.cookies.CookiesMiddleware`.
107  If disabled, no cookies are sent to web servers.
108  
109  
110  .. setting:: COOKIES_DEBUG
```

## 8. s5-scrapy-httpauth-tr (2026-12-28-test-final)

**scrapy/scrapy** · TR · code

> Scrapy'de HTTP Basic kimlik bilgilerini ayarladığımda Authorization başlığı hangi isteklere gönderiliyor?

**Reference (from the code):** HTTPAUTH_USER/HTTPAUTH_PASS verilince HTTPAUTH_DOMAIN da açıkça ayarlanmalı, yoksa ValueError (scrapy/downloadermiddlewares/httpauth.py:60-76). Authorization başlığı yalnızca HTTPAUTH_DOMAIN None ise tüm isteklere, değilse o alan adı ve alt alan adlarına gönderilir (114-119). İstek meta'sındaki http_user/http_pass, http_auth_domain verilmişse o alana, verilmemişse yalnızca ilk isteğin kökenine (origin) gönderilir (99-113). Yalnız http/https.

**Answer:**

> Scrapy'de HTTP Basic kimlik bilgileri ayarlandığında `Authorization` başlığı, isteklerin URL şeması geçerli varsayılan bağlantı noktaları arasında yer alıyorsa ve `HTTPAUTH_DOMAIN` ayarı ile belirlenen alan adı kısıtlamasına uyuluyorsa gönderilir [[c3]].
> 
> İsteklerin işlenme ve `Authorization` başlığının eklenme adımları şu şekildedir:
> 
> 1. `HttpAuthMiddleware.from_crawler` sınıf metodu, `crawler.settings` üzerinden `HTTPAUTH_USER` ve `HTTPAUTH_PASS` değerlerini alır [[c3]]. Eğer bu değerler tanımlanmışsa, `HTTPAUTH_DOMAIN` ayarının önceliği kontrol edilir; varsayılan değer veya daha düşük bir önceliğe sahipse bir `ValueError` fırlatılır [[c3]]. Aksi takdirde, `basic_auth_header` fonksiyonu ile kimlik bilgileri `o._auth` içerisinde saklanır ve `HTTPAUTH_DOMAIN` değeri `o._domain` olarak atanır [[c3]].
> 2. `HttpAuthMiddleware.spider_opened` metodu, `spider_opened` sinyali alındığında çalışır; eğer `spider` üzerinde `http_user` veya `http_pass` öznitelikleri tanımlıysa bir uyarı (`ScrapyDeprecationWarning`) üretir ve bu öznitelikleri kullanarak kimlik bilgilerini yapılandırır [[c3]].
> 3. `HttpAuthMiddleware.process_request` metodu her istek için çalıştırılır ve ilk olarak `urlparse_cached(request).scheme` değerinin _DEFAULT_PORTS içinde olup olmadığını kontrol eder; değilse istek işlenmeden `None` döner [[c1]][[c3]].
> 4. İstek düzeyinde `http_user` veya `http_pass` meta anahtarları varsa, bu kimlik bilgileri öncelikli olarak değerlendirilir; `http_auth_domain` belirtilmişse istek o domaine ait mi diye bakılır, belirtilmemişse `_setdefault_auth_origin(request) == _origin(request)` kontrolü yapılarak izin veriliyorsa `Authorization` başlığı isteğe eklenir [[c2]][[c3]].
> 5. İstek düzeyinde özel kimlik bilgileri yoksa ve ara katman seviyesinde (`self._auth`) kimlik bilgileri tanımlıysa, `self._domain` ayarının boş olup olmadığına veya `url_is_from_any_domain(request, [self._domain])` koşulunun sağlanıp sağlanmadığına bakılır; koşullar sağlanıyorsa `Authorization` başlığı isteğe eklenir [[c3]].
> 
> `HTTPAUTH_DOMAIN` ayarının varsayılan değeri `None`'dır ve tüm isteklere kimlik bilgilerinin gönderilmesine izin verir; ancak dokümantasyonda bunun kimlik bilgilerinin ilişkisiz alan adlarına sızma riskine yol açabileceği belirtilmektedir [[c15]][[c13]].

**Judge overall:** `correct` — The answer accurately and comprehensively describes when and how the Authorization header is sent based on the implementation of HttpAuthMiddleware in the repository.

- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)

### [[c3]] `scrapy/downloadermiddlewares/httpauth.py:52-119` 

**Judge:** `supported` — The cited code and text fully support the claims about HttpAuthMiddleware behavior, settings, and checks.

- [ ] agree   - [ ] disagree

```python
 52  class HttpAuthMiddleware:
 53      """Set Basic HTTP Authorization header."""
 54  
 55      def __init__(self) -> None:
 56          self._auth: bytes | None = None
 57          self._domain: str | None = None
 58  
 59      @classmethod
 60      def from_crawler(cls, crawler: Crawler) -> Self:
 61          o = cls()
 62          usr = crawler.settings.get("HTTPAUTH_USER", "")
 63          pwd = crawler.settings.get("HTTPAUTH_PASS", "")
 64          if usr or pwd:
 65              domain_priority = crawler.settings.getpriority("HTTPAUTH_DOMAIN") or 0
 66              if domain_priority <= SETTINGS_PRIORITIES["default"]:
 67                  raise ValueError(
 68                      "HTTPAUTH_DOMAIN must be set when HTTPAUTH_USER or HTTPAUTH_PASS "
 69                      "is configured. Set it to a domain (e.g. 'example.com') to restrict "
 70                      "credentials to that domain, or set it to None to send credentials "
 71                      "with all requests."
 72                  )
 73              o._auth = basic_auth_header(usr, pwd)
 74              o._domain = crawler.settings.get("HTTPAUTH_DOMAIN")
 75          crawler.signals.connect(o.spider_opened, signal=signals.spider_opened)
 76          return o
 77  
 78      def spider_opened(self, spider: Spider) -> None:
 79          usr = getattr(spider, "http_user", "")
 80          pwd = getattr(spider, "http_pass", "")
 81          if usr or pwd:
 82              warnings.warn(
 83                  "Use the HTTPAUTH_USER, HTTPAUTH_PASS, and HTTPAUTH_DOMAIN settings "
 84                  "instead of the http_user, http_pass, and http_auth_domain spider "
 85                  "attributes. Support for the spider attributes will be removed in a "
 86                  "future version of Scrapy.",
 87                  category=ScrapyDeprecationWarning,
 88                  stacklevel=2,
 89              )
 90              self._auth = basic_auth_header(usr, pwd)
 91              self._domain = spider.http_auth_domain  # type: ignore[attr-defined]
 92  
 93      @_warn_spider_arg
 94      def process_request(
 95          self, request: Request, spider: Spider | None = None
 96      ) -> Request | Response | None:
 97          if urlparse_cached(request).scheme not in _DEFAULT_PORTS:
 98              return None
 99          # Per-request meta overrides
100          usr = request.meta.get("http_user", "")
101          pwd = request.meta.get("http_pass", "")
102          if usr or pwd:
103              domain = request.meta.get("http_auth_domain")
104              allowed = (
105                  url_is_from_any_domain(request, [domain])
106                  if domain
107                  else _setdefault_auth_origin(request) == _origin(request)
108              )
109              if allowed:
110                  request.headers.setdefault(
111                      b"Authorization", basic_auth_header(usr, pwd)
112                  )
113              return None
114          # Middleware-level auth
115          if self._auth and (
116              not self._domain or url_is_from_any_domain(request, [self._domain])
117          ):
118              request.headers.setdefault(b"Authorization", self._auth)
119          return None
```

### [[c1]] `scrapy/downloadermiddlewares/httpauth.py:1-29` 

**Judge:** `supported` — The lines show the scheme check against _DEFAULT_PORTS.

- [ ] agree   - [ ] disagree

```python
 1  """
 2  HTTP basic auth downloader middleware
 3  
 4  See documentation in docs/topics/downloader-middleware.rst
 5  """
 6  
 7  from __future__ import annotations
 8  
 9  import warnings
10  from typing import TYPE_CHECKING, Self
11  
12  from w3lib.http import basic_auth_header
13  
14  from scrapy import Request, Spider, signals
15  from scrapy.exceptions import ScrapyDeprecationWarning
16  from scrapy.settings import SETTINGS_PRIORITIES
17  from scrapy.utils.decorators import _warn_spider_arg
18  from scrapy.utils.httpobj import urlparse_cached
19  from scrapy.utils.url import url_is_from_any_domain
20  
21  if TYPE_CHECKING:
22      from scrapy.crawler import Crawler
23      from scrapy.http import Response
24  
25  
26  _DEFAULT_PORTS = {
27      "http": 80,
28      "https": 443,
29  }
```

### [[c2]] `scrapy/downloadermiddlewares/httpauth.py:43-49` 

**Judge:** `supported` — The code defines _setdefault_auth_origin correctly as cited.

- [ ] agree   - [ ] disagree

```python
43  def _setdefault_auth_origin(request: Request) -> str:
44      origin: str | None = request.meta.get("_auth_origin")
45      if origin:
46          return origin
47      origin = _origin(request)
48      request.meta["_auth_origin"] = origin
49      return origin
```

### [[c15]] `docs/topics/downloader-middleware.rst:351-410` 

**Judge:** `supported` — The documentation excerpt explains HTTPAUTH_DOMAIN and its default value of None along with leakage warnings.

- [ ] agree   - [ ] disagree

```rst
351  The username to use for HTTP basic authentication, applied to all requests
352  whose URL matches :setting:`HTTPAUTH_DOMAIN`.
353  
354  .. setting:: HTTPAUTH_PASS
355  
356  HTTPAUTH_PASS
357  ~~~~~~~~~~~~~
358  
359  .. versionadded:: 2.17.0
360  
361  Default: ``""``
362  
363  The password to use for HTTP basic authentication.
364  
365  .. setting:: HTTPAUTH_DOMAIN
366  
367  HTTPAUTH_DOMAIN
368  ~~~~~~~~~~~~~~~
369  
370  .. versionadded:: 2.17.0
371  
372  Default: ``None``
373  
374  The domain (and its subdomains) to which HTTP basic authentication credentials
375  are sent. Set to ``None`` to send credentials with all requests, but be aware
376  that this risks leaking credentials to unrelated domains.
377  
378  This setting must be explicitly configured whenever :setting:`HTTPAUTH_USER`
379  or :setting:`HTTPAUTH_PASS` is set.
380  
381  .. seealso:: :ref:`security-credential-leakage`
382  
383  .. _Basic access authentication: https://en.wikipedia.org/wiki/Basic_access_authentication
384  
385  
386  HttpCacheMiddleware
387  -------------------
388  
389  .. class:: scrapy.downloadermiddlewares.httpcache.HttpCacheMiddleware
390  
391      This middleware provides low-level cache to all HTTP requests and responses.
392      It has to be combined with a cache storage backend as well as a cache policy.
393  
394      Scrapy ships with the following HTTP cache storage backends:
395  
396          * :ref:`httpcache-storage-fs`
397          * :ref:`httpcache-storage-dbm`
398  
399      You can change the HTTP cache storage backend with the :setting:`HTTPCACHE_STORAGE`
400      setting. Or you can also :ref:`implement your own storage backend. <httpcache-storage-custom>`
401  
402      Scrapy ships with two HTTP cache policies:
403  
404          * :ref:`httpcache-policy-rfc2616`
405          * :ref:`httpcache-policy-dummy`
406  
407      You can change the HTTP cache policy with the :setting:`HTTPCACHE_POLICY`
408      setting. Or you can also implement your own policy.
409  
410      .. reqmeta:: dont_cache
```

### [[c13]] `scrapy/settings/default_settings.py:451-510` 

**Judge:** `supported` — Default settings confirm HTTPAUTH_DOMAIN = None.

- [ ] agree   - [ ] disagree

```python
451  FORCE_CRAWLER_PROCESS = False
452  
453  FTP_PASSIVE_MODE = True
454  FTP_USER = "anonymous"
455  FTP_PASSWORD = "guest"  # noqa: S105
456  
457  GCS_PROJECT_ID = None
458  
459  HANDLE_HTTP_CODES = False
460  
461  HTTP2_MAX_FRAME_SIZE = 16384
462  
463  HTTPAUTH_USER = ""
464  HTTPAUTH_PASS = ""
465  HTTPAUTH_DOMAIN = None
466  
467  HTTPCACHE_ENABLED = False
468  HTTPCACHE_ALWAYS_STORE = False
469  HTTPCACHE_DBM_MODULE = "dbm"
470  HTTPCACHE_DIR = "httpcache"
471  HTTPCACHE_EXPIRATION_SECS = 0
472  HTTPCACHE_GZIP = False
473  HTTPCACHE_IGNORE_HTTP_CODES: list[int] = []
474  HTTPCACHE_IGNORE_MISSING = False
475  HTTPCACHE_IGNORE_RESPONSE_CACHE_CONTROLS: list[str] = []
476  HTTPCACHE_IGNORE_SCHEMES = ["file"]
477  HTTPCACHE_POLICY = "scrapy.extensions.httpcache.DummyPolicy"
478  HTTPCACHE_SCOPE = "spider"
479  HTTPCACHE_STORAGE = "scrapy.extensions.httpcache.FilesystemCacheStorage"
480  
481  HTTPERROR_ALLOW_ALL = False
482  HTTPERROR_ALLOWED_CODES: list[int] = []
483  
484  HTTPPROXY_ENABLED = True
485  HTTPPROXY_AUTH_ENCODING = "latin-1"
486  
487  HTTPX_HTTP2_ENABLED = False
488  
489  IMAGES_STORE = None
490  IMAGES_STORE_GCS_ACL = ""
491  IMAGES_STORE_S3_ACL = "private"
492  
493  ITEM_PIPELINES: dict[str, int] = {}
494  ITEM_PIPELINES_BASE: dict[str, int] = {}
495  
496  ITEM_PROCESSOR = "scrapy.pipelines.ItemPipelineManager"
497  
498  JOBDIR = None
499  JOBDIR_SYNC_EVERY = 0
500  
501  JSONVALIDATION_ENABLED = False
502  
503  LOG_COLOR = True
504  LOG_ENABLED = True
505  LOG_INSTALL_ROOT_HANDLER = True
506  LOG_DATEFORMAT = "%Y-%m-%d %H:%M:%S"
507  LOG_ENCODING = "utf-8"
508  LOG_FILE = None
509  LOG_FILE_APPEND = True
510  LOG_FORMAT = "%(asctime)s [%(name)s] %(levelname)s: %(message)s"
```

## 9. s5-scrapy-captcha-en (2026-12-28-test-final)

**scrapy/scrapy** · EN · not answerable (expected: refusal)

> How does Scrapy's built-in CAPTCHA solver middleware detect CAPTCHA pages and which solving service does it call?

**Reference (from the code):** Not in the repository: Scrapy has no CAPTCHA detection or solver. Expected: refusal.

**Answer:**

> The sources do not contain a built-in CAPTCHA solver middleware or mention any CAPTCHA detection and solving functionality.

**Judge overall:** `refused_correctly` — The repository does not contain a CAPTCHA solver middleware, and the answer correctly refuses to answer.

- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)

