# Kayıtlı yanıtlar (Aşama 5)

Canlı yanıt kapalıyken (günlük kota dolduğunda veya canlı sorunun kapalı olduğu bölgelerde) gösterilecek yanıtlar. Her demo repo için 4 soru, TR ve EN.

- **Model yanıtı**: üretim yolu (`answer.v3`, aynı arama ve bağlam, model `gemini-3.5-flash-lite` sabit). Ham denemeler: `evals/saved/drafts.jsonl` (üzerine yazılmaz). TR ve EN ayrı üretildi; atıflar tek listede birleştirildi, işaretler yeniden numaralandı.
- **Hazırlanmış ve gözden geçirilmiş yanıt**: incelemeden sonra atıf yapılan koddan elle yazıldı (`evals/saved/reviewed.json`); arayüzde bu etiketle gösterilir, model çıktısı gibi gösterilmez.
- Birleşik veri: `evals/saved/answers.json`. Her atıf snapshot'ta tam bu satırlarla bir parçaya karşılık gelir (denetlendi); "Sembol denetimi" atıflı cümlelerdeki kod adlarının atıf yapılan kodda geçip geçmediğini gösterir.
- `demo_questions` tablosuna yazılmadı; yayım Aşama 6'da `demo:publish` ile.

## axios/axios @ `336118113ba9`

### axios-adapters

**Kaynak:** model yanıtı (`gemini-3.5-flash-lite`) · **Durum:** onaylandı (2026-12-28)

**TR:** axios isteği gönderirken XHR, fetch ve Node http adaptörlerinden hangisini nasıl seçiyor?

Axios, istek gönderirken adaptörleri `getAdapter` fonksiyonu aracılığıyla seçer ve ortamın desteklediği öncelikli sıralamaya göre çözümler [[c1]][[c2]].

Adım adım akış şu şekildedir:

1. `getAdapter` fonksiyonu, `adapters` parametresini bir diziye dönüştürür ve eşleşen adaptörleri sırayla değerlendirir [[c1]]. Varsayılan olarak axios, `['xhr', 'http', 'fetch']` sıralamasını kullanır ve ortam tarafından desteklenen ilk adaptörü seçer [[c2]].
2. Eğer adaptör bir fonksiyon değilse ve `knownAdapters` nesnesinde kayıtlı bir isimse (`'xhr'`, `'http'` veya `'fetch'`), ilgili adaptör nesnesi veya fonksiyonu bu listeden alınır [[c3]][[c1]].
3. `knownAdapters` nesnesinde `xhr` için `xhrAdapter`, `http` için `httpAdapter`, `fetch` için ise `fetchAdapter.get` tanımlıdır [[c3]].
4. Sıradaki adaptörün desteklenip desteklenmediği kontrol edilir; eğer adaptör uygunsa döngüden çıkılır ve bu adaptör döndürülür [[c1]].
5. Eğer uygun hiçbir adaptör bulunamazsa, `getAdapter` fonksiyonu `AxiosError.ERR_NOT_SUPPORT` koduna sahip bir `AxiosError` fırlatır [[c1]].

**EN:** How does axios choose between the XHR, fetch and Node http adapters when it sends a request?

Axios chooses an adapter by iterating through an ordered priority list of adapters (`['xhr', 'http', 'fetch']` by default) via `getAdapter` and selecting the first one supported by the environment [[c1]][[c2]].

1. The request configuration's `adapter` option (or the default priority list) is passed to `getAdapter(adapters, config)` [[c1]][[c2]].
2. `getAdapter` ensures `adapters` is treated as an array and iterates over each item in a `for` loop [[c1]].
3. For each entry, if it is not already a resolved handle, it retrieves the adapter from `knownAdapters` using the lowercased adapter name (`'xhr'`, `'http'`, or `'fetch'`), throwing an `AxiosError` with message `Unknown adapter '<id>'` if it is undefined [[c3]][[c1]].
4. It checks whether the adapter is supported and available using `utils.isFunction(adapter) || (adapter = adapter.get(config))` [[c1]]. For example, the built-in `fetch` adapter defines a `get` method that resolves the fetch implementation [[c3]], while `xhr` and `http` evaluate to functions (or `false` when unsupported, such as `xhr` in Node.js) [[c4]].
5. Once a supported adapter is found, the loop breaks and returns that adapter function [[c1]]. If no suitable adapter is available after checking the list, it throws an `AxiosError` indicating that no suitable adapter could dispatch the request [[c1]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `lib/adapters/adapters.js:55-115` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/adapters/adapters.js#L55-L115))

```js
  55  /**
  56   * Get the first suitable adapter from the provided list.
  57   * Tries each adapter in order until a supported one is found.
  58   * Throws an AxiosError if no adapter is suitable.
  59   *
  60   * @param {Array<string|Function>|string|Function} adapters - Adapter(s) by name or function.
  61   * @param {Object} config - Axios request configuration
  62   * @throws {AxiosError} If no suitable adapter is available
  63   * @returns {Function} The resolved adapter function
  64   */
  65  function getAdapter(adapters, config) {
  66    adapters = utils.isArray(adapters) ? adapters : [adapters];
  67  
  68    const { length } = adapters;
  69    let nameOrAdapter;
  70    let adapter;
  71  
  72    const rejectedReasons = {};
  73  
  74    for (let i = 0; i < length; i++) {
  75      nameOrAdapter = adapters[i];
  76      let id;
  77  
  78      adapter = nameOrAdapter;
  79  
  80      if (!isResolvedHandle(nameOrAdapter)) {
  81        adapter = knownAdapters[(id = String(nameOrAdapter)).toLowerCase()];
  82  
  83        if (adapter === undefined) {
  84          throw new AxiosError(`Unknown adapter '${id}'`);
  85        }
  86      }
  87  
  88      if (adapter && (utils.isFunction(adapter) || (adapter = adapter.get(config)))) {
  89        break;
  90      }
  91  
  92      rejectedReasons[id || '#' + i] = adapter;
  93    }
  94  
  95    if (!adapter) {
  96      const reasons = Object.entries(rejectedReasons).map(
  97        ([id, state]) =>
  98          `adapter ${id} ` +
  99          (state === false ? 'is not supported by the environment' : 'is not available in the build')
 100      );
 101  
 102      let s = length
 103        ? reasons.length > 1
 104          ? 'since :\n' + reasons.map(renderReason).join('\n')
 105          : ' ' + renderReason(reasons[0])
 106        : 'as no adapter specified';
 107  
 108      throw new AxiosError(
 109        `There is no suitable adapter to dispatch the request ` + s,
 110        AxiosError.ERR_NOT_SUPPORT
 111      );
 112    }
 113  
 114    return adapter;
 115  }
```

**c2** `docs/pages/advanced/adapters.md:1-60` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/docs/pages/advanced/adapters.md#L1-L60))

```md
   1  # Adapters
   2  
   3  Adapters allow you to customize the way axios handles the request data. By default, axios uses an ordered priority list of `['xhr', 'http', 'fetch']` and selects the first adapter that is supported by the current environment. In practice this means `xhr` is used in browsers, `http` in Node.js, and `fetch` in environments where neither is available (such as Cloudflare Workers or Deno).
   4  
   5  Writing your own adapter lets you fully control how axios makes a request and processes the response — useful for testing, custom transports, or non-standard environments.
   6  
   7  ## Built-in adapters
   8  
   9  You can select a built-in adapter by name using the `adapter` config option:
  10  
  11  ```js
  12  // Use the fetch adapter
  13  const instance = axios.create({ adapter: "fetch" });
  14  
  15  // Use the XHR adapter (browser default)
  16  const instance = axios.create({ adapter: "xhr" });
  17  
  18  // Use the HTTP adapter (Node.js default)
  19  const instance = axios.create({ adapter: "http" });
  20  ```
  21  
  22  You can also pass an array of adapter names. axios will use the first one supported by the current environment:
  23  
  24  ```js
  25  const instance = axios.create({ adapter: ["fetch", "xhr", "http"] });
  26  ```
  27  
  28  For more details on the `fetch` adapter, see the [Fetch adapter](/pages/advanced/fetch-adapter) page.
  29  
  30  ## Creating a custom adapter
  31  
  32  To create a custom adapter, write a function that accepts a `config` object and returns a Promise that resolves to a valid axios response object.
  33  
  34  ```js
  35  import axios from "axios";
  36  import { settle } from "axios/unsafe/core/settle.js";
  37  
  38  function myAdapter(config) {
  39    /**
  40     * At this point:
  41     * - config has been merged with defaults
  42     * - request transformers have run
  43     * - request interceptors have run
  44     *
  45     * The adapter is now responsible for making the request
  46     * and returning a valid response object.
  47     */
  48  
  49    return new Promise((resolve, reject) => {
  50      // Perform your custom request logic here.
  51      // This example uses the native fetch API as a starting point.
  52      fetch(config.url, {
  53        method: config.method?.toUpperCase() ?? "GET",
  54        headers: config.headers?.toJSON() ?? {},
  55        body: config.data,
  56        signal: config.signal,
  57      })
  58        .then(async (fetchResponse) => {
  59          const responseData = await fetchResponse.text();
  60  
```

**c3** `lib/adapters/adapters.js:1-36` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/adapters/adapters.js#L1-L36))

```js
   1  import utils from '../utils.js';
   2  import httpAdapter from './http.js';
   3  import xhrAdapter from './xhr.js';
   4  import * as fetchAdapter from './fetch.js';
   5  import AxiosError from '../core/AxiosError.js';
   6  
   7  /**
   8   * Known adapters mapping.
   9   * Provides environment-specific adapters for Axios:
  10   * - `http` for Node.js
  11   * - `xhr` for browsers
  12   * - `fetch` for fetch API-based requests
  13   *
  14   * @type {Object<string, Function|Object>}
  15   */
  16  const knownAdapters = {
  17    http: httpAdapter,
  18    xhr: xhrAdapter,
  19    fetch: {
  20      get: fetchAdapter.getFetch,
  21    },
  22  };
  23  
  24  // Assign adapter names for easier debugging and identification
  25  utils.forEach(knownAdapters, (fn, value) => {
  26    if (fn) {
  27      try {
  28        // Null-proto descriptors so a polluted Object.prototype.get cannot turn
  29        // these data descriptors into accessor descriptors on the way in.
  30        Object.defineProperty(fn, 'name', { __proto__: null, value });
  31      } catch (e) {
  32        // eslint-disable-next-line no-empty
  33      }
  34      Object.defineProperty(fn, 'adapterName', { __proto__: null, value });
  35    }
  36  });
```

**c4** `lib/adapters/xhr.js:1-60` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/adapters/xhr.js#L1-L60))

```js
   1  import utils from '../utils.js';
   2  import settle from '../core/settle.js';
   3  import transitionalDefaults from '../defaults/transitional.js';
   4  import AxiosError from '../core/AxiosError.js';
   5  import CanceledError from '../cancel/CanceledError.js';
   6  import normalizeURLForProtocolCheck from '../helpers/normalizeURLForProtocolCheck.js';
   7  import parseProtocol from '../helpers/parseProtocol.js';
   8  import platform from '../platform/index.js';
   9  import AxiosHeaders from '../core/AxiosHeaders.js';
  10  import cookies from '../helpers/cookies.js';
  11  import { progressEventReducer } from '../helpers/progressEventReducer.js';
  12  import resolveConfig from '../helpers/resolveConfig.js';
  13  import { toByteStringHeaderObject } from '../helpers/sanitizeHeaderValue.js';
  14  
  15  const isXHRAdapterSupported = typeof XMLHttpRequest !== 'undefined';
  16  
  17  export default isXHRAdapterSupported &&
  18    function (config) {
  19      return new Promise(function dispatchXhrRequest(resolve, reject) {
  20        let useAsyncXsrf;
  21        try {
  22          const store =
  23            platform.hasStandardBrowserEnv && typeof window !== 'undefined' && window.cookieStore;
  24          useAsyncXsrf = store && utils.isFunction(store.get);
  25        } catch (e) {
  26          // A restricted Cookie Store getter must retain the synchronous fallback.
  27        }
  28        let xsrfCookieName;
  29        const _config = resolveConfig(
  30          config,
  31          useAsyncXsrf
  32            ? (name) => {
  33                xsrfCookieName = name;
  34                return null;
  35              }
  36            : undefined
  37        );
  38        let requestData = _config.data;
  39        const requestHeaders = AxiosHeaders.from(_config.headers).normalize();
  40        let { responseType, onUploadProgress, onDownloadProgress } = _config;
  41        let onCanceled;
  42        let timeoutId;
  43        let uploadThrottled, downloadThrottled;
  44        let flushUpload, flushDownload, flushDownloadWithEvent;
  45  
  46        function done() {
  47          clearTimeout(timeoutId);
  48          // A final progress callback must not prevent the remaining cleanup.
  49          // Report errors asynchronously, as onloadend and the throttle timer do.
  50          try {
  51            flushUpload && flushUpload(); // flush events
  52          } catch (err) {
  53            setTimeout(() => {
  54              throw err;
  55            });
  56          }
  57          try {
  58            flushDownload && flushDownload(); // flush events
  59          } catch (err) {
  60            setTimeout(() => {
```

</details>

### axios-interceptors

**Kaynak:** Hazırlanmış ve gözden geçirilmiş yanıt · **Durum:** onaylandı (2027-01-01)

> Gözden geçirme: TR typo fixed ('sondan ekneye'); EN step 2: the setting is read from the request's config.transitional, not from the interceptor. Test and README citations dropped.

**TR:** axios'ta istek ve yanıt interceptor'ları hangi sırayla çalışıyor?

axios, istek interceptor'larını varsayılan olarak eklenme sırasının tersine çalıştırır (en son eklenen ilk çalışır); yanıt interceptor'ları ise eklendikleri sırayla çalışır [[c1]][[c2]].

1. `Axios.prototype._request` içinde `this.interceptors.request` içindeki interceptor'lar sırayla ele alınır; `runWhen(config)` fonksiyonu `false` döndüren interceptor atlanır [[c1]].
2. Sırayı `legacyInterceptorReqResOrdering` belirler. `_request` bu değeri isteğin birleştirilmiş ayarlarından (`config.transitional`) okur; orada yoksa `lib/defaults/transitional.js` içindeki varsayılanlar kullanılır ve değer orada `true` [[c1]][[c3]].
3. Değer `true` iken her istek interceptor'ı `requestInterceptorChain` dizisinin başına `unshift` ile eklenir, yani en son eklenen ilk çalışır; `false` iken `push` ile eklenir ve eklenme sırasıyla çalışırlar [[c1]].
4. Yanıt interceptor'ları (`this.interceptors.response`) her zaman `push` ile eklenir, bu yüzden eklenme sırasıyla çalışırlar [[c1]].
5. Zincir istek interceptor'ları → `dispatchRequest` → yanıt interceptor'ları şeklinde kurulur ve promise zinciri olarak çalışır; tüm istek interceptor'ları `synchronous` işaretliyse istek interceptor'ları önce eşzamanlı olarak çalıştırılır [[c1]].

**EN:** In what order do axios request and response interceptors run?

By default request interceptors run in the reverse order of registration (the last one added runs first), while response interceptors run in the order they were added [[c1]][[c2]].

1. In `Axios.prototype._request`, axios goes through the interceptors in `this.interceptors.request`; an interceptor whose `runWhen(config)` returns `false` is skipped [[c1]].
2. The order depends on `legacyInterceptorReqResOrdering`, which `_request` reads from the request's merged config (`config.transitional`), falling back to the defaults in `lib/defaults/transitional.js`, where it is `true` [[c1]][[c3]].
3. With `true`, each request interceptor is put at the front of `requestInterceptorChain` with `unshift`, so the last one added runs first; with `false`, it is added with `push` and they run in the order they were added [[c1]].
4. Response interceptors from `this.interceptors.response` are always added with `push`, so they run in the order they were added [[c1]].
5. The chain is request interceptors → `dispatchRequest` → response interceptors, run as a promise chain; when every request interceptor is marked `synchronous`, the request interceptors are run synchronously first [[c1]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `lib/core/Axios.js:228-287` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L228-L287))

```js
 228      const requestInterceptorChain = [];
 229      let synchronousRequestInterceptors = true;
 230      this.interceptors.request.forEach(function unshiftRequestInterceptors(interceptor) {
 231        if (typeof interceptor.runWhen === 'function' && interceptor.runWhen(config) === false) {
 232          return;
 233        }
 234  
 235        synchronousRequestInterceptors = synchronousRequestInterceptors && interceptor.synchronous;
 236  
 237        const transitional = config.transitional || transitionalDefaults;
 238        const legacyInterceptorReqResOrdering =
 239          transitional && transitional.legacyInterceptorReqResOrdering;
 240  
 241        if (legacyInterceptorReqResOrdering) {
 242          requestInterceptorChain.unshift(interceptor.fulfilled, interceptor.rejected);
 243        } else {
 244          requestInterceptorChain.push(interceptor.fulfilled, interceptor.rejected);
 245        }
 246      });
 247  
 248      const responseInterceptorChain = [];
 249      this.interceptors.response.forEach(function pushResponseInterceptors(interceptor) {
 250        responseInterceptorChain.push(interceptor.fulfilled, interceptor.rejected);
 251      });
 252  
 253      let promise;
 254      let i = 0;
 255      let len;
 256  
 257      if (!synchronousRequestInterceptors) {
 258        const chain = [dispatchRequest.bind(this), undefined];
 259        chain.unshift(...requestInterceptorChain);
 260        chain.push(...responseInterceptorChain);
 261        len = chain.length;
 262  
 263        promise = Promise.resolve(config);
 264  
 265        while (i < len) {
 266          promise = promise.then(chain[i++], chain[i++]);
 267        }
 268  
 269        return promise;
 270      }
 271  
 272      len = requestInterceptorChain.length;
 273  
 274      let newConfig = config;
 275  
 276      while (i < len) {
 277        const onFulfilled = requestInterceptorChain[i++];
 278        const onRejected = requestInterceptorChain[i++];
 279        try {
 280          newConfig = onFulfilled ? onFulfilled(newConfig) : newConfig;
 281        } catch (error) {
 282          if (!onRejected) {
 283            promise = Promise.reject(error);
 284            break;
 285          }
 286  
 287          try {
```

**c2** `docs/pages/advanced/interceptors.md:201-245` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/docs/pages/advanced/interceptors.md#L201-L245))

```md
 201  
 202  The following example shows the full execution order for three request interceptors and three response interceptors:
 203  
 204  ```js
 205  const instance = axios.create();
 206  
 207  const interceptor = (id) => (base) => {
 208    console.log(id);
 209    return base;
 210  };
 211  
 212  instance.interceptors.request.use(interceptor("Request Interceptor 1"));
 213  instance.interceptors.request.use(interceptor("Request Interceptor 2"));
 214  instance.interceptors.request.use(interceptor("Request Interceptor 3"));
 215  instance.interceptors.response.use(interceptor("Response Interceptor 1"));
 216  instance.interceptors.response.use(interceptor("Response Interceptor 2"));
 217  instance.interceptors.response.use(interceptor("Response Interceptor 3"));
 218  
 219  // Console output:
 220  // Request Interceptor 3
 221  // Request Interceptor 2
 222  // Request Interceptor 1
 223  // [HTTP request is made]
 224  // Response Interceptor 1
 225  // Response Interceptor 2
 226  // Response Interceptor 3
 227  ```
 228  
 229  ## Multiple interceptors
 230  
 231  You may add multiple interceptors to the same request or response. The following will hold true for multiple interceptors in the same chain in the order below:
 232  
 233  - Each interceptor is executed
 234  - Request interceptors are executed in reverse order (LIFO).
 235  - Response interceptors are executed in the order they were added (FIFO).
 236  - only the last interceptor's result is returned
 237  - every interceptor receives the result of its predecessor
 238  - when the fulfilment-interceptor throws
 239    - the following fulfilment-interceptor is not called
 240    - the following rejection-interceptor is called
 241    - once caught, another following fulfil-interceptor is called again (just like in a promise chain).
 242  
 243  ::: tip
 244  To gain an in-depth understanding of how interceptors work, you can read the test cases over [here](https://github.com/axios/axios/blob/v1.x/tests/browser/interceptors.browser.test.js).
 245  :::
```

**c3** `lib/defaults/transitional.js:1-11` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/defaults/transitional.js#L1-L11))

```js
   1  'use strict';
   2  
   3  export default {
   4    silentJSONParsing: true,
   5    forcedJSONParsing: true,
   6    clarifyTimeoutError: false,
   7    legacyInterceptorReqResOrdering: true,
   8    advertiseZstdAcceptEncoding: false,
   9    validateStatusUndefinedResolves: true,
  10    encodeBasicAuthUsername: false,
  11  };
```

</details>

### axios-merge-config

**Kaynak:** Hazırlanmış ve gözden geçirilmiş yanıt · **Durum:** onaylandı (2027-01-01)

> Gözden geçirme: TR rewritten from the code like EN; both now explain that data comes only from the request, how headers are merged and the priority rule for the other fields. axios.create() is cited (lib/axios.js: create() merges the instance config into the defaults with mergeConfig). 2027-01-01 review: step 6 now gives the mergeDirectKeys exception: an explicit validateStatus: undefined is written by default and not written when transitional.validateStatusUndefinedResolves is false (c11, c12).

**TR:** axios örnek (instance) varsayılanlarını istek başına verilen ayarlarla nasıl birleştiriyor?

axios, örneğin varsayılanlarını (`this.defaults`, ör. `axios.create()` ile verilenler) tek bir isteğin ayarlarıyla `Axios.prototype._request` içinde `mergeConfig` üzerinden birleştirir; öncelik isteğin ayarlarındadır [[c1]][[c10]].

1. `_request`, `axios(url, config)` kısa yazımında `mergeConfigWithUrl(this.defaults, config, url)`, diğer durumlarda `mergeConfig(this.defaults, config)` çağırır. İkisi de `mergeConfigs` fonksiyonunu varsayılanlar `config1`, isteğin ayarları `config2` olacak şekilde çalıştırır [[c1]][[c2]].
2. `mergeConfigs`, iki nesnenin kendi anahtarlarını prototipsiz yeni bir nesnede toplar ve her anahtar için `mergeMap` tablosundan bir birleştirme kuralı seçer; tabloda olmayan anahtarlar `mergeDeepProperties` ile derinlemesine birleştirilir [[c2]][[c3]][[c7]].
3. **`data`** (`url` ve `method` gibi) `valueFromConfig2` kullanır: yalnızca isteğin ayarlarından alınır, varsayılanlardan asla gelmez [[c3]][[c4]].
4. **`headers`** `mergeHeaders` ile birleştirilir: varsayılan ve isteğe ait başlık nesneleri derinlemesine birleştirilir, adlar büyük/küçük harf ayrımı olmadan karşılaştırılır ve istekte verilen başlık kazanır [[c3]][[c6]]. `_request` daha sonra varsayılanların `common` ve metoda özel bölümlerini (ör. `headers.get`) isteğin başlıklarına düzleştirir [[c9]].
5. **Diğer alanlar** (`baseURL`, `timeout`, `adapter`, `responseType`, `withCredentials` gibi) `defaultToConfig2` kullanır: istekte tanımlıysa isteğin değeri, değilse varsayılan değer [[c3]][[c5]]. `params` iç içe birleştirilir (`mergeParams`); `validateStatus` ise `mergeDirectKeys` kullanır: isteğin ayarlarında bu anahtar varsa, değeri `null` olsa bile o kazanır [[c3]][[c8]].
6. Sonucu `undefined` olan değerler birleştirilmiş ayarlara yazılmaz; tek istisna `mergeDirectKeys` ile birleştirilen anahtarlardır [[c2]][[c8]]. Bu yüzden istekte açıkça verilen `validateStatus: undefined` varsayılan olarak `undefined` değeriyle yazılır (varsayılanlarda `transitional.validateStatusUndefinedResolves` `true`) [[c2]][[c12]]. Bu seçenek `false` ise (önce isteğin, sonra varsayılanların `transitional` ayarından okunur) yazılmaz: varsayılan `validateStatus` korunur, varsayılan yoksa anahtar silinir [[c2]][[c11]].

**EN:** How does axios merge instance defaults with the config passed to a single request?

axios merges the instance defaults (`this.defaults`, for example from `axios.create()`) with the config of a single request in `Axios.prototype._request`, through `mergeConfig`; the request config takes priority [[c1]][[c10]].

1. `_request` calls `mergeConfigWithUrl(this.defaults, config, url)` for the `axios(url, config)` shorthand and `mergeConfig(this.defaults, config)` otherwise. Both run `mergeConfigs` with the defaults as `config1` and the request config as `config2` [[c1]][[c2]].
2. `mergeConfigs` goes through the own keys of both objects into a new null-prototype object and picks a merge strategy per key from `mergeMap`; keys not listed there are deep-merged with `mergeDeepProperties` [[c2]][[c3]][[c7]].
3. **`data`** (like `url` and `method`) uses `valueFromConfig2`: it is taken only from the request config, never from the defaults [[c3]][[c4]].
4. **`headers`** use `mergeHeaders`: the default and request header objects are deep-merged, names compared case-insensitively, and a header set in the request wins [[c3]][[c6]]. Later in `_request` the `common` and method buckets of the defaults (for example `headers.get`) are flattened into the request's headers [[c9]].
5. **Other fields** such as `baseURL`, `timeout`, `adapter`, `responseType` and `withCredentials` use `defaultToConfig2`: the request value if it is defined, otherwise the default [[c3]][[c5]]. `params` are merged recursively (`mergeParams`), and `validateStatus` uses `mergeDirectKeys`: if the request config has the key, its value wins even when it is `null` [[c3]][[c8]].
6. Values that end up `undefined` are not copied into the merged config, with one exception: keys merged with `mergeDirectKeys` [[c2]][[c8]]. So an explicit `validateStatus: undefined` in the request is written as `undefined` by default (`transitional.validateStatusUndefinedResolves` is `true` in the defaults) [[c2]][[c12]]. When that option is `false` (read from the request's `transitional` first, then from the defaults'), it is not written: the default `validateStatus` is kept, or the key is removed when there is no default [[c2]][[c11]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `lib/core/Axios.js:128-187` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L128-L187))

```js
 128    _request(configOrUrl, config) {
 129      /*eslint no-param-reassign:0*/
 130      // Allow for axios('example/url'[, config]) a la fetch API
 131      if (typeof configOrUrl === 'string') {
 132        // The url goes on the freshly merged config, never on the caller's
 133        // config, which may be shared between requests or frozen. The caller's
 134        // own `url` is not read, since the url argument replaces it.
 135        config = mergeConfigWithUrl(
 136          this.defaults,
 137          utils.isObject(config) || utils.isFunction(config) ? config : {},
 138          configOrUrl
 139        );
 140      } else {
 141        config = mergeConfig(this.defaults, configOrUrl || {});
 142      }
 143  
 144      const { transitional, paramsSerializer, headers } = config;
 145  
 146      if (transitional !== undefined) {
 147        validator.assertOptions(
 148          transitional,
 149          {
 150            silentJSONParsing: validators.transitional(validators.boolean),
 151            forcedJSONParsing: validators.transitional(validators.boolean),
 152            clarifyTimeoutError: validators.transitional(validators.boolean),
 153            legacyInterceptorReqResOrdering: validators.transitional(validators.boolean),
 154            advertiseZstdAcceptEncoding: validators.transitional(validators.boolean),
 155            validateStatusUndefinedResolves: validators.transitional(validators.boolean),
 156            encodeBasicAuthUsername: validators.transitional(validators.boolean),
 157          },
 158          false
 159        );
 160      }
 161  
 162      if (paramsSerializer != null) {
 163        if (utils.isFunction(paramsSerializer)) {
 164          config.paramsSerializer = {
 165            serialize: paramsSerializer,
 166          };
 167        } else {
 168          validator.assertOptions(
 169            paramsSerializer,
 170            {
 171              encode: validators.function,
 172              serialize: validators.function,
 173            },
 174            true
 175          );
 176        }
 177      }
 178  
 179      // Set config.allowAbsoluteUrls
 180      if (config.allowAbsoluteUrls !== undefined) {
 181        // do nothing
 182      } else if (
 183        utils.hasOwnProp(this.defaults, 'allowAbsoluteUrls') &&
 184        this.defaults.allowAbsoluteUrls !== undefined
 185      ) {
 186        config.allowAbsoluteUrls = this.defaults.allowAbsoluteUrls;
 187      } else {
```

**c2** `lib/core/mergeConfig.js:240-279` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L240-L279))

```js
 240  function mergeConfigs(config1, config2, skipUrl) {
 241    // eslint-disable-next-line no-param-reassign
 242    config1 = config1 || {};
 243    config2 = config2 || {};
 244  
 245    // Use a null-prototype object so that downstream reads such as `config.auth`
 246    // or `config.baseURL` cannot inherit polluted values from Object.prototype.
 247    // `hasOwnProperty` is restored as a non-enumerable own slot to preserve
 248    // ergonomics for user code that relies on it.
 249    const config = Object.create(null);
 250    Object.defineProperty(config, 'hasOwnProperty', hasOwnPropertyDescriptor);
 251  
 252    const keys = ownEnumerableKeysOfBoth(config1, config2);
 253  
 254    for (let i = 0, len = keys.length; i < len; i++) {
 255      const prop = keys[i];
 256      if (prop === '__proto__' || prop === 'constructor' || prop === 'prototype') continue;
 257      if (skipUrl && prop === 'url') continue;
 258      const merge = utils.hasOwnProp(mergeMap, prop) ? mergeMap[prop] : mergeDeepProperties;
 259      const a = utils.hasOwnProp(config1, prop) ? config1[prop] : undefined;
 260      const b = utils.hasOwnProp(config2, prop) ? config2[prop] : undefined;
 261      const configValue =
 262        merge === mergeDirectKeys ? merge(a, b, prop, config1, config2) : merge(a, b, prop);
 263      (utils.isUndefined(configValue) && merge !== mergeDirectKeys) || (config[prop] = configValue);
 264    }
 265  
 266    if (
 267      utils.hasOwnProp(config2, 'validateStatus') &&
 268      utils.isUndefined(config2.validateStatus) &&
 269      getMergedTransitionalOption(config1, config2, 'validateStatusUndefinedResolves') === false
 270    ) {
 271      if (utils.hasOwnProp(config1, 'validateStatus')) {
 272        config.validateStatus = getMergedValue(undefined, config1.validateStatus);
 273      } else {
 274        delete config.validateStatus;
 275      }
 276    }
 277  
 278    return config;
 279  }
```

**c3** `lib/core/mergeConfig.js:161-207` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L161-L207))

```js
 161  // Null-proto, frozen descriptor so a polluted Object.prototype.get cannot turn
 162  // this data descriptor into an accessor descriptor on the way in.
 163  // defineProperty only reads it, so one shared instance serves every call.
 164  const hasOwnPropertyDescriptor = Object.freeze({
 165    __proto__: null,
 166    value: Object.prototype.hasOwnProperty,
 167    enumerable: false,
 168    writable: true,
 169    configurable: true,
 170  });
 171  
 172  // The strategy table and the strategies above are stateless, so they are
 173  // built once at module load instead of on every call: mergeConfig runs at
 174  // most twice per request (once from a method alias, once from `_request`).
 175  const mergeMap = {
 176    url: valueFromConfig2,
 177    method: valueFromConfig2,
 178    data: valueFromConfig2,
 179    baseURL: defaultToConfig2,
 180    transformRequest: defaultToConfig2,
 181    transformResponse: defaultToConfig2,
 182    params: mergeParams,
 183    paramsSerializer: defaultToConfig2,
 184    timeout: defaultToConfig2,
 185    timeoutErrorMessage: defaultToConfig2,
 186    withCredentials: defaultToConfig2,
 187    withXSRFToken: defaultToConfig2,
 188    adapter: defaultToConfig2,
 189    responseType: defaultToConfig2,
 190    xsrfCookieName: defaultToConfig2,
 191    xsrfHeaderName: defaultToConfig2,
 192    onUploadProgress: defaultToConfig2,
 193    onDownloadProgress: defaultToConfig2,
 194    decompress: defaultToConfig2,
 195    maxContentLength: defaultToConfig2,
 196    maxBodyLength: defaultToConfig2,
 197    beforeRedirect: defaultToConfig2,
 198    transport: defaultToConfig2,
 199    httpAgent: defaultToConfig2,
 200    httpsAgent: defaultToConfig2,
 201    cancelToken: defaultToConfig2,
 202    socketPath: defaultToConfig2,
 203    allowedSocketPaths: defaultToConfig2,
 204    responseEncoding: defaultToConfig2,
 205    validateStatus: mergeDirectKeys,
 206    headers: mergeHeaders,
 207  };
```

**c4** `lib/core/mergeConfig.js:106-111` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L106-L111))

```js
 106  // eslint-disable-next-line consistent-return
 107  function valueFromConfig2(a, b) {
 108    if (!utils.isUndefined(b)) {
 109      return getMergedValue(undefined, b);
 110    }
 111  }
```

**c5** `lib/core/mergeConfig.js:113-120` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L113-L120))

```js
 113  // eslint-disable-next-line consistent-return
 114  function defaultToConfig2(a, b) {
 115    if (!utils.isUndefined(b)) {
 116      return getMergedValue(undefined, b);
 117    } else if (!utils.isUndefined(a)) {
 118      return getMergedValue(undefined, a);
 119    }
 120  }
```

**c6** `lib/core/mergeConfig.js:157-159` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L157-L159))

```js
 157  function mergeHeaders(a, b, prop) {
 158    return mergeDeepProperties(headersToObject(a), headersToObject(b), prop, true);
 159  }
```

**c7** `lib/core/mergeConfig.js:98-104` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L98-L104))

```js
  98  function mergeDeepProperties(a, b, prop, caseless) {
  99    if (!utils.isUndefined(b)) {
 100      return getMergedValue(a, b, prop, caseless);
 101    } else if (!utils.isUndefined(a)) {
 102      return getMergedValue(undefined, a, prop, caseless);
 103    }
 104  }
```

**c8** `lib/core/mergeConfig.js:148-155` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L148-L155))

```js
 148  // eslint-disable-next-line consistent-return
 149  function mergeDirectKeys(a, b, prop, config1, config2) {
 150    if (utils.hasOwnProp(config2, prop)) {
 151      return getMergedValue(a, b);
 152    } else if (utils.hasOwnProp(config1, prop)) {
 153      return getMergedValue(undefined, a);
 154    }
 155  }
```

**c9** `lib/core/Axios.js:178-237` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L178-L237))

```js
 178  
 179      // Set config.allowAbsoluteUrls
 180      if (config.allowAbsoluteUrls !== undefined) {
 181        // do nothing
 182      } else if (
 183        utils.hasOwnProp(this.defaults, 'allowAbsoluteUrls') &&
 184        this.defaults.allowAbsoluteUrls !== undefined
 185      ) {
 186        config.allowAbsoluteUrls = this.defaults.allowAbsoluteUrls;
 187      } else {
 188        config.allowAbsoluteUrls = true;
 189      }
 190  
 191      validator.assertOptions(
 192        config,
 193        {
 194          baseUrl: validators.spelling('baseURL'),
 195          withXsrfToken: validators.spelling('withXSRFToken'),
 196          serializeErrorResponse: validators.boolean,
 197        },
 198        true
 199      );
 200  
 201      // Set config.method
 202      config.method = (
 203        utils.getSafeProp(config, 'method') ||
 204        utils.getSafeProp(this.defaults, 'method') ||
 205        'get'
 206      ).toLowerCase();
 207  
 208      // Flatten header defaults without consuming literal method-named headers.
 209      const commonHeaders = utils.getSafeProp(headers, 'common');
 210      const methodHeaders = utils.getSafeProp(headers, config.method);
 211      const contextHeaders =
 212        headers &&
 213        utils.merge(
 214          isHeadersBucket(commonHeaders) ? commonHeaders : undefined,
 215          isHeadersBucket(methodHeaders) ? methodHeaders : undefined
 216        );
 217  
 218      headers &&
 219        utils.forEach(methodList.concat('common'), (method) => {
 220          if (isHeadersBucket(utils.getSafeProp(headers, method))) {
 221            delete headers[method];
 222          }
 223        });
 224  
 225      config.headers = AxiosHeaders.concat(contextHeaders, headers);
 226  
 227      // filter out skipped interceptors
 228      const requestInterceptorChain = [];
 229      let synchronousRequestInterceptors = true;
 230      this.interceptors.request.forEach(function unshiftRequestInterceptors(interceptor) {
 231        if (typeof interceptor.runWhen === 'function' && interceptor.runWhen(config) === false) {
 232          return;
 233        }
 234  
 235        synchronousRequestInterceptors = synchronousRequestInterceptors && interceptor.synchronous;
 236  
 237        const transitional = config.transitional || transitionalDefaults;
```

**c10** `lib/axios.js:21-44` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/axios.js#L21-L44))

```js
  21  /**
  22   * Create an instance of Axios
  23   *
  24   * @param {Object} defaultConfig The default config for the instance
  25   *
  26   * @returns {Axios} A new instance of Axios
  27   */
  28  function createInstance(defaultConfig) {
  29    const context = new Axios(defaultConfig);
  30    const instance = bind(Axios.prototype.request, context);
  31  
  32    // Copy axios.prototype to instance
  33    utils.extend(instance, Axios.prototype, context, { allOwnKeys: true });
  34  
  35    // Copy context to instance
  36    utils.extend(instance, context, null, { allOwnKeys: true });
  37  
  38    // Factory for creating new instances
  39    instance.create = function create(instanceConfig) {
  40      return createInstance(mergeConfig(defaultConfig, instanceConfig));
  41    };
  42  
  43    return instance;
  44  }
```

**c11** `lib/core/mergeConfig.js:122-146` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L122-L146))

```js
 122  function getMergedTransitionalOption(config1, config2, prop) {
 123    const transitional2 = utils.hasOwnProp(config2, 'transitional')
 124      ? config2.transitional
 125      : undefined;
 126  
 127    if (!utils.isUndefined(transitional2)) {
 128      if (utils.isPlainObject(transitional2)) {
 129        if (utils.hasOwnProp(transitional2, prop)) {
 130          return transitional2[prop];
 131        }
 132      } else {
 133        return undefined;
 134      }
 135    }
 136  
 137    const transitional1 = utils.hasOwnProp(config1, 'transitional')
 138      ? config1.transitional
 139      : undefined;
 140  
 141    if (utils.isPlainObject(transitional1) && utils.hasOwnProp(transitional1, prop)) {
 142      return transitional1[prop];
 143    }
 144  
 145    return undefined;
 146  }
```

**c12** `lib/defaults/transitional.js:1-11` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/defaults/transitional.js#L1-L11))

```js
   1  'use strict';
   2  
   3  export default {
   4    silentJSONParsing: true,
   5    forcedJSONParsing: true,
   6    clarifyTimeoutError: false,
   7    legacyInterceptorReqResOrdering: true,
   8    advertiseZstdAcceptEncoding: false,
   9    validateStatusUndefinedResolves: true,
  10    encodeBasicAuthUsername: false,
  11  };
```

</details>

### axios-validate-status

**Kaynak:** Hazırlanmış ve gözden geçirilmiş yanıt · **Durum:** onaylandı (2027-01-01)

> Gözden geçirme: lib/defaults/index.js (the default validateStatus) and lib/core/settle.js added to both languages; both languages now have the same scope.

**TR:** axios varsayılan validateStatus ile hangi HTTP durum kodlarında isteği hata olarak reddediyor, bu nasıl değiştirilir?

Varsayılan ayarlarla axios bir yanıtı yalnızca durum kodu 200–299 aralığındaysa başarılı sayar; diğer durum kodlarında promise bir `AxiosError` ile reddedilir [[c1]][[c2]].

1. `lib/defaults/index.js` içindeki varsayılan `validateStatus`, `status >= 200 && status < 300` kontrolüdür [[c1]].
2. Yanıt geldiğinde `settle()`, `response.config.validateStatus(response.status)` çağırır. Sonuç `false` ise promise `Request failed with status code …` mesajıyla reddedilir; hata kodu 4xx için `ERR_BAD_REQUEST`, diğerleri için `ERR_BAD_RESPONSE` olur. Durum kodu olmayan bir yanıt ya da `validateStatus` içermeyen ayarlar başarılı sayılır [[c2]].
3. Bunu değiştirmek için istek veya örnek ayarlarında kendi `validateStatus` fonksiyonunuzu verin; fonksiyon durum kodunu alır ve başarılı saymak için `true` döner. Örneğin `validateStatus: (status) => status < 500` 4xx yanıtlarını da başarılı sayar [[c3]].
4. `validateStatus: null` her durum kodunu başarılı sayar [[c2]][[c4]]. Açıkça verilen `validateStatus: undefined` da varsayılan olarak aynısını yapar; `transitional.validateStatusUndefinedResolves: false` ile hiç verilmemiş gibi davranır ve varsayılan kontrol uygulanır [[c4]][[c5]].

**EN:** With the default validateStatus, for which HTTP status codes does axios reject the request as an error, and how can that be changed?

With the default config, axios resolves a response only when its status is 200–299; any other status rejects the promise with an `AxiosError` [[c1]][[c2]].

1. The default `validateStatus` in `lib/defaults/index.js` is `status >= 200 && status < 300` [[c1]].
2. When a response arrives, `settle()` calls `response.config.validateStatus(response.status)`. If it returns `false`, the promise is rejected with `Request failed with status code …`, code `ERR_BAD_REQUEST` for 4xx and `ERR_BAD_RESPONSE` otherwise. A response without a status, or a config without `validateStatus`, is resolved [[c2]].
3. To change this, pass your own `validateStatus` in the request or instance config; it receives the status and returns `true` to resolve. For example, `validateStatus: (status) => status < 500` also resolves 4xx responses [[c3]].
4. `validateStatus: null` resolves every status [[c2]][[c4]]. An explicit `validateStatus: undefined` does the same by default; with `transitional.validateStatusUndefinedResolves: false` it is treated as if it were not set, so the default check applies [[c4]][[c5]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `lib/defaults/index.js:139-178` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/defaults/index.js#L139-L178))

```js
 139        }
 140  
 141        return data;
 142      },
 143    ],
 144  
 145    /**
 146     * A timeout in milliseconds to abort a request. If set to 0 (default) a
 147     * timeout is not created.
 148     */
 149    timeout: 0,
 150  
 151    xsrfCookieName: 'XSRF-TOKEN',
 152    xsrfHeaderName: 'X-XSRF-TOKEN',
 153  
 154    maxContentLength: -1,
 155    maxBodyLength: -1,
 156  
 157    env: {
 158      FormData: platform.classes.FormData,
 159      Blob: platform.classes.Blob,
 160    },
 161  
 162    validateStatus: function validateStatus(status) {
 163      return status >= 200 && status < 300;
 164    },
 165  
 166    headers: {
 167      common: {
 168        Accept: 'application/json, text/plain, */*',
 169        'Content-Type': undefined,
 170      },
 171    },
 172  };
 173  
 174  utils.forEach(methodList, (method) => {
 175    defaults.headers[method] = {};
 176  });
 177  
 178  export default defaults;
```

**c2** `lib/core/settle.js:5-27` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/settle.js#L5-L27))

```js
   5  /**
   6   * Resolve or reject a Promise based on response status.
   7   *
   8   * @param {Function} resolve A function that resolves the promise.
   9   * @param {Function} reject A function that rejects the promise.
  10   * @param {object} response The response.
  11   *
  12   * @returns {object} The response.
  13   */
  14  export default function settle(resolve, reject, response) {
  15    const validateStatus = response.config.validateStatus;
  16    if (!response.status || !validateStatus || validateStatus(response.status)) {
  17      resolve(response);
  18    } else {
  19      reject(new AxiosError(
  20        'Request failed with status code ' + response.status,
  21        response.status >= 400 && response.status < 500 ? AxiosError.ERR_BAD_REQUEST : AxiosError.ERR_BAD_RESPONSE,
  22        response.config,
  23        response.request,
  24        response
  25      ));
  26    }
  27  }
```

**c3** `docs/pages/advanced/error-handling.md:51-110` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/docs/pages/advanced/error-handling.md#L51-L110))

```md
  51      // Something happened in setting up the request that triggered an Error
  52      console.log("Error", error.message);
  53    }
  54    console.log(error.config);
  55  });
  56  ```
  57  
  58  ## Malformed HTTP(S) URLs
  59  
  60  axios rejects an `http:` or `https:` request `url` or `baseURL` that omits `//` after the protocol. For example, `https:example.com` and `https:/example.com` reject with an `AxiosError` whose code is `ERR_INVALID_URL`, instead of being silently normalized by the browser or Node.js URL parser. Use a well-formed URL such as `https://example.com`.
  61  
  62  The message names the offending URL, for example:
  63  
  64  ```text
  65  Invalid URL "https:example.com": missing "//" after protocol
  66  ```
  67  
  68  This behavior prevents malformed URLs from bypassing `baseURL` or URL allowlists. The reported URL is control-character-normalized and redacts credentials, query parameter values, and fragment contents. It retains the scheme, host, path, and query parameter names so the request remains identifiable. Message-level redaction is unconditional because `AxiosError.message` is always included by `toJSON()`; the request config's `redact` option cannot clean an already-created message.
  69  
  70  Use the `validateStatus` config option to override the default condition (`status >= 200 && status < 300`). For responses with an HTTP status code, return `true` to resolve the response promise, or `false` to reject it.
  71  
  72  ```js
  73  axios.get("/user/12345", {
  74    validateStatus: function (status) {
  75      return status < 500; // Resolve only if the status code is less than 500
  76    },
  77  });
  78  ```
  79  
  80  In this example, a `404` response resolves, while a `500` response rejects.
  81  
  82  Using the `toJSON` method, you can get an object with more information about the error.
  83  
  84  ```js
  85  axios.get("/user/12345").catch(function (error) {
  86    console.log(error.toJSON());
  87  });
  88  ```
  89  
  90  To avoid logging secrets from `error.config`, pass a `redact` array in the request config. Matching config keys are masked case-insensitively at any depth when `AxiosError#toJSON()` is called. Objects other than plain objects and `AxiosHeaders` that have a `toJSON()` method, such as `URL` objects, are serialized as-is and not scanned, and credentials inside URL strings are not matched. List the parent key, such as `auth` or `proxy`, to mask the whole value.
  91  
  92  ```js
  93  axios.get("/user/12345", {
  94    headers: { Authorization: "Bearer token" },
  95    redact: ["authorization"]
  96  }).catch(function (error) {
  97    console.log(error.toJSON().config.headers.Authorization); // [REDACTED ****]
  98  });
  99  ```
 100  
 101  ## Response duration on errors
 102  
 103  When an error carries a response, such as a non-2xx status rejected by `validateStatus`, `error.response.duration` holds the elapsed adapter time in milliseconds. Not every error has a response: network errors, timeouts, and cancellations have no `error.response` and therefore no duration. Check for a response before reading it:
 104  
 105  ```js
 106  try {
 107    await axios.get('/users');
 108  } catch (error) {
 109    if (axios.isAxiosError(error) && error.response) {
 110      console.log(error.response.status, error.response.duration);
```

**c4** `docs/pages/advanced/request-config.md:251-310` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/docs/pages/advanced/request-config.md#L251-L310))

```md
 251  axios.get('/user', { withCredentials: true, withXSRFToken: true });
 252  ```
 253  
 254  :::
 255  
 256  When the XHR adapter needs to read the XSRF cookie and the browser supports the [Cookie Store API](https://developer.mozilla.org/en-US/docs/Web/API/Cookie_Store_API), it reads the cookie asynchronously through `window.cookieStore` instead of synchronously reading `document.cookie`. Browsers without Cookie Store support, or a failed Cookie Store read, use `document.cookie` as before. Both paths URI-decode the cookie value once, leaving malformed escape sequences unchanged. The cookie lookup counts toward the request's `timeout`, and cancellation with an `AbortSignal` or `CancelToken` also applies during the lookup. This is automatic and needs no configuration; the fetch adapter and other cookie handling are unchanged.
 257  
 258  ### `onUploadProgress`
 259  
 260  The `onUploadProgress` function allows you to listen to the progress of an upload.
 261  
 262  ### `onDownloadProgress`
 263  
 264  The `onDownloadProgress` function allows you to listen to the progress of a download. Callbacks are throttled; see [Progress capturing](/pages/advanced/progress-capturing#reading-response-data-incrementally) for reading partial response data from these events.
 265  
 266  ### `maxContentLength` <Badge type="warning" text="Node.js HTTP/fetch adapter" />
 267  
 268  The `maxContentLength` property defines the maximum response size in bytes. The Node.js HTTP adapter enforces it for buffered and streamed responses. The fetch adapter enforces it when the response length is declared, the response stream can be tracked, or the response size can otherwise be determined. Exceeding the limit rejects with `ERR_BAD_RESPONSE`; see [Fetch adapter response size limits](/pages/advanced/fetch-adapter#response-size-limits). The XHR adapter does not enforce it.
 269  
 270  > ⚠️ **Security:** defaults to `-1` (unlimited). Unbounded responses combined with gzip/deflate/brotli/zstd decompression allow decompression-bomb DoS.
 271  > Set an explicit limit when requesting servers you do not fully trust.
 272  
 273  ### `maxBodyLength` <Badge type="warning" text="Node.js HTTP/fetch adapter" />
 274  
 275  The `maxBodyLength` property defines the maximum request body size in bytes. The Node.js HTTP adapter enforces it, and the fetch adapter enforces it when the request body length can be determined.
 276  
 277  ### `redact`
 278  
 279  The `redact` property is an optional array of config key names to mask when an `AxiosError` is serialized with `toJSON()`. Matching is case-insensitive and recursive across the serialized request config. Matching values are replaced with `[REDACTED ****]`.
 280  
 281  Matching walks plain objects (even ones that define `toJSON()`), arrays, class instances, and `AxiosHeaders`, which is converted to a plain object first. Any other object that has a `toJSON()` method, such as a `URL` object or a class instance that defines `toJSON()`, is serialized as-is, and its contents are not scanned. `redact` also matches key names only, so credentials inside a URL string, such as `url: 'http://user:pass@example.com'`, are not masked. To mask a whole value, list its parent key, for example `redact: ['auth', 'proxy']`.
 282  
 283  `redact` only affects error serialization. It does not change request data, headers, or the original config object.
 284  
 285  ```js
 286  axios
 287    .get('/user/12345', {
 288      headers: { Authorization: 'Bearer token' },
 289      auth: { username: 'me', password: 'secret' },
 290      redact: ['authorization', 'password'],
 291    })
 292    .catch((error) => {
 293      console.log(error.toJSON().config);
 294    });
 295  ```
 296  
 297  ### `validateStatus`
 298  
 299  The `validateStatus` function allows you to override the default status code validation. By default, axios will reject the promise if the status code is not in the range of 200-299. You can override this behavior by providing a custom `validateStatus` function. The function should return `true` if the status code is within the range you want to accept.
 300  
 301  By default, explicit `validateStatus: undefined` keeps legacy behavior and resolves every response status because `transitional.validateStatusUndefinedResolves` defaults to `true`. Set `transitional.validateStatusUndefinedResolves` to `false` when you want an explicit `validateStatus: undefined` to behave as if `validateStatus` was omitted, so axios uses the configured/default validator and rejects non-2xx responses by default.
 302  
 303  `validateStatus: null` still accepts every response status. If you disable the transitional behavior and intentionally want all statuses to resolve, use `validateStatus: null` or a validator that returns `true`.
 304  
 305  ```js
 306  axios.get('/user/12345', {
 307    validateStatus: undefined,
 308    transitional: {
 309      validateStatusUndefinedResolves: false,
 310    },
```

**c5** `lib/core/mergeConfig.js:240-279` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L240-L279))

```js
 240  function mergeConfigs(config1, config2, skipUrl) {
 241    // eslint-disable-next-line no-param-reassign
 242    config1 = config1 || {};
 243    config2 = config2 || {};
 244  
 245    // Use a null-prototype object so that downstream reads such as `config.auth`
 246    // or `config.baseURL` cannot inherit polluted values from Object.prototype.
 247    // `hasOwnProperty` is restored as a non-enumerable own slot to preserve
 248    // ergonomics for user code that relies on it.
 249    const config = Object.create(null);
 250    Object.defineProperty(config, 'hasOwnProperty', hasOwnPropertyDescriptor);
 251  
 252    const keys = ownEnumerableKeysOfBoth(config1, config2);
 253  
 254    for (let i = 0, len = keys.length; i < len; i++) {
 255      const prop = keys[i];
 256      if (prop === '__proto__' || prop === 'constructor' || prop === 'prototype') continue;
 257      if (skipUrl && prop === 'url') continue;
 258      const merge = utils.hasOwnProp(mergeMap, prop) ? mergeMap[prop] : mergeDeepProperties;
 259      const a = utils.hasOwnProp(config1, prop) ? config1[prop] : undefined;
 260      const b = utils.hasOwnProp(config2, prop) ? config2[prop] : undefined;
 261      const configValue =
 262        merge === mergeDirectKeys ? merge(a, b, prop, config1, config2) : merge(a, b, prop);
 263      (utils.isUndefined(configValue) && merge !== mergeDirectKeys) || (config[prop] = configValue);
 264    }
 265  
 266    if (
 267      utils.hasOwnProp(config2, 'validateStatus') &&
 268      utils.isUndefined(config2.validateStatus) &&
 269      getMergedTransitionalOption(config1, config2, 'validateStatusUndefinedResolves') === false
 270    ) {
 271      if (utils.hasOwnProp(config1, 'validateStatus')) {
 272        config.validateStatus = getMergedValue(undefined, config1.validateStatus);
 273      } else {
 274        delete config.validateStatus;
 275      }
 276    }
 277  
 278    return config;
 279  }
```

</details>

## honojs/hono @ `e5918fd32b51`

### hono-router

**Kaynak:** model yanıtı (`gemini-3.5-flash-lite`) · **Durum:** onaylandı (2026-12-28)

**TR:** Hono varsayılan olarak hangi router'ı kullanıyor ve SmartRouter router seçimini nasıl yapıyor?

Hono, varsayılan olarak `SmartRouter` kullanır ve bu router, `RegExpRouter` ile `TrieRouter` bileşenlerini barındırır [[c1]]. `SmartRouter` eşleştirme aşamasında tanımlı rotaları sırayla alt router'lara ekleyerek çalışır [[c2]].

1. `SmartRouter` örneği `match(method, path)` metodunu aldığında, dahili olarak tuttuğu router listesindeki (`#routers`) router'ları döngüye sokar [[c2]].
2. Döngü içerisindeki her bir `router` için, kayıtlı tüm rotalar `router.add(...routes[i])` çağrısıyla eklenir [[c2]].
3. `router.match(method, path)` çağrısı denenir [[c2]].
4. Eğer işlem sırasında bir `UnsupportedPathError` hatası fırlatılırsa, catch bloğu hatayı yakalar ve döngü bir sonraki router ile devam eder (`continue`) [[c2]].
5. Eşleşme başarılı olursa, `this.match` fonksiyonu aktif olan router'ın match metoduna (`router.match.bind(router)`) bağlanır, `#routers` sadece başarılı olan router kalacak şekilde güncellenir, `#routes` alanı `undefined` yapılır ve döngü kırılır (`break`) [[c2]].
6. Son olarak aktif router'ın adına göre `this.name` güncellenir ve eşleşme sonucu döndürülür [[c2]].

**EN:** Which router does Hono use by default, and how does SmartRouter pick a router?

Hono uses `SmartRouter` configured with `RegExpRouter` and `TrieRouter` by default [[c1]]. `SmartRouter` determines which router to use dynamically by attempting to add all registered routes to each inner router in sequence until one succeeds without throwing an `UnsupportedPathError` [[c2]].

Here is how `SmartRouter` picks a router step by step:

1. When `SmartRouter.match()` is called, it iterates through its list of internal routers stored in `#routers` [[c2]].
2. For each router, it iterates through all routes stored in `#routes` and calls `router.add()` for each route [[c2]].
3. It then calls `router.match(method, path)` on that router [[c2]].
4. If an `UnsupportedPathError` is caught during this process, it catches the error and continues to the next router in the list [[c2]].
5. Once a router successfully matches without throwing an `UnsupportedPathError`, `SmartRouter` binds its own `match` method to the successful router's `match` function, sets its active router, clears the routes array, and returns the result [[c2]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `src/hono.ts:8-34` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/hono.ts#L8-L34))

```ts
   8  /**
   9   * The Hono class extends the functionality of the HonoBase class.
  10   * It sets up routing and allows for custom options to be passed.
  11   *
  12   * @template E - The environment type.
  13   * @template S - The schema type.
  14   * @template BasePath - The base path type.
  15   */
  16  export class Hono<
  17    E extends Env = BlankEnv,
  18    S extends Schema = BlankSchema,
  19    BasePath extends string = '/',
  20  > extends HonoBase<E, S, BasePath> {
  21    /**
  22     * Creates an instance of the Hono class.
  23     *
  24     * @param options - Optional configuration options for the Hono instance.
  25     */
  26    constructor(options: HonoOptions<E> = {}) {
  27      super(options)
  28      this.router =
  29        options.router ??
  30        new SmartRouter({
  31          routers: [new RegExpRouter(), new TrieRouter()],
  32        })
  33    }
  34  }
```

**c2** `src/router/smart-router/router.ts:4-70` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/router/smart-router/router.ts#L4-L70))

```ts
   4  export class SmartRouter<T> implements Router<T> {
   5    name: string = 'SmartRouter'
   6    #routers: Router<T>[] = []
   7    #routes?: [string, string, T][] = []
   8  
   9    constructor(init: { routers: Router<T>[] }) {
  10      this.#routers = init.routers
  11    }
  12  
  13    add(method: string, path: string, handler: T) {
  14      if (!this.#routes) {
  15        throw new Error(MESSAGE_MATCHER_IS_ALREADY_BUILT)
  16      }
  17  
  18      this.#routes.push([method, path, handler])
  19    }
  20  
  21    match(method: string, path: string): Result<T> {
  22      if (!this.#routes) {
  23        throw new Error('Fatal error')
  24      }
  25  
  26      const routers = this.#routers
  27      const routes = this.#routes
  28  
  29      const len = routers.length
  30      let i = 0
  31      let res
  32      for (; i < len; i++) {
  33        const router = routers[i]
  34        try {
  35          for (let i = 0, len = routes.length; i < len; i++) {
  36            router.add(...routes[i])
  37          }
  38          res = router.match(method, path)
  39        } catch (e) {
  40          if (e instanceof UnsupportedPathError) {
  41            continue
  42          }
  43          throw e
  44        }
  45  
  46        this.match = router.match.bind(router)
  47        this.#routers = [router]
  48        this.#routes = undefined
  49        break
  50      }
  51  
  52      if (i === len) {
  53        // not found
  54        throw new Error('Fatal error')
  55      }
  56  
  57      // e.g. "SmartRouter + RegExpRouter"
  58      this.name = `SmartRouter + ${this.activeRouter.name}`
  59  
  60      return res as Result<T>
  61    }
  62  
  63    get activeRouter(): Router<T> {
  64      if (this.#routes || this.#routers.length !== 1) {
  65        throw new Error('No active router has been determined yet.')
  66      }
  67  
  68      return this.#routers[0]
  69    }
  70  }
```

</details>

### hono-compose

**Kaynak:** Hazırlanmış ve gözden geçirilmiş yanıt · **Durum:** onaylandı (2027-01-01)

> Gözden geçirme: Rechecked against the cited code (item 13): the TR draft named a `nextFn` that does not exist (the code passes an inline arrow function as next); fixed, and the onNotFound step the EN answer has was added to TR. EN unchanged. 2027-01-01 review: TR step 8 now says it is the context (context.finalized), not res, that must not be finalized.

**TR:** Hono'da middleware zinciri (compose ve next) nasıl çalışıyor?

Hono'da middleware zinciri, `koa-compose` paketinden esinlenen `compose` fonksiyonu aracılığıyla yönetilir ve sıradaki middleware'in `next()` fonksiyonu ile tetiklenmesiyle çalışır [[c1]].

İşleyiş adımları şu şekildedir:

1. `compose` fonksiyonu, middleware dizisini ve isteğe bağlı hata/bulunamadı yöneticilerini alarak bir `(context, next) => Promise<Context>` fonksiyonu döndürür [[c1]].
2. Döndürülen fonksiyon çağrıldığında, `dispatch(0)` fonksiyonu ile zincirin ilk elemanı tetiklenir [[c1]].
3. İçerideki asenkron `dispatch(i)` fonksiyonu, `i <= index` kontrolü yaparak `next()` fonksiyonunun birden fazla kez çağrılıp çağrılmadığını denetler ve hata fırlatır [[c1]].
4. `middleware[i]` mevcutsa ilgili işleyici (`handler`) alınır ve `context.req.routeIndex` güncellenir; aksi takdirde bitiş kontrolü yapılarak varsa `next` çalıştırılır [[c1]].
5. İşleyici mevcutsa `await handler(context, () => { ... })` çağrısı `try...catch` içinde çalıştırılır; ikinci argüman olarak verilen fonksiyon (middleware'in `next`'i) `dispatch(i + 1)` çağırarak bir sonraki middleware'e geçer [[c1]].
6. Çalışma sırasında bir hata fırlatılırsa ve `onError` tanımlıysa, hata `toError(err)` ile dönüştürülüp `context.error` alanına atanır, ardından `onError` çalıştırılır; aksi takdirde hata yeniden fırlatılır [[c2]][[c1]].
7. İşleyici yoksa ve `context.finalized` `false` ise, tanımlıysa `onNotFound(context)` çalıştırılır [[c1]].
8. Son olarak bir sonuç (`res`) döndüyse ve `context` henüz sonlandırılmamışsa (`context.finalized` `false`) ya da hata oluştuysa, `res` `context.res` alanına yazılır ve `context` döndürülür [[c1]].

**EN:** How does the middleware chain (compose and next) work in Hono?

The middleware chain in Hono is powered by `compose`, which executes an array of middleware functions recursively via a `dispatch` function and handles errors and routing flow [[c1]].

1. The `compose` function accepts a `middleware` array, an optional `onError` handler, and an optional `onNotFound` handler, and returns a function taking `context` and `next` [[c1]].
2. This returned function initializes `index = -1` and invokes `dispatch(0)` [[c1]].
3. Inside `async function dispatch(i: number)`, it checks if `i <= index` to prevent calling `next()` multiple times, throwing an error if so; otherwise, it updates `index = i` [[c1]].
4. It resolves the current `handler` from `middleware[i]` or falls back to `next` if `i === middleware.length` [[c1]].
5. If a `handler` exists, it attempts to execute `await handler(context, () => { ... })` where the downstream callback calls `dispatch(i + 1)` [[c1]].
6. If an error is thrown during handler execution, `compose` catches it, converts it using `toError`, assigns it to `context.error`, and invokes `onError` if provided (or rethrows the error) [[c2]][[c1]].
7. If no handler exists and `context.finalized` is `false`, it runs `onNotFound(context)` if defined [[c1]].
8. Finally, if a response `res` is returned and either `context.finalized` is `false` or an error occurred, `context.res` is updated with `res`, and `context` is returned [[c1]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `src/compose.ts:7-80` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/compose.ts#L7-L80))

```ts
   7  /**
   8   * Compose middleware functions into a single function based on `koa-compose` package.
   9   *
  10   * @template E - The environment type.
  11   *
  12   * @param {[[Function, unknown], unknown][] | [[Function]][]} middleware - An array of middleware functions and their corresponding parameters.
  13   * @param {ErrorHandler<E>} [onError] - An optional error handler function.
  14   * @param {NotFoundHandler<E>} [onNotFound] - An optional not-found handler function.
  15   *
  16   * @returns {(context: Context, next?: Next) => Promise<Context>} - A composed middleware function.
  17   */
  18  export const compose = <E extends Env = Env>(
  19    middleware: [[Function, unknown], unknown][] | [[Function]][],
  20    onError?: ErrorHandler<E>,
  21    onNotFound?: NotFoundHandler<E>
  22  ): ((context: Context, next?: Next) => Promise<Context>) => {
  23    return (context, next) => {
  24      let index = -1
  25  
  26      return dispatch(0)
  27  
  28      /**
  29       * Dispatch the middleware functions.
  30       *
  31       * @param {number} i - The current index in the middleware array.
  32       *
  33       * @returns {Promise<Context>} - A promise that resolves to the context.
  34       */
  35      async function dispatch(i: number): Promise<Context> {
  36        if (i <= index) {
  37          throw new Error('next() called multiple times')
  38        }
  39        index = i
  40  
  41        let res
  42        let isError = false
  43        let handler
  44  
  45        if (middleware[i]) {
  46          handler = middleware[i][0][0]
  47          context.req.routeIndex = i
  48        } else {
  49          handler = (i === middleware.length && next) || undefined
  50        }
  51  
  52        if (handler) {
  53          try {
  54            res = await handler(context, () => {
  55              const routeIndex = context.req.routeIndex
  56              return dispatch(i + 1).finally(() => (context.req.routeIndex = routeIndex))
  57            })
  58          } catch (err) {
  59            if (onError) {
  60              const error = toError(err)
  61              context.error = error
  62              res = await onError(error, context)
  63              isError = true
  64            } else {
  65              throw err
  66            }
  67          }
  68        } else {
  69          if (context.finalized === false && onNotFound) {
  70            res = await onNotFound(context)
  71          }
  72        }
  73  
  74        if (res && (context.finalized === false || isError)) {
  75          context.res = res
  76        }
  77        return context
  78      }
  79    }
  80  }
```

**c2** `src/compose.ts:4-5` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/compose.ts#L4-L5))

```ts
   4  export const toError = (err: unknown): Error =>
   5    err instanceof Error ? err : new Error(typeof err === 'string' ? err : undefined, { cause: err })
```

</details>

### hono-json

**Kaynak:** model yanıtı (`gemini-3.5-flash-lite`) · **Durum:** onaylandı (2026-12-28)

**TR:** Hono'da c.json yanıtı nasıl oluşturuyor, Content-Type ve durum kodu nasıl ayarlanıyor?

Hono'da `c.json()` metodu, sağlanan nesneyi `JSON.stringify()` kullanarak bir JSON dizgesine dönüştürür [[c1]]. Eğer elde edilen gövde `undefined` ise 'Value is not JSON serializable' hatası fırlatılır [[c1]]. 

Yanıtın `Content-Type` başlığı ve durum kodu (status) ayarlanması şu şekilde gerçekleşir:
* `Content-Type`, `application/json` olarak ayarlanır (eğer daha önceden belirtilmemişse `setDefaultContentType` fonksiyonu aracılığıyla eklenir) [[c1]].
* Durum kodu ve ek başlıklar (headers), fonksiyona argüman olarak (`arg` ve `headers` parametreleriyle) isteğe bağlı şekilde geçirilebilir [[c2]][[c1]].
* Oluşturulan nihai yanıt, dahili `#newResponse` metodu çağrılarak döndürülür [[c1]].

**EN:** How does c.json build the response in Hono, and how are the Content-Type and status set?

The `c.json()` method serializes the provided object into a JSON string, sets a default `Content-Type` header of `application/json`, and creates a new Response using the specified status or response options [[c1]].

1. The getter `json` on `Context` returns a function that accepts an object, an optional status code or response options argument, and optional headers [[c1]].
2. It converts the object to a JSON string using `JSON.stringify(object)`, throwing a `TypeError` if the value is not JSON serializable [[c1]].
3. It sets the default `Content-Type` header to `application/json` via `setDefaultContentType('application/json', headers)` [[c1]].
4. Finally, it creates and returns the response using `#newResponse`, passing the serialized body, the status/options argument, and the updated headers [[c1]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN atıflı kodda bulunmayan: `Context (c1)`

<details><summary>Kaynak satırları</summary>

**c1** `src/context.ts:785-816` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/context.ts#L785-L816))

```ts
 785    /**
 786     * `.json()` can render JSON as `Content-Type:application/json`.
 787     *
 788     * @see {@link https://hono.dev/docs/api/context#json}
 789     *
 790     * @example
 791     * ```ts
 792     * app.get('/api', (c) => {
 793     *   return c.json({ message: 'Hello!' })
 794     * })
 795     * ```
 796     */
 797    get json(): JSONRespond {
 798      return <
 799        T extends JSONValue | {} | InvalidJSONValue,
 800        U extends ContentfulStatusCode = ContentfulStatusCode,
 801      >(
 802        object: T,
 803        arg?: U | ResponseOrInit<U>,
 804        headers?: HeaderRecord
 805      ): JSONRespondReturn<T, U> => {
 806        const body = JSON.stringify(object)
 807        if (body === undefined) {
 808          throw new TypeError('Value is not JSON serializable')
 809        }
 810        return this.#newResponse(
 811          body,
 812          arg,
 813          setDefaultContentType('application/json', headers)
 814        ) /* eslint-disable @typescript-eslint/no-explicit-any */ as any
 815      }
 816    }
```

**c2** `src/context.ts:209-230` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/context.ts#L209-L230))

```ts
 209  /**
 210   * Interface for responding with JSON.
 211   *
 212   * @interface JSONRespond
 213   * @template T - The type of the JSON value or simplified unknown type.
 214   * @template U - The type of the status code.
 215   *
 216   * @param {T} object - The JSON object to be included in the response.
 217   * @param {U} [status] - An optional status code for the response.
 218   * @param {HeaderRecord} [headers] - An optional record of headers to include in the response.
 219   *
 220   * @returns {JSONRespondReturn<T, U>} - The response after rendering the JSON object, typed with the provided object and status code types.
 221   */
 222  interface JSONRespond {
 223    <
 224      T extends JSONValue | {} | InvalidJSONValue,
 225      U extends ContentfulStatusCode = ContentfulStatusCode,
 226    >(
 227      object: T,
 228      status?: U,
 229      headers?: HeaderRecord
 230    ): JSONRespondReturn<T, U>
```

</details>

### hono-route-mount

**Kaynak:** Hazırlanmış ve gözden geçirilmiş yanıt · **Durum:** onaylandı (2027-01-01)

> Gözden geçirme: Checked #clone: the sub-app clone shares the parent's router and route list, so the routes end up in the parent app (the TR draft implied they were added to the sub-app). EN: basepath -> basePath.

**TR:** Hono'da app.route() bir alt uygulamayı bir yol önekiyle nasıl bağlıyor?

`app.route(path, altUygulama)`, alt uygulamanın rotalarını önekle birlikte ana uygulamanın router'ına kopyalar; alt uygulama ayrı bir router olarak kalmaz [[c1]].

1. `route()`, `this.basePath(path)` çağırır [[c1]]. `basePath()`, `#clone()` ile bir kopya oluşturur ve kopyanın `_basePath` değerini `mergePath(this._basePath, path)` yapar [[c2]].
2. Bu kopya bağımsız bir uygulama değildir: `#clone()` yeni örneğe ana uygulamanın `router` nesnesini verir ve `clone.routes = this.routes` atar; yani kopya, ana uygulamanın router'ını ve rota listesini paylaşır. Ana uygulamanın hata ve bulunamadı işleyicileri de kopyaya geçer [[c3]].
3. `route()` ardından alt uygulamada tanımlı rotaları (`app.routes`) tek tek ele alır [[c1]]. Alt uygulamanın kendi hata işleyicisi varsa (`errorHandler` varsayılan değilse), rota işleyicisi sarılır; böylece rota çalışırken alt uygulamanın hata işleyicisi geçerli olur (`c.errorHandler` atanır ve sonra geri alınır, hatalar `compose([], app.errorHandler)` ile işlenir) [[c1]].
4. Her rota için `subApp.#addRoute(r.method, r.path, handler, r.basePath)` çağrılır [[c1]]. `#addRoute()` yolun başına kopyanın `_basePath` değerini ekler (`mergePath`), `[handler, route]` ikilisini `this.router` nesnesine ekler ve rotayı `this.routes` listesine yazar [[c4]]. Bu iki nesne ana uygulamaya ait olduğu için rota ana uygulamaya kaydedilmiş olur: alt uygulamadaki `GET /user`, `app.route('/api', alt)` ile bağlanınca `GET /api/user` isteğine yanıt verir [[c1]][[c4]].
5. `route()` ana uygulamayı döndürür (`return this`), bu yüzden çağrılar zincirlenebilir [[c1]].

**EN:** How does app.route() mount a sub-app under a path prefix in Hono?

`app.route(path, subApp)` copies the sub-app's routes into the parent app's router under the prefix; the sub-app does not stay a separate router [[c1]].

1. `route()` calls `this.basePath(path)` [[c1]]. `basePath()` makes a clone with `#clone()` and sets the clone's `_basePath` to `mergePath(this._basePath, path)` [[c2]].
2. The clone is not an independent app: `#clone()` passes the parent's `router` to the new instance and sets `clone.routes = this.routes`, so it shares the parent's router and route list; it also gets the parent's error and not-found handlers [[c3]].
3. `route()` then goes through `app.routes`, the routes registered on the sub-app [[c1]]. If the sub-app has its own error handler (its `errorHandler` is not the default), the route handler is wrapped so that this error handler is active while it runs (`c.errorHandler` is set and restored, and `compose([], app.errorHandler)` handles errors) [[c1]].
4. For each route it calls `subApp.#addRoute(r.method, r.path, handler, r.basePath)` [[c1]]. `#addRoute()` puts the clone's `_basePath` in front of the path (`mergePath`), adds `[handler, route]` to `this.router` and appends the route to `this.routes` [[c4]]. Both are the parent's objects, so the route is registered in the parent app: a sub-app `GET /user` mounted with `app.route('/api', sub)` answers `GET /api/user` [[c1]][[c4]].
5. `route()` returns the parent app (`return this`), so calls can be chained [[c1]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `src/hono-base.ts:199-250` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/hono-base.ts#L199-L250))

```ts
 199    /**
 200     * `.route()` allows grouping other Hono instance in routes.
 201     *
 202     * @see {@link https://hono.dev/docs/api/routing#grouping}
 203     *
 204     * @param {string} path - base Path
 205     * @param {Hono} app - other Hono instance
 206     * @returns {Hono} routed Hono instance
 207     *
 208     * @example
 209     * ```ts
 210     * const app = new Hono()
 211     * const app2 = new Hono()
 212     *
 213     * app2.get("/user", (c) => c.text("user"))
 214     * app.route("/api", app2) // GET /api/user
 215     * ```
 216     */
 217    route<
 218      SubPath extends string,
 219      SubEnv extends Env,
 220      SubSchema extends Schema,
 221      SubBasePath extends string,
 222      SubCurrentPath extends string,
 223    >(
 224      path: SubPath,
 225      app: Hono<SubEnv, SubSchema, SubBasePath, SubCurrentPath>
 226    ): Hono<E, MergeSchemaPath<SubSchema, MergePath<BasePath, SubPath>> | S, BasePath, CurrentPath> {
 227      const subApp = this.basePath(path)
 228      app.routes.map((r) => {
 229        let handler
 230        if (app.errorHandler === errorHandler) {
 231          handler = r.handler
 232        } else {
 233          handler = async (c: Context, next: Next) => {
 234            // `c.errorHandler` is read-only for users
 235            const writable = c as { errorHandler: ErrorHandler | undefined }
 236            const outer = c.errorHandler
 237            writable.errorHandler = app.errorHandler as ErrorHandler
 238            try {
 239              return (await compose([], app.errorHandler)(c, () => r.handler(c, next))).res
 240            } finally {
 241              writable.errorHandler = outer
 242            }
 243          }
 244          ;(handler as any)[COMPOSED_HANDLER] = r.handler
 245        }
 246  
 247        subApp.#addRoute(r.method, r.path, handler, r.basePath)
 248      })
 249      return this
 250    }
```

**c2** `src/hono-base.ts:252-271` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/hono-base.ts#L252-L271))

```ts
 252    /**
 253     * `.basePath()` allows base paths to be specified.
 254     *
 255     * @see {@link https://hono.dev/docs/api/routing#base-path}
 256     *
 257     * @param {string} path - base Path
 258     * @returns {Hono} changed Hono instance
 259     *
 260     * @example
 261     * ```ts
 262     * const api = new Hono().basePath('/api')
 263     * ```
 264     */
 265    basePath<SubPath extends string>(
 266      path: SubPath
 267    ): Hono<E, S, MergePath<BasePath, SubPath>, MergePath<BasePath, SubPath>> {
 268      const subApp = this.#clone()
 269      subApp._basePath = mergePath(this._basePath, path)
 270      return subApp
 271    }
```

**c3** `src/hono-base.ts:184-193` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/hono-base.ts#L184-L193))

```ts
 184    #clone(): Hono<E, S, BasePath, CurrentPath> {
 185      const clone = new Hono<E, S, BasePath, CurrentPath>({
 186        router: this.router,
 187        getPath: this.getPath,
 188      })
 189      clone.errorHandler = this.errorHandler
 190      clone.#notFoundHandler = this.#notFoundHandler
 191      clone.routes = this.routes
 192      return clone
 193    }
```

**c4** `src/hono-base.ts:316-333` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/hono-base.ts#L316-L333))

```ts
 316    #addRoute(method: string, path: string, handler: H, baseRoutePath?: string): void {
 317      // eslint-disable-next-line @typescript-eslint/no-explicit-any
 318      const parts: H[] | undefined = (handler as any)[HANDLER_PARTS]
 319      if (parts) {
 320        parts.forEach((part) => this.#addRoute(method, path, part, baseRoutePath))
 321        return
 322      }
 323      path = mergePath(this._basePath, path)
 324      const r: RouterRoute = {
 325        basePath:
 326          baseRoutePath !== undefined ? mergePath(this._basePath, baseRoutePath) : this._basePath,
 327        path,
 328        method,
 329        handler,
 330      }
 331      this.router.add(method, path, [handler, r])
 332      this.routes.push(r)
 333    }
```

</details>

## scrapy/scrapy @ `7fe6b3c90a27`

### scrapy-flow

**Kaynak:** Hazırlanmış ve gözden geçirilmiş yanıt · **Durum:** onaylandı (2027-01-01)

> Gözden geçirme: Rewritten as spider -> engine -> scheduler -> engine -> downloader -> response, every step with its code; the TR draft missed the scheduler step. 2027-01-01 review: step 3 now says an unserializable request also goes to the memory queue (_dqpush() returns False, c16); step 5 now separates the request's own delay meta wait (_delay_request(), c17) from the slot download delay applied in _process_queue() (c18). 2027-01-01 second review: the log mention was removed from step 3 (the warning is logged only with SCHEDULER_DEBUG, default False).

**TR:** Scrapy'de bir istek örümcekten engine, scheduler ve downloader üzerinden nasıl geçiyor?

Bir istek örümcek → engine → scheduler → engine → downloader yolunu izler; yanıt engine üzerinden örümceğin callback'ine döner.

1. **Örümcek → engine.** Engine, `_process_start_next()` içinde `Spider.start()` çıktısını okur; gelen her `Request` `self.crawl()` ile işlenir (item'lar item pipeline'larına gider) [[c1]].
2. **Engine → scheduler.** `crawl()`, `_schedule_request()` fonksiyonunu çağırır ve döngünün bir sonraki adımını planlar [[c2]]. `_schedule_request()` önce `request_scheduled` sinyalini gönderir (bir dinleyici `IgnoreRequest` ile isteği düşürebilir), sonra `scheduler.enqueue_request(request)` ile isteği scheduler'a ekler; scheduler isteği kabul etmezse `request_dropped` sinyali gönderilir [[c3]].
3. **Scheduler içinde.** `enqueue_request()` önce yinelenen istek filtresine sorar (`dont_filter` yoksa), sonra isteği `_dqpush()` ile disk kuyruğuna koymayı dener. Disk kuyruğu yoksa ya da istek serileştirilemiyorsa `_dqpush()` `False` döner (serileştirme hatası `scheduler/unserializable` sayacına eklenir); iki durumda da istek `_mqpush()` ile bellek kuyruğuna konur [[c4]][[c16]].
4. **Scheduler → engine.** Engine geri çekilmesi gerekmediği sürece `_start_scheduled_requests()` içinde `_start_scheduled_request()` fonksiyonunu çağırmaya devam eder [[c5]]. Bu fonksiyon sıradaki isteği `scheduler.next_request()` ile alır (bellek ve disk kuyruklarındaki en yüksek öncelikli istek) ve `_download(request)` adımını başlatır [[c6]][[c7]].
5. **Engine → downloader.** `_download()`, `downloader.fetch(request)` çağırır; sonuç bir yanıtsa loglar ve `response_received` sinyalini gönderir [[c8]]. `Downloader.fetch()`, downloader middleware'lerini `middleware.download_async(self._enqueue_request, request)` ile çalıştırır [[c9]]: önce `process_request` metotları, sonra indirme, ardından `process_response` [[c10]]. `_enqueue_request()` önce `_delay_request()` çağırır; bu fonksiyon yalnızca isteğin kendi `delay` meta süresini, istek bir slot almadan önce bekler [[c11]][[c17]]. Sonra isteği indirme slotunun kuyruğuna koyar ve `_process_queue()` çağırır [[c11]]. Slotun indirme gecikmesi `_process_queue()` içinde uygulanır: slotun son isteğinden bu yana `slot.download_delay()` süresi geçmediyse kuyruk işleme `call_later` ile ertelenir [[c18]].
6. **Yanıt → engine → örümcek.** Sonucu `_handle_downloader_output()` alır: bir `Request` ise (örneğin bir middleware'den gelen yönlendirme) yeniden `crawl()` ile işlenir, bir yanıtsa `scraper.enqueue_scrape()` fonksiyonuna verilir [[c12]]. Scraper, örümcek middleware'lerini çalıştırır ve isteğin callback'ini, callback yoksa `spider._parse` metodunu çağırır [[c13]][[c14]].
7. **Başa dönüş.** Callback'in ürettiği yeni istekler yeniden `engine.crawl()` fonksiyonuna verilir ve aynı döngüye girer [[c15]].

**EN:** How does a request travel from the spider through the engine, scheduler and downloader in Scrapy?

A request goes spider → engine → scheduler → engine → downloader, and the response comes back through the engine to the spider callback.

1. **Spider → engine.** The engine reads `Spider.start()` in `_process_start_next()`; every `Request` it yields is passed to `self.crawl()` (items go to the item pipelines) [[c1]].
2. **Engine → scheduler.** `crawl()` calls `_schedule_request()` and schedules the next loop iteration [[c2]]. `_schedule_request()` sends the `request_scheduled` signal (a handler can drop the request with `IgnoreRequest`) and calls `scheduler.enqueue_request(request)`; if the scheduler refuses it, the `request_dropped` signal is sent [[c3]].
3. **Inside the scheduler.** `enqueue_request()` asks the duplicate filter first (unless `dont_filter`), then tries the disk queue with `_dqpush()`. `_dqpush()` returns `False` when there is no disk queue or when the request cannot be serialized (counted in `scheduler/unserializable`); in both cases the request goes to the memory queue with `_mqpush()` [[c4]][[c16]].
4. **Scheduler → engine.** While the engine does not need to back out, `_start_scheduled_requests()` keeps calling `_start_scheduled_request()` [[c5]]. That method takes the next request with `scheduler.next_request()` (the highest priority from the memory and disk queues) and starts `_download(request)` [[c6]][[c7]].
5. **Engine → downloader.** `_download()` calls `downloader.fetch(request)` and, for a response, logs it and sends the `response_received` signal [[c8]]. `Downloader.fetch()` runs the downloader middlewares through `middleware.download_async(self._enqueue_request, request)` [[c9]]: `process_request` methods first, then the download itself, then `process_response` [[c10]]. `_enqueue_request()` first calls `_delay_request()`, which waits only for the request's own `delay` meta deadline, before the request takes a slot [[c11]][[c17]]. It then puts the request into its download slot's queue and calls `_process_queue()` [[c11]]. The slot's download delay is applied in `_process_queue()`: if `slot.download_delay()` has not passed since the slot's last request, processing is postponed with `call_later` [[c18]].
6. **Response → engine → spider.** `_handle_downloader_output()` gets the result: a `Request` (for example a redirect from a middleware) goes back to `crawl()`, a response goes to `scraper.enqueue_scrape()` [[c12]]. The scraper runs the spider middlewares and calls the request's callback, or `spider._parse` when there is none [[c13]][[c14]].
7. **Back to the start.** Requests yielded by the callback are passed to `engine.crawl()` again, so they enter the same loop [[c15]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `scrapy/core/engine.py:464-506` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L464-L506))

```py
 464      async def _process_start_next(self) -> None:
 465          """Processes the next item or request from Spider.start().
 466  
 467          If a request, it is scheduled. If an item, it is sent to item
 468          pipelines.
 469          """
 470          assert self._start is not None
 471          # Lets Request.__await__() find this crawler while Spider.start() runs.
 472          with _active_crawler_scope(self.crawler):
 473              try:
 474                  item_or_request = await anext(self._start)
 475              except StopAsyncIteration:
 476                  self._start = None
 477              except CloseSpider as exception:
 478                  self._start = None
 479                  _schedule_coro(
 480                      self.close_spider_async(
 481                          reason=exception.reason or "cancelled", error=exception.error
 482                      )
 483                  )
 484              except Exception as exception:
 485                  self._start = None
 486                  self._start_error = True
 487                  logger.exception("Error while reading start items and requests")
 488                  self.signals.send_catch_log(
 489                      signal=signals.spider_error,
 490                      failure=Failure(),
 491                      response=None,
 492                      spider=self.spider,
 493                  )
 494                  self.crawler.stats.inc_value("spider_exceptions/count")
 495                  self.crawler.stats.inc_value(
 496                      f"spider_exceptions/{type(exception).__name__}"
 497                  )
 498              else:
 499                  if not self.spider:
 500                      return  # spider already closed
 501                  if isinstance(item_or_request, Request):
 502                      self.crawl(item_or_request)
 503                  else:
 504                      assert self._slot is not None
 505                      self._scraper._start_itemproc_nowait(item_or_request)
 506                      self._slot.nextcall.schedule()
```

**c2** `scrapy/core/engine.py:658-665` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L658-L665))

```py
 658      def crawl(self, request: Request) -> None:
 659          """Inject the request into the spider <-> downloader pipeline"""
 660          if self.spider is None:
 661              raise RuntimeError(f"No open spider to crawl: {request}")
 662          if self._drained():
 663              raise RuntimeError(f"Cannot crawl {request}: the spider is closing")
 664          self._schedule_request(request)
 665          self._slot.nextcall.schedule()  # type: ignore[union-attr]
```

**c3** `scrapy/core/engine.py:667-698` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L667-L698))

```py
 667      def _schedule_request(self, request: Request) -> None:
 668          _start_delay_countdown(request)
 669          request_scheduled_result = self.signals.send_catch_log(
 670              signals.request_scheduled,
 671              request=request,
 672              spider=self.spider,
 673              dont_log=IgnoreRequest,
 674          )
 675          for _, result in request_scheduled_result:
 676              if isinstance(result, IgnoreRequest):
 677                  return
 678          assert self._slot is not None
 679          if request.meta.get(
 680              "skip_dupefilter_once"
 681          ) and not _supports_skip_dupefilter_once(self._slot.scheduler):
 682              del request.meta["skip_dupefilter_once"]
 683              request.dont_filter = True
 684              if not self._warned_skip_dupefilter_once:
 685                  self._warned_skip_dupefilter_once = True
 686                  warnings.warn(
 687                      f"{global_object_name(type(self._slot.scheduler))} does "
 688                      f"not set supports_skip_dupefilter_once to True, so "
 689                      f"requests with the skip_dupefilter_once meta key get "
 690                      f"dont_filter=True instead, which requests derived from "
 691                      f"them inherit. Support for such schedulers is deprecated.",
 692                      ScrapyDeprecationWarning,
 693                      stacklevel=2,
 694                  )
 695          if not self._slot.scheduler.enqueue_request(request):
 696              self.signals.send_catch_log(
 697                  signals.request_dropped, request=request, spider=self.spider
 698              )
```

**c4** `scrapy/core/scheduler.py:424-450` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/scheduler.py#L424-L450))

```py
 424      def enqueue_request(self, request: Request) -> bool:
 425          """
 426          Unless the received request is filtered out by the Dupefilter, attempt to push
 427          it into the disk queue, falling back to pushing it into the memory queue.
 428  
 429          Increment the appropriate stats, such as: :stat:`scheduler/enqueued`,
 430          :stat:`scheduler/enqueued/disk`, :stat:`scheduler/enqueued/memory`.
 431  
 432          Return ``True`` if the request was stored successfully, ``False`` otherwise.
 433          """
 434          skip_dupefilter = request.meta.pop("skip_dupefilter_once", False)
 435          if (
 436              not request.dont_filter
 437              and not skip_dupefilter
 438              and self.df.request_seen(request)
 439          ):
 440              self.df.log(request, self.spider)
 441              return False
 442          dqok = self._dqpush(request)
 443          assert self.stats is not None
 444          if dqok:
 445              self.stats.inc_value("scheduler/enqueued/disk")
 446          else:
 447              self._mqpush(request)
 448              self.stats.inc_value("scheduler/enqueued/memory")
 449          self.stats.inc_value("scheduler/enqueued")
 450          return True
```

**c5** `scrapy/core/engine.py:538-548` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L538-L548))

```py
 538      def _start_scheduled_requests(self) -> None:
 539          if self._state is not EngineState.RUNNING or self.paused:
 540              return
 541          assert self._slot is not None
 542  
 543          while not self.needs_backout():
 544              if not self._start_scheduled_request():
 545                  break
 546  
 547          if self.spider_is_idle() and self._slot.close_if_idle:
 548              self._spider_idle()
```

**c6** `scrapy/core/engine.py:567-604` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L567-L604))

```py
 567      def _start_scheduled_request(self) -> bool:
 568          assert self._slot is not None  # typing
 569          assert self.spider is not None  # typing
 570  
 571          request = self._slot.scheduler.next_request()
 572          if request is None:
 573              self.signals.send_catch_log(signals.scheduler_empty)
 574              return False
 575  
 576          self._slot.add_request(request)
 577          d: Deferred[Response | Request] = self._download(request)
 578          d.addBoth(self._handle_downloader_output, request)
 579          d.addErrback(
 580              lambda f: logger.info(
 581                  "Error while handling downloader output",
 582                  exc_info=failure_to_exc_info(f),
 583                  extra={"spider": self.spider},
 584              )
 585          )
 586  
 587          d2: Deferred[None] = d.addBoth(partial(self._remove_request, request=request))
 588          d2.addErrback(
 589              lambda f: logger.info(
 590                  "Error while removing request from slot",
 591                  exc_info=failure_to_exc_info(f),
 592                  extra={"spider": self.spider},
 593              )
 594          )
 595          slot = self._slot
 596          d2.addBoth(lambda _: slot.nextcall.schedule())
 597          d2.addErrback(
 598              lambda f: logger.info(
 599                  "Error while scheduling new request",
 600                  exc_info=failure_to_exc_info(f),
 601                  extra={"spider": self.spider},
 602              )
 603          )
 604          return True
```

**c7** `scrapy/core/scheduler.py:452-474` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/scheduler.py#L452-L474))

```py
 452      def next_request(self) -> Request | None:
 453          """
 454          Return the :class:`~scrapy.Request` object with the highest
 455          :attr:`~scrapy.Request.priority` from the memory and disk queues,
 456          preferring the memory queue on a tie. Return ``None`` if there are no
 457          more enqueued requests.
 458  
 459          Increment the appropriate stats, such as: :stat:`scheduler/dequeued`,
 460          :stat:`scheduler/dequeued/disk`, :stat:`scheduler/dequeued/memory`.
 461          """
 462          request: Request | None = None
 463          assert self.stats is not None
 464          if not self._dqs_first():
 465              request = self.mqs.pop()
 466              if request is not None:
 467                  self.stats.inc_value("scheduler/dequeued/memory")
 468          if request is None:
 469              request = self._dqpop()
 470              if request is not None:
 471                  self.stats.inc_value("scheduler/dequeued/disk")
 472          if request is not None:
 473              self.stats.inc_value("scheduler/dequeued")
 474          return request
```

**c8** `scrapy/core/engine.py:737-779` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L737-L779))

```py
 737      @inlineCallbacks
 738      def _download(
 739          self, request: Request, *, unscheduled: bool = False
 740      ) -> Generator[Deferred[Any], Any, Response | Request]:
 741          assert self._slot is not None  # typing
 742          assert self.spider is not None
 743  
 744          if unscheduled and hasattr(self.downloader, "_add_unscheduled_request"):
 745              self.downloader._add_unscheduled_request(request)
 746  
 747          # Lets Request.__await__() find this crawler while the downloader
 748          # middlewares run.
 749          with _active_crawler_scope(self.crawler):
 750              try:
 751                  result: Response | Request
 752                  if self._downloader_fetch_needs_spider:
 753                      result = yield self.downloader.fetch(request, self.spider)
 754                  else:
 755                      result = yield self.downloader.fetch(request)
 756                  if not isinstance(result, (Response, Request)):
 757                      raise TypeError(
 758                          f"Incorrect type: expected Response or Request, got {type(result)}: {result!r}"
 759                      )
 760                  if isinstance(result, Response):
 761                      if result.request is None:
 762                          result.request = request
 763                      logkws = self.logformatter.crawled(
 764                          result.request, result, self.spider
 765                      )
 766                      if logkws is not None:
 767                          logger.log(
 768                              *logformatter_adapter(logkws),
 769                              extra={"spider": self.spider},
 770                          )
 771                      self.signals.send_catch_log(
 772                          signal=signals.response_received,
 773                          response=result,
 774                          request=result.request,
 775                          spider=self.spider,
 776                      )
 777                  return result
 778              finally:
 779                  self._slot.nextcall.schedule()
```

**c9** `scrapy/core/downloader/__init__.py:287-320` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/downloader/__init__.py#L287-L320))

```py
 287      @inlineCallbacks
 288      @_warn_spider_arg
 289      def fetch(
 290          self, request: Request, spider: Spider | None = None
 291      ) -> Generator[Deferred[Any], Any, Response | Request]:
 292          # Set on the first download, once there is an event loop or reactor
 293          # for response finalizers, which can run in any thread, to call back
 294          # into. close() unsets it.
 295          if (
 296              self._accepting_requests
 297              and self.middleware._on_unscheduled_response_release is None
 298          ):
 299              call_from_thread: Callable[[Callable[[], None]], object]
 300              if is_asyncio_available():
 301                  call_from_thread = _get_running_or_installed_loop().call_soon_threadsafe
 302              else:
 303                  from twisted.internet import reactor
 304  
 305                  call_from_thread = reactor.callFromThread
 306              self.middleware._on_unscheduled_response_release = lambda size: (
 307                  call_from_thread(partial(self._on_unscheduled_response_release, size))
 308              )
 309          self.active.add(request)
 310          self.middleware._count_rough_size(request)
 311          try:
 312              result: Response | Request = yield (
 313                  deferred_from_coro(
 314                      self.middleware.download_async(self._enqueue_request, request)
 315                  )
 316              )
 317              return result
 318          finally:
 319              self.active.remove(request)
 320              self.middleware._discount_rough_size(request)
```

**c10** `scrapy/core/downloader/_middleware.py:181-196` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/downloader/_middleware.py#L181-L196))

```py
 181      async def download_async(
 182          self,
 183          download_func: Callable[[Request], Coroutine[Any, Any, Response]],
 184          request: Request,
 185      ) -> Response | Request:
 186  
 187          try:
 188              result: Response | Request = await self._process_request(
 189                  request, download_func
 190              )
 191          except Exception as ex:
 192              await _process_pending_io()
 193              # either returns a request or response (which we pass to process_response())
 194              # or reraises the exception
 195              result, _ = await self._process_exception(ex, request)
 196          return await self._process_response(result, request)
```

**c11** `scrapy/core/downloader/__init__.py:479-509` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/downloader/__init__.py#L479-L509))

```py
 479      # passed as download_func into self.middleware.download() in self.fetch()
 480      async def _enqueue_request(self, request: Request) -> Response:
 481          await self._delay_request(request)
 482          if not self._accepting_requests:
 483              raise DownloadCancelledError(
 484                  "The downloader is shutting down and not accepting new requests"
 485              )
 486          key, slot = self._get_slot(request)
 487          # Requests derived from this one (redirects, retries) copy its meta.
 488          # The stamp tells a slot the downloader assigned, which they must
 489          # resolve again for their own URL, from one set by the user, which
 490          # they keep.
 491          previous: str | None = request.meta.get(self.DOWNLOAD_SLOT)
 492          if previous is None or previous == request.meta.get(_STAMPED_SLOT_META_KEY):
 493              request.meta[_STAMPED_SLOT_META_KEY] = key
 494          request.meta[self.DOWNLOAD_SLOT] = key
 495          slot.active.add(request)
 496          self.signals.send_catch_log(
 497              signal=signals.request_reached_downloader,
 498              request=request,
 499              spider=self.crawler.spider,
 500          )
 501          d: Deferred[Response] = Deferred()
 502          slot.queue.append((request, d))
 503          if request not in self.middleware._unscheduled_requests:
 504              slot._scheduled_queued += 1
 505          self._process_queue(slot)
 506          try:
 507              return await maybe_deferred_to_future(d)  # fired in _wait_for_download()
 508          finally:
 509              slot.active.remove(request)
```

**c12** `scrapy/core/engine.py:606-632` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L606-L632))

```py
 606      @inlineCallbacks
 607      def _handle_downloader_output(
 608          self, result: Request | Response | Failure, request: Request
 609      ) -> Generator[Deferred[Any], Any, None]:
 610          if (
 611              isinstance(result, Failure)
 612              and self._stop_mode == "fast"
 613              and result.check(
 614                  DownloadCancelledError,
 615                  CancelledError,
 616                  asyncio.exceptions.CancelledError,
 617              )
 618          ):
 619              return
 620  
 621          # downloader middleware can return requests (for example, redirects)
 622          if isinstance(result, Request):
 623              self.crawl(result)
 624              return
 625  
 626          try:
 627              yield self._scraper.enqueue_scrape(result, request)
 628          except Exception:
 629              assert self.spider is not None
 630              logger.exception(
 631                  "Error while enqueuing scrape", extra={"spider": self.spider}
 632              )
```

**c13** `scrapy/core/_scraper.py:250-310` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/_scraper.py#L250-L310))

```py
 250      async def _scrape(self, result: Response | Failure, request: Request) -> None:
 251          """Handle the downloaded response or failure through the spider callback/errback."""
 252          if not isinstance(result, (Response, Failure)):
 253              raise TypeError(
 254                  f"Incorrect type: expected Response or Failure, got {type(result)}: {result!r}"
 255              )
 256  
 257          # Lets Request.__await__() find this crawler for as long as the
 258          # callback, its spider middlewares and its item pipelines run.
 259          with _active_crawler_scope(self.crawler):
 260              output: Iterable[Any] | AsyncIterator[Any]
 261              if isinstance(result, Response):
 262                  try:
 263                      # call the spider middlewares and the request callback with the response
 264                      output = await self.spidermw.scrape_response_async(
 265                          self.call_spider_async, result, request
 266                      )
 267                  except Exception as spider_exc:
 268                      self._handle_spider_error(spider_exc, request, result)
 269                  else:
 270                      await self.handle_spider_output_async(output, request, result)
 271                  return
 272  
 273              if result.check(CloseSpider):
 274                  exc = result.value
 275                  assert isinstance(exc, CloseSpider)  # typing
 276                  _schedule_coro(
 277                      self.crawler.engine.close_spider_async(
 278                          reason=exc.reason or "cancelled", error=exc.error
 279                      )
 280                  )
 281                  return
 282  
 283              try:
 284                  # call the request errback with the downloader error and the
 285                  # spider middlewares with its output
 286                  output = await self.spidermw._scrape_failure_async(
 287                      self.call_spider_async, result, request
 288                  )
 289              except Exception as spider_exc:
 290                  # the errback didn't silence the exception
 291                  assert self.crawler.spider
 292                  if not result.check(IgnoreRequest):
 293                      logkws = self.logformatter.download_error(
 294                          result, request, self.crawler.spider
 295                      )
 296                      logger.log(
 297                          *logformatter_adapter(logkws),
 298                          extra={"spider": self.crawler.spider},
 299                          exc_info=failure_to_exc_info(result),
 300                      )
 301                  if spider_exc is not result.value:
 302                      # the errback raised a different exception, handle it
 303                      self._handle_spider_error(spider_exc, request, result)
 304              else:
 305                  await self.handle_spider_output_async(output, request, result)
 306              finally:
 307                  # Twisted keeps failures in frames of their own traceback, a
 308                  # reference cycle that would keep alive any response that those
 309                  # frames refer to.
 310                  clear_frames(result.tb)
```

**c14** `scrapy/core/_scraper.py:327-386` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/_scraper.py#L327-L386))

```py
 327      async def call_spider_async(
 328          self, result: Response | Failure, request: Request
 329      ) -> Iterable[Any] | AsyncIterator[Any]:
 330          """Call the request callback or errback with the response or failure.
 331  
 332          .. versionadded:: 2.13
 333          """
 334          await _process_pending_io_before_callback()
 335          assert self.crawler.spider
 336          if isinstance(result, Response):
 337              if getattr(result, "request", None) is None:
 338                  result.request = request
 339              assert result.request
 340              parent_id = result.request.id
 341              callback = result.request.callback or self.crawler.spider._parse
 342              warn_on_generator_with_return_value(self.crawler.spider, callback)
 343              output = callback(result, **result.request.cb_kwargs)
 344              if isinstance(output, Deferred):
 345                  warnings.warn(
 346                      f"{callback} returned a Deferred."
 347                      f" Returning Deferreds from spider callbacks is deprecated.",
 348                      ScrapyDeprecationWarning,
 349                      stacklevel=2,
 350                  )
 351          else:  # result is a Failure
 352              cast("FailureWithRequest", result).request = request
 353              parent_id = request.id
 354              if request.errback:
 355                  warn_on_generator_with_return_value(
 356                      self.crawler.spider, request.errback
 357                  )
 358                  output = request.errback(result)
 359              else:
 360                  output = result
 361              if isinstance(output, Failure):
 362                  assert output.value is not None
 363                  exception = output.value.with_traceback(output.tb)
 364                  # The traceback of the exception includes this frame, so these
 365                  # local variables would keep them in a reference cycle, and
 366                  # with them the response.
 367                  del result, output
 368                  try:
 369                      raise exception
 370                  finally:
 371                      del exception
 372              # else the errback returned actual output (like a callback),
 373              # which needs to be passed to iterate_spider_output()
 374              if isinstance(output, Deferred):
 375                  warnings.warn(
 376                      f"{request.errback} returned a Deferred."
 377                      f" Returning Deferreds from spider errbacks is deprecated.",
 378                      ScrapyDeprecationWarning,
 379                      stacklevel=2,
 380                  )
 381          if iscoroutine(output):
 382              output = await output
 383          output = await ensure_awaitable(iterate_spider_output(output))
 384          if isinstance(output, AsyncIterator):
 385              return _aset_parent_id(output, parent_id)
 386          return _set_parent_id(output, parent_id)
```

**c15** `scrapy/core/_scraper.py:483-495` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/_scraper.py#L483-L495))

```py
 483      async def _process_spidermw_output_async(
 484          self, output: Any, response: Response | Failure
 485      ) -> None:
 486          """Process each Request/Item (given in the output parameter) returned
 487          from the spider.
 488  
 489          Items are sent to the item pipelines, requests are scheduled.
 490          """
 491          if isinstance(output, Request):
 492              self.crawler.engine.crawl(request=output)
 493              return
 494          if output is not None:
 495              await self.start_itemproc_async(output, response=response)
```

**c16** `scrapy/core/scheduler.py:482-506` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/scheduler.py#L482-L506))

```py
 482      def _dqpush(self, request: Request) -> bool:
 483          if self.dqs is None:
 484              return False
 485          try:
 486              self.dqs.push(request)
 487          except ValueError as e:  # non serializable request
 488              if self.logunser:
 489                  msg = (
 490                      "Unable to serialize request: %(request)s - reason:"
 491                      " %(reason)s - no more unserializable requests will be"
 492                      " logged (stats being collected)"
 493                  )
 494                  logger.warning(
 495                      msg,
 496                      {"request": request, "reason": e},
 497                      exc_info=True,
 498                      extra={"spider": self.spider},
 499                  )
 500                  self.logunser = False
 501              assert self.stats is not None
 502              self.stats.inc_value("scheduler/unserializable")
 503              return False
 504          finally:
 505              self._sync_dqs_state()
 506          return True
```

**c17** `scrapy/core/downloader/__init__.py:458-477` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/downloader/__init__.py#L458-L477))

```py
 458      async def _delay_request(self, request: Request) -> None:
 459          """Hold *request* until the deadline of its ``delay`` meta key.
 460  
 461          The wait happens before the request gets a slot, so it does not take a
 462          slot concurrency spot.
 463          """
 464          # A request that skipped the scheduler, e.g. one from
 465          # ExecutionEngine.download_async(), starts its countdown here.
 466          _start_delay_countdown(request)
 467          countdown = request.meta.pop(_DELAY_DEADLINE_META_KEY, None)
 468          if countdown is None:
 469              return
 470          delay, deadline = countdown
 471          # A deadline further away than the delay means the clock moved backwards
 472          # since it was set, which takes a crawl resumed from a disk queue, e.g.
 473          # on a machine with a lagging clock. Capping keeps the wait to what the
 474          # delay asked for.
 475          wait = min(deadline - time(), delay)
 476          if wait > 0:
 477              await sleep(wait)
```

**c18** `scrapy/core/downloader/__init__.py:511-552` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/downloader/__init__.py#L511-L552))

```py
 511      def _process_queue(self, slot: Slot) -> None:
 512          if slot.latercall:
 513              # block processing until slot.latercall is called
 514              return
 515  
 516          # Delay queue processing if a download_delay is configured
 517          now = monotonic()
 518          delay = slot.download_delay()
 519          if delay:
 520              penalty = delay - now + slot.lastseen
 521              if penalty > 0:
 522                  slot.latercall = call_later(penalty, self._latercall, slot)
 523                  return
 524  
 525          # Process enqueued requests if there are free slots to transfer for this slot
 526          while slot.queue and slot.free_transfer_slots() > 0:
 527              index = self._next_transfer_index(slot)
 528              if index is None:
 529                  break
 530              request, queue_dfd = slot.queue[index]
 531              del slot.queue[index]
 532              slot.lastseen = now
 533              # Do this immediately so that following free_transfer_slots() calls
 534              # account for this request.
 535              slot.transferring.add(request)
 536              if request in self.middleware._unscheduled_requests:
 537                  self._unscheduled_transfers += 1
 538                  self._unscheduled_rough_size += self.middleware._rough_size(request)
 539                  self._cancel_size_bypass()
 540              else:
 541                  slot._scheduled_queued -= 1
 542              download_dfd = deferred_from_coro(
 543                  self._wait_for_download(slot, request, queue_dfd)
 544              )
 545              assert isinstance(download_dfd, Deferred)
 546              self._download_tasks[request] = download_dfd
 547              download_dfd.addBoth(self._download_task_done, request)
 548              download_dfd.addBoth(self._release_unstarted, slot, request, queue_dfd)
 549              # prevent burst if inter-request delays were configured
 550              if delay:
 551                  self._process_queue(slot)
 552                  break
```

</details>

### scrapy-middleware-order

**Kaynak:** Hazırlanmış ve gözden geçirilmiş yanıt · **Durum:** onaylandı (2027-01-01)

> Gözden geçirme: Citations to the ordering code added (scrapy/utils/conf.py build_component_list, the manager, the _BASE merge); :setting:`...` markup removed.

**TR:** Scrapy downloader middleware'lerinin sırası nasıl belirleniyor?

Her downloader middleware'in bir sıra numarası vardır: Scrapy, `DOWNLOADER_MIDDLEWARES_BASE` ile sizin `DOWNLOADER_MIDDLEWARES` ayarınızı birleştirir ve sonucu bu numaraya göre sıralar [[c1]][[c2]][[c3]].

1. `DownloaderMiddlewareManager._get_mwlist_from_settings()`, `build_component_list(settings.get_component_priority_dict_with_base("DOWNLOADER_MIDDLEWARES"))` çağırır [[c1]].
2. `get_component_priority_dict_with_base()`, `DOWNLOADER_MIDDLEWARES_BASE` ile başlar (yerleşik middleware'ler ve `default_settings.py` içindeki numaraları), `DOWNLOADER_MIDDLEWARES` içindeki girdilerin bunları ezmesine izin verir (anahtarlar import yoluyla karşılaştırılır, aynı sınıf iki kez verilse de bir kez sayılır) ve değeri `None` olan girdileri atar; yerleşik bir middleware böyle kapatılır [[c4]][[c2]].
3. `build_component_list()`, her değerin sayı veya `None` olduğunu denetler, `None` değerleri çıkarır ve bileşenleri numaralarına göre küçükten büyüğe sıralı döndürür [[c3]].
4. Yönetici middleware'leri bu sırayla kaydeder: `process_request` metotları sona eklenir, bu yüzden küçük numaradan büyüğe doğru (engine'e en yakın olan önce) çalışır; `process_response` ve `process_exception` başa eklenir, bu yüzden ters sırada çalışır [[c5]].

**EN:** How is the order of Scrapy downloader middlewares decided?

Each downloader middleware has an order number: Scrapy merges `DOWNLOADER_MIDDLEWARES_BASE` with your `DOWNLOADER_MIDDLEWARES` and sorts the result by that number [[c1]][[c2]][[c3]].

1. `DownloaderMiddlewareManager._get_mwlist_from_settings()` calls `build_component_list(settings.get_component_priority_dict_with_base("DOWNLOADER_MIDDLEWARES"))` [[c1]].
2. `get_component_priority_dict_with_base()` starts from `DOWNLOADER_MIDDLEWARES_BASE` (the built-in middlewares and their numbers in `default_settings.py`), lets the entries of `DOWNLOADER_MIDDLEWARES` override them (keys are compared by import path, so the same class given twice counts once) and drops entries whose value is `None`; this is how a built-in middleware is disabled [[c4]][[c2]].
3. `build_component_list()` checks that every value is a number or `None`, removes the `None` values and returns the components sorted by their number, lowest first [[c3]].
4. The manager registers the middlewares in that order: `process_request` methods are appended, so they run from the lowest number to the highest (closest to the engine first); `process_response` and `process_exception` are added to the front, so they run in the reverse order [[c5]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `scrapy/core/downloader/_middleware.py:95-99` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/downloader/_middleware.py#L95-L99))

```py
  95      @classmethod
  96      def _get_mwlist_from_settings(cls, settings: BaseSettings) -> list[Any]:
  97          return build_component_list(
  98              settings.get_component_priority_dict_with_base("DOWNLOADER_MIDDLEWARES")
  99          )
```

**c2** `scrapy/settings/default_settings.py:351-410` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/settings/default_settings.py#L351-L410))

```py
 351  
 352  DOWNLOAD_VERIFY_CERTIFICATES = False
 353  
 354  DOWNLOADER = "scrapy.core.downloader.Downloader"
 355  
 356  DOWNLOADER_CLIENTCONTEXTFACTORY = "SENTINEL"
 357  DOWNLOADER_CLIENT_TLS_CIPHERS = "DEFAULT"
 358  DOWNLOADER_CLIENT_TLS_METHOD = "TLS"
 359  DOWNLOADER_CLIENT_TLS_VERBOSE_LOGGING = False
 360  
 361  DOWNLOADER_MIDDLEWARES: dict[str, int] = {}
 362  DOWNLOADER_MIDDLEWARES_BASE = {
 363      # Engine side
 364      "scrapy.downloadermiddlewares.offsite.OffsiteMiddleware": 50,
 365      "scrapy.downloadermiddlewares.robotstxt.RobotsTxtMiddleware": 100,
 366      "scrapy.downloadermiddlewares.uriuserinfo.UriUserInfoMiddleware": 200,
 367      "scrapy.downloadermiddlewares.httpauth.HttpAuthMiddleware": 300,
 368      "scrapy.downloadermiddlewares.downloadtimeout.DownloadTimeoutMiddleware": 350,
 369      "scrapy.downloadermiddlewares.defaultheaders.DefaultHeadersMiddleware": 400,
 370      "scrapy.downloadermiddlewares.useragent.UserAgentMiddleware": 500,
 371      "scrapy.downloadermiddlewares.retry.RetryMiddleware": 550,
 372      "scrapy.downloadermiddlewares.jsonvalidation.JsonValidationMiddleware": 560,
 373      "scrapy.downloadermiddlewares.redirect.MetaRefreshMiddleware": 580,
 374      "scrapy.downloadermiddlewares.httpcompression.HttpCompressionMiddleware": 590,
 375      "scrapy.downloadermiddlewares.redirect.RedirectMiddleware": 600,
 376      "scrapy.downloadermiddlewares.cookies.CookiesMiddleware": 700,
 377      "scrapy.downloadermiddlewares.httpproxy.HttpProxyMiddleware": 750,
 378      "scrapy.downloadermiddlewares.stats.DownloaderStats": 850,
 379      "scrapy.downloadermiddlewares.httpcache.HttpCacheMiddleware": 900,
 380      # Downloader side
 381  }
 382  DOWNLOADER_MIDDLEWARE_RESPONSE_EXCEPTIONS = False
 383  
 384  DOWNLOADER_STATS = True
 385  
 386  DUPEFILTER_CLASS = "scrapy.dupefilters.RFPDupeFilter"
 387  DUPEFILTER_DEBUG = False
 388  
 389  EDITOR = "vi"
 390  if sys.platform == "win32":
 391      EDITOR = "%s -m idlelib.idle"
 392  
 393  EVENT_LOOP_LAG_THRESHOLD = 10.0
 394  
 395  EXTENSIONS: dict[str, int] = {}
 396  EXTENSIONS_BASE = {
 397      "scrapy.extensions.corestats.CoreStats": 0,
 398      "scrapy.extensions.logcount.LogCount": 0,
 399      "scrapy.extensions.telnet.TelnetConsole": 0,
 400      "scrapy.extensions.memusage.MemoryUsage": 0,
 401      "scrapy.extensions.memdebug.MemoryDebugger": 0,
 402      "scrapy.extensions.closespider.CloseSpider": 0,
 403      "scrapy.extensions.feedexport.FeedExporter": 0,
 404      "scrapy.extensions.logstats.LogStats": 0,
 405      "scrapy.extensions.spiderstate.SpiderState": 0,
 406      "scrapy.extensions.throttle.AutoThrottle": 0,
 407      "scrapy.extensions.remote_control.RemoteControl": 0,
 408      "scrapy.extensions.event_loop_lag.EventLoopLagMonitor": 0,
 409  }
 410  
```

**c3** `scrapy/utils/conf.py:21-64` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/utils/conf.py#L21-L64))

```py
  21  def build_component_list(
  22      compdict: MutableMapping[Any, Any],
  23      *,
  24      convert: Callable[[Any], Any] = update_classpath,
  25  ) -> list[Any]:
  26      """Compose a component list from a :ref:`component priority dictionary
  27      <component-priority-dictionaries>`."""
  28  
  29      def _check_components(complist: Collection[Any]) -> None:
  30          if len({convert(c) for c in complist}) != len(complist):
  31              raise ValueError(
  32                  f"Some paths in {complist!r} convert to the same object, "
  33                  "please update your settings"
  34              )
  35  
  36      def _map_keys(compdict: Mapping[Any, Any]) -> BaseSettings | dict[Any, Any]:
  37          if isinstance(compdict, BaseSettings):
  38              compbs = BaseSettings()
  39              for k, v in compdict.items():
  40                  prio = compdict.getpriority(k)
  41                  assert prio is not None
  42                  if compbs.getpriority(convert(k)) == prio:
  43                      raise ValueError(
  44                          f"Some paths in {list(compdict.keys())!r} "
  45                          "convert to the same "
  46                          "object, please update your settings"
  47                      )
  48                  compbs.set(convert(k), v, priority=prio)
  49              return compbs
  50          _check_components(compdict)
  51          return {convert(k): v for k, v in compdict.items()}
  52  
  53      def _validate_values(compdict: Mapping[Any, Any]) -> None:
  54          """Fail if a value in the components dict is not a real number or None."""
  55          for name, value in compdict.items():
  56              if value is not None and not isinstance(value, numbers.Real):
  57                  raise ValueError(
  58                      f"Invalid value {value} for component {name}, "
  59                      "please provide a real number or None instead"
  60                  )
  61  
  62      _validate_values(compdict)
  63      compdict = without_none_values(_map_keys(compdict))
  64      return [k for k, v in sorted(compdict.items(), key=itemgetter(1))]
```

**c4** `scrapy/settings/__init__.py:358-405` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/settings/__init__.py#L358-L405))

```py
 358      def get_component_priority_dict_with_base(self, name: str) -> BaseSettings:
 359          """Get a composition of a component priority dictionary setting and
 360          its ``_BASE`` counterpart.
 361  
 362          Keys are resolved to their import path for deduplication and then
 363          restored to their latest input representation.
 364  
 365          :param name: name of the component priority dictionary setting
 366          :type name: str
 367          """
 368          if not isinstance(name, str):
 369              raise ValueError(f"Base setting key must be a string, got {name}")
 370  
 371          normalized_keys = {}
 372          obj_keys = set()
 373  
 374          def track_loaded_key(k: Any) -> None:
 375              if k not in obj_keys:
 376                  obj_keys.add(k)
 377                  return
 378              logger.warning(
 379                  f"Setting {name} contains multiple keys that refer to the "
 380                  f"same object: {global_object_name(k)}. Only the last one will "
 381                  f"be kept."
 382              )
 383  
 384          def normalize_key(key: Any) -> str:
 385              try:
 386                  loaded_key = load_object(key)
 387              except (ImportError, NameError, TypeError, ValueError) as exception:
 388                  raise ValueError(
 389                      f"Could not load {key!r}, a key of the {name} setting: "
 390                      f"{exception}. Fix its import path or remove the entry."
 391                  ) from exception
 392              import_path = global_object_name(loaded_key)
 393              normalized_keys[import_path] = key
 394              track_loaded_key(loaded_key)
 395              return import_path
 396  
 397          def restore_key(k: str) -> Any:
 398              return normalized_keys.get(k, k)
 399  
 400          result = dict(self[name + "_BASE"] or {})
 401          override = {normalize_key(k): v for k, v in (self[name] or {}).items()}
 402          result.update(override)
 403          return BaseSettings(
 404              {restore_key(k): v for k, v in result.items() if v is not None}
 405          )
```

**c5** `scrapy/core/downloader/_middleware.py:101-112` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/downloader/_middleware.py#L101-L112))

```py
 101      def _add_middleware(self, mw: Any) -> None:
 102          if hasattr(mw, "process_request"):
 103              self.methods["process_request"].append(mw.process_request)
 104              self._check_mw_method_spider_arg(mw.process_request)
 105          process_response = getattr(mw, "process_response", None)
 106          self.methods["process_response"].appendleft(process_response)
 107          if process_response is not None:
 108              self._check_mw_method_spider_arg(process_response)
 109          process_exception = getattr(mw, "process_exception", None)
 110          self.methods["process_exception"].appendleft(process_exception)
 111          if process_exception is not None:
 112              self._check_mw_method_spider_arg(process_exception)
```

</details>

### scrapy-dupefilter

**Kaynak:** Hazırlanmış ve gözden geçirilmiş yanıt · **Durum:** onaylandı (2027-01-01)

> Gözden geçirme: c5 used to show DiskDupeFilter; now based on RFPDupeFilter.request_seen, the fingerprint and default_settings.py:386. shell.py and test citations removed.

**TR:** Scrapy varsayılan DUPEFILTER_CLASS ile bir isteğin daha önce görüldüğüne nasıl karar veriyor?

Scrapy varsayılan olarak `scrapy.dupefilters.RFPDupeFilter` sınıfını kullanır (`DUPEFILTER_CLASS` ayarı) [[c1]]. Bir isteğin parmak izi filtrenin parmak izi kümesinde zaten varsa istek daha önce görülmüş sayılır.

1. Bir istek zamanlanırken `Scheduler.enqueue_request()`, istekte `dont_filter=True` veya `skip_dupefilter_once` meta anahtarı yoksa `self.df.request_seen(request)` çağırır. Sonuç `True` ise filtre isteği loglar, `enqueue_request()` `False` döner ve istek atılır [[c2]].
2. `RFPDupeFilter.request_seen()` parmak izini `_fingerprint()` ile hesaplar. Parmak izi `self._fingerprints` kümesindeyse `True` döner; değilse kümeye ekler (`JOBDIR` ayarlıysa `requests.seen` dosyasına da yazar) ve `False` döner [[c3]].
3. Parmak izini crawler'ın istek parmak izi üreticisi hesaplar; varsayılan `RequestFingerprinter`, `scrapy.utils.request.fingerprint()` fonksiyonunu çağırır [[c3]][[c4]].
4. `fingerprint()`; isteğin metodundan, kanonik URL'den (`canonicalize_url`, varsayılan olarak `#` sonrası atılır; `verbatim_url` meta anahtarı varsa URL olduğu gibi), hex'e çevrilmiş gövdeden ve yalnızca `include_headers` ile verilen başlıklardan (varsayılan: hiçbiri) bir JSON nesnesi kurar. URL şemasından farklı bir `download_handler` meta değeri de eklenir. Bu JSON'un (anahtarlar sıralı) SHA-1 özeti parmak izidir ve istek başına önbelleğe alınır [[c5]].

Yani metodu ve gövdesi aynı olup URL'leri yalnızca sorgu parametrelerinin sırası gibi farklarla ayrılan istekler yinelenen sayılır; başlıklar ve çerezler varsayılan olarak hesaba katılmaz [[c5]].

**EN:** With the default DUPEFILTER_CLASS, how does Scrapy decide that a request has already been seen?

By default Scrapy uses `scrapy.dupefilters.RFPDupeFilter` (the `DUPEFILTER_CLASS` setting) [[c1]]. A request counts as already seen when its fingerprint is already in the filter's set of fingerprints.

1. When a request is scheduled, `Scheduler.enqueue_request()` calls `self.df.request_seen(request)` unless the request has `dont_filter=True` or the `skip_dupefilter_once` meta key. If it returns `True`, the filter logs the request and `enqueue_request()` returns `False`, so the request is dropped [[c2]].
2. `RFPDupeFilter.request_seen()` computes the fingerprint with `_fingerprint()`. If it is already in `self._fingerprints` it returns `True`; otherwise it adds it (with `JOBDIR`, it also appends it to the `requests.seen` file) and returns `False` [[c3]].
3. The fingerprint comes from the crawler's request fingerprinter; the default `RequestFingerprinter` calls `scrapy.utils.request.fingerprint()` [[c3]][[c4]].
4. `fingerprint()` builds a JSON object from the request method, the canonical URL (`canonicalize_url`, without the fragment by default; the URL as given when the `verbatim_url` meta key is set), the body as hex and only the headers listed in `include_headers` (none by default). A `download_handler` meta value that differs from the URL scheme is added as well. The SHA-1 digest of this JSON (keys sorted) is the fingerprint, cached per request [[c5]].

So requests with the same method and body whose URLs differ only in, for example, the order of query parameters are duplicates; headers and cookies are ignored by default [[c5]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `scrapy/settings/default_settings.py:351-410` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/settings/default_settings.py#L351-L410))

```py
 351  
 352  DOWNLOAD_VERIFY_CERTIFICATES = False
 353  
 354  DOWNLOADER = "scrapy.core.downloader.Downloader"
 355  
 356  DOWNLOADER_CLIENTCONTEXTFACTORY = "SENTINEL"
 357  DOWNLOADER_CLIENT_TLS_CIPHERS = "DEFAULT"
 358  DOWNLOADER_CLIENT_TLS_METHOD = "TLS"
 359  DOWNLOADER_CLIENT_TLS_VERBOSE_LOGGING = False
 360  
 361  DOWNLOADER_MIDDLEWARES: dict[str, int] = {}
 362  DOWNLOADER_MIDDLEWARES_BASE = {
 363      # Engine side
 364      "scrapy.downloadermiddlewares.offsite.OffsiteMiddleware": 50,
 365      "scrapy.downloadermiddlewares.robotstxt.RobotsTxtMiddleware": 100,
 366      "scrapy.downloadermiddlewares.uriuserinfo.UriUserInfoMiddleware": 200,
 367      "scrapy.downloadermiddlewares.httpauth.HttpAuthMiddleware": 300,
 368      "scrapy.downloadermiddlewares.downloadtimeout.DownloadTimeoutMiddleware": 350,
 369      "scrapy.downloadermiddlewares.defaultheaders.DefaultHeadersMiddleware": 400,
 370      "scrapy.downloadermiddlewares.useragent.UserAgentMiddleware": 500,
 371      "scrapy.downloadermiddlewares.retry.RetryMiddleware": 550,
 372      "scrapy.downloadermiddlewares.jsonvalidation.JsonValidationMiddleware": 560,
 373      "scrapy.downloadermiddlewares.redirect.MetaRefreshMiddleware": 580,
 374      "scrapy.downloadermiddlewares.httpcompression.HttpCompressionMiddleware": 590,
 375      "scrapy.downloadermiddlewares.redirect.RedirectMiddleware": 600,
 376      "scrapy.downloadermiddlewares.cookies.CookiesMiddleware": 700,
 377      "scrapy.downloadermiddlewares.httpproxy.HttpProxyMiddleware": 750,
 378      "scrapy.downloadermiddlewares.stats.DownloaderStats": 850,
 379      "scrapy.downloadermiddlewares.httpcache.HttpCacheMiddleware": 900,
 380      # Downloader side
 381  }
 382  DOWNLOADER_MIDDLEWARE_RESPONSE_EXCEPTIONS = False
 383  
 384  DOWNLOADER_STATS = True
 385  
 386  DUPEFILTER_CLASS = "scrapy.dupefilters.RFPDupeFilter"
 387  DUPEFILTER_DEBUG = False
 388  
 389  EDITOR = "vi"
 390  if sys.platform == "win32":
 391      EDITOR = "%s -m idlelib.idle"
 392  
 393  EVENT_LOOP_LAG_THRESHOLD = 10.0
 394  
 395  EXTENSIONS: dict[str, int] = {}
 396  EXTENSIONS_BASE = {
 397      "scrapy.extensions.corestats.CoreStats": 0,
 398      "scrapy.extensions.logcount.LogCount": 0,
 399      "scrapy.extensions.telnet.TelnetConsole": 0,
 400      "scrapy.extensions.memusage.MemoryUsage": 0,
 401      "scrapy.extensions.memdebug.MemoryDebugger": 0,
 402      "scrapy.extensions.closespider.CloseSpider": 0,
 403      "scrapy.extensions.feedexport.FeedExporter": 0,
 404      "scrapy.extensions.logstats.LogStats": 0,
 405      "scrapy.extensions.spiderstate.SpiderState": 0,
 406      "scrapy.extensions.throttle.AutoThrottle": 0,
 407      "scrapy.extensions.remote_control.RemoteControl": 0,
 408      "scrapy.extensions.event_loop_lag.EventLoopLagMonitor": 0,
 409  }
 410  
```

**c2** `scrapy/core/scheduler.py:424-450` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/scheduler.py#L424-L450))

```py
 424      def enqueue_request(self, request: Request) -> bool:
 425          """
 426          Unless the received request is filtered out by the Dupefilter, attempt to push
 427          it into the disk queue, falling back to pushing it into the memory queue.
 428  
 429          Increment the appropriate stats, such as: :stat:`scheduler/enqueued`,
 430          :stat:`scheduler/enqueued/disk`, :stat:`scheduler/enqueued/memory`.
 431  
 432          Return ``True`` if the request was stored successfully, ``False`` otherwise.
 433          """
 434          skip_dupefilter = request.meta.pop("skip_dupefilter_once", False)
 435          if (
 436              not request.dont_filter
 437              and not skip_dupefilter
 438              and self.df.request_seen(request)
 439          ):
 440              self.df.log(request, self.spider)
 441              return False
 442          dqok = self._dqpush(request)
 443          assert self.stats is not None
 444          if dqok:
 445              self.stats.inc_value("scheduler/enqueued/disk")
 446          else:
 447              self._mqpush(request)
 448              self.stats.inc_value("scheduler/enqueued/memory")
 449          self.stats.inc_value("scheduler/enqueued")
 450          return True
```

**c3** `scrapy/dupefilters.py:72-176` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/dupefilters.py#L72-L176))

```py
  72  class RFPDupeFilter(BaseDupeFilter):
  73      """Duplicate request filtering class (:setting:`DUPEFILTER_CLASS`) that
  74      filters out requests with the canonical
  75      (:func:`w3lib.url.canonicalize_url`) :attr:`~scrapy.http.Request.url`,
  76      :attr:`~scrapy.http.Request.method` and :attr:`~scrapy.http.Request.body`.
  77  
  78      Job directory contents
  79      ======================
  80  
  81      .. warning:: The files that this class generates in the :ref:`job directory
  82          <job-dir>` are an implementation detail, and may change without a
  83          warning in a future version of Scrapy. Do not rely on the following
  84          information for anything other than debugging purposes.
  85  
  86      When using :setting:`JOBDIR`, seen fingerprints are tracked in a binary
  87      file named :file:`requests.seen` in the :ref:`job directory <job-dir>`,
  88      where each fingerprint is stored as its big-endian, 2-byte length followed
  89      by the fingerprint itself.
  90      """
  91  
  92      def __init__(
  93          self,
  94          path: str | None = None,
  95          debug: bool = False,
  96          *,
  97          fingerprinter: RequestFingerprinterProtocol | None = None,
  98      ) -> None:
  99          self.file = None
 100          self.fingerprinter: RequestFingerprinterProtocol = (
 101              fingerprinter or RequestFingerprinter()
 102          )
 103          self._fingerprints: set[bytes] = set()
 104          self.logdupes = True
 105          self.debug = debug
 106          self.logger = logging.getLogger(__name__)
 107          self._legacy_fingerprint = method_is_overridden(
 108              type(self), RFPDupeFilter, "request_fingerprint"
 109          )
 110          if self._legacy_fingerprint:
 111              warn(
 112                  "Overriding RFPDupeFilter.request_fingerprint() is deprecated,"
 113                  " set the REQUEST_FINGERPRINTER_CLASS setting instead.",
 114                  ScrapyDeprecationWarning,
 115                  stacklevel=2,
 116              )
 117          if path:
 118              self.file = Path(path, "requests.seen").open("a+b")
 119              self.file.seek(0)
 120              self._fingerprints.update(_read_fingerprints(self.file.read()))
 121  
 122      @property
 123      def fingerprints(self) -> frozenset[str]:
 124          warn(
 125              "RFPDupeFilter.fingerprints is deprecated.",
 126              ScrapyDeprecationWarning,
 127              stacklevel=2,
 128          )
 129          return frozenset(fp.hex() for fp in self._fingerprints)
 130  
 131      @classmethod
 132      def from_crawler(cls, crawler: Crawler) -> Self:
 133          debug = crawler.settings.getbool("DUPEFILTER_DEBUG")
 134          return cls(
 135              _job_dir(crawler.settings),
 136              debug,
 137              fingerprinter=crawler.request_fingerprinter,
 138          )
 139  
 140      def request_seen(self, request: Request) -> bool:
 141          fp = self._fingerprint(request)
 142          if fp in self._fingerprints:
 143              return True
 144          self._fingerprints.add(fp)
 145          if self.file:
 146              self.file.write(len(fp).to_bytes(_SIZE_BYTES, "big") + fp)
 147          return False
 148  
 149      def _fingerprint(self, request: Request) -> bytes:
 150          if self._legacy_fingerprint:
 151              return bytes.fromhex(self.request_fingerprint(request))
 152          return self.fingerprinter.fingerprint(request)
 153  
 154      def request_fingerprint(self, request: Request) -> str:
 155          """Returns a string that uniquely identifies the specified request."""
 156          return self.fingerprinter.fingerprint(request).hex()
 157  
 158      def close(self, reason: str) -> None:
 159          if self.file:
 160              self.file.close()
 161  
 162      def log(self, request: Request, spider: Spider) -> None:
 163          if self.debug:
 164              msg = "Filtered duplicate request: %(request)s (referer: %(referer)s)"
 165              args = {"request": request, "referer": referer_str(request)}
 166              self.logger.debug(msg, args, extra={"spider": spider})
 167          elif self.logdupes:
 168              msg = (
 169                  "Filtered duplicate request: %(request)s"
 170                  " - no more duplicates will be shown"
 171                  " (see DUPEFILTER_DEBUG to show all duplicates)"
 172              )
 173              self.logger.debug(msg, {"request": request}, extra={"spider": spider})
 174              self.logdupes = False
 175  
 176          spider.crawler.stats.inc_value("dupefilter/filtered")
```

**c4** `scrapy/utils/request.py:127-151` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/utils/request.py#L127-L151))

```py
 127  class RequestFingerprinter:
 128      """Default fingerprinter.
 129  
 130      .. versionchanged:: 2.20.0
 131         :reqmeta:`download_handler` is taken into account.
 132  
 133      It takes into account a canonical version
 134      (:func:`w3lib.url.canonicalize_url`) of :attr:`request.url
 135      <scrapy.Request.url>` and the values of :attr:`request.method
 136      <scrapy.Request.method>` and :attr:`request.body
 137      <scrapy.Request.body>`, unless :reqmeta:`verbatim_url` is true for that
 138      request. It also takes into account :reqmeta:`download_handler` when it
 139      does not match the URL scheme. It then generates an `SHA1
 140      <https://en.wikipedia.org/wiki/SHA-1>`_ hash.
 141      """
 142  
 143      @classmethod
 144      def from_crawler(cls, crawler: Crawler) -> Self:
 145          return cls(crawler)
 146  
 147      def __init__(self, crawler: Crawler | None = None):
 148          self._fingerprint = fingerprint
 149  
 150      def fingerprint(self, request: Request) -> bytes:
 151          return self._fingerprint(request)
```

**c5** `scrapy/utils/request.py:36-120` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/utils/request.py#L36-L120))

```py
  36  def fingerprint(
  37      request: Request,
  38      *,
  39      include_headers: Iterable[bytes | str] | None = None,
  40      keep_fragments: bool = False,
  41  ) -> bytes:
  42      """
  43      Return the request fingerprint.
  44  
  45      The request fingerprint is a hash that uniquely identifies the resource the
  46      request points to. For example, take the following two urls:
  47      ``http://www.example.com/query?id=111&cat=222``,
  48      ``http://www.example.com/query?cat=222&id=111``.
  49  
  50      Even though those are two different URLs both point to the same resource
  51      and are equivalent (i.e. they should return the same response).
  52  
  53      Another example are cookies used to store session ids. Suppose the
  54      following page is only accessible to authenticated users:
  55      ``http://www.example.com/members/offers.html``.
  56  
  57      Lots of sites use a cookie to store the session id, which adds a random
  58      component to the HTTP Request and thus should be ignored when calculating
  59      the fingerprint.
  60  
  61      For this reason, request headers are ignored by default when calculating
  62      the fingerprint. If you want to include specific headers use the
  63      include_headers argument, which is a list of Request headers to include.
  64  
  65      Also, servers usually ignore fragments in urls when handling requests,
  66      so they are also ignored by default when calculating the fingerprint.
  67      If you want to include them, set the keep_fragments argument to True
  68      (for instance when handling requests with a headless browser).
  69  
  70      keep_fragments is not a substitute for rendering JavaScript to reach
  71      content loaded based on the URL fragment; see
  72      :ref:`topics-dynamic-content` for that instead.
  73      """
  74      processed_include_headers: tuple[bytes, ...] | None = None
  75      if include_headers:
  76          processed_include_headers = tuple(
  77              to_bytes(h.lower()) for h in sorted(include_headers)
  78          )
  79      verbatim_url = bool(request.meta.get("verbatim_url"))
  80      effective_keep_fragments = keep_fragments and not verbatim_url
  81      # A handler ID matching the URL scheme is the one that would be used
  82      # anyway, so it is left out to keep such fingerprints unchanged.
  83      handler_id: str | None = request.meta.get("download_handler")
  84      if handler_id is not None and handler_id == urlparse_cached(request).scheme:
  85          handler_id = None
  86      cache = _fingerprint_cache.setdefault(request, {})
  87      cache_key = (
  88          processed_include_headers,
  89          effective_keep_fragments,
  90          verbatim_url,
  91          handler_id,
  92      )
  93      if cache_key not in cache:
  94          # To decode bytes reliably (JSON does not support bytes), regardless of
  95          # character encoding, we use bytes.hex()
  96          headers: dict[str, list[str]] = {}
  97          if processed_include_headers:
  98              for header in processed_include_headers:
  99                  if header in request.headers:
 100                      headers[header.hex()] = [
 101                          header_value.hex()
 102                          for header_value in request.headers.getlist(header)
 103                      ]
 104          if verbatim_url:
 105              url = request.url
 106          else:
 107              url = canonicalize_url(request.url, keep_fragments=keep_fragments)
 108          fingerprint_data = {
 109              "method": request.method,
 110              "url": url,
 111              "body": (request.body or b"").hex(),
 112              "headers": headers,
 113          }
 114          if handler_id is not None:
 115              fingerprint_data["download_handler"] = handler_id
 116          fingerprint_json = json.dumps(fingerprint_data, sort_keys=True)
 117          cache[cache_key] = hashlib.sha1(  # noqa: S324
 118              fingerprint_json.encode()
 119          ).digest()
 120      return cache[cache_key]
```

</details>

### scrapy-autothrottle

**Kaynak:** model yanıtı (`gemini-3.5-flash-lite`) · **Durum:** onaylandı (2026-12-28)

**TR:** Scrapy AutoThrottle indirme gecikmesini nasıl ayarlıyor?

Scrapy AutoThrottle eklentisi, indirilen yanıtların gecikme sürelerini ve hedef eşzamanlılığı hesaba katarak indirme gecikmelerini dinamik olarak ayarlar [[c1]][[c2]].

AutoThrottle gecikme ayarlama akışı şu adımlardan oluşur:

1. `AutoThrottle.__init__` metodu, `AUTOTHROTTLE_ENABLED` ayarı etkin değilse `NotConfigured` hatası fırlatır ve `AUTOTHROTTLE_TARGET_CONCURRENCY` değerinin sıfırdan büyük olup olmadığını kontrol eder [[c1]].
2. `AutoThrottle._spider_opened` metodu, örümcek açıldığında minimum ve maksimum gecikme sürelerini belirler ve indirici gecikmesini `_start_delay()` ile başlatır [[c1]].
3. Bir yanıt indirildiğinde `AutoThrottle._response_downloaded` metodu tetiklenir, ardından `_get_slot` ile istek yuvası (slot) alınır ve gecikme ile istek meta verileri kontrol edilir [[c1]].
4. `AutoThrottle._adjust_delay` metodu, hedef gecikmeyi `latency / self.target_concurrency` formülüyle hesaplar [[c1]].
5. Yeni gecikme, eski gecikme ile hedef gecikmenin ortalaması alınarak (`(slot.delay + target_delay) / 2.0`) hesaplanır ve ardından hedef gecikme ile maksimum değeri alınır [[c1]].
6. Hesaplanan gecikme, `self.mindelay` ve `self.maxdelay` sınırları arasında kısıtlanır [[c1]].
7. Yanıt durumu 200 olmadığında ve yeni gecikme eski gecikmeden küçük veya eşitse, gecikme ayarlanmadan işlem sonlandırılır [[c1]].
8. Aksi takdirde, `slot.delay` yeni gecikme değeriyle güncellenir [[c1]].

**EN:** How does Scrapy AutoThrottle adjust the download delay?

Scrapy's AutoThrottle extension adjusts download delays dynamically based on response latencies and target concurrency [[c1]][[c2]].

1. When a spider opens, `AutoThrottle._spider_opened` initializes `self.mindelay` via `AutoThrottle._min_delay()`, `self.maxdelay` via `AutoThrottle._max_delay()`, and sets the downloader's initial delay using `AutoThrottle._start_delay()` [[c1]].
2. When a response is downloaded, `AutoThrottle._response_downloaded` retrieves the download slot and response latency, checking whether adjustments are disabled [[c1]].
3. If the latency and slot are valid and `autothrottle_dont_adjust_delay` is not enabled, `AutoThrottle._adjust_delay` computes a `target_delay` as `latency / self.target_concurrency` [[c1]][[c2]].
4. A new delay is calculated as the average of the slot's current delay and the `target_delay`, taking the maximum of `target_delay` and that mean value [[c1]][[c2]].
5. The new delay is constrained between `self.mindelay` and `self.maxdelay` [[c1]][[c2]].
6. If the response status is not 200 and the new delay is smaller than the old delay, the adjustment is skipped to prevent error pages from improperly reducing the delay [[c1]][[c2]]. Otherwise, `slot.delay` is updated to the `new_delay` [[c1]].

> Sembol denetimi: TR tüm adlar atıf yapılan kodda var; EN tüm adlar atıf yapılan kodda var

<details><summary>Kaynak satırları</summary>

**c1** `scrapy/extensions/throttle.py:19-125` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/extensions/throttle.py#L19-L125))

```py
  19  class AutoThrottle:
  20      def __init__(self, crawler: Crawler):
  21          self.crawler: Crawler = crawler
  22          if not crawler.settings.getbool("AUTOTHROTTLE_ENABLED"):
  23              raise NotConfigured
  24  
  25          self.debug: bool = crawler.settings.getbool("AUTOTHROTTLE_DEBUG")
  26          self.target_concurrency: float = crawler.settings.getfloat(
  27              "AUTOTHROTTLE_TARGET_CONCURRENCY"
  28          )
  29          if self.target_concurrency <= 0.0:
  30              raise NotConfigured(
  31                  f"AUTOTHROTTLE_TARGET_CONCURRENCY "
  32                  f"({self.target_concurrency!r}) must be higher than 0."
  33              )
  34          crawler.signals.connect(self._spider_opened, signal=signals.spider_opened)
  35          crawler.signals.connect(
  36              self._response_downloaded, signal=signals.response_downloaded
  37          )
  38  
  39      @classmethod
  40      def from_crawler(cls, crawler: Crawler) -> Self:
  41          return cls(crawler)
  42  
  43      def _spider_opened(self, spider: Spider) -> None:
  44          self.mindelay = self._min_delay()
  45          self.maxdelay = self._max_delay()
  46          self.crawler.engine.downloader._delay = self._start_delay()
  47  
  48      def _min_delay(self) -> float:
  49          return self.crawler.settings.getfloat("DOWNLOAD_DELAY")
  50  
  51      def _max_delay(self) -> float:
  52          return self.crawler.settings.getfloat("AUTOTHROTTLE_MAX_DELAY")
  53  
  54      def _start_delay(self) -> float:
  55          return max(
  56              self.mindelay, self.crawler.settings.getfloat("AUTOTHROTTLE_START_DELAY")
  57          )
  58  
  59      def _response_downloaded(
  60          self, response: Response, request: Request, spider: Spider
  61      ) -> None:
  62          key, slot = self._get_slot(request, spider)
  63          latency = request.meta.get("download_latency")
  64          if (
  65              latency is None
  66              or slot is None
  67              or request.meta.get("autothrottle_dont_adjust_delay", False) is True
  68          ):
  69              return
  70  
  71          olddelay = slot.delay
  72          self._adjust_delay(slot, latency, response)
  73          if self.debug:
  74              diff = slot.delay - olddelay
  75              size = _body_size(response)
  76              conc = len(slot.transferring)
  77              logger.info(
  78                  "slot: %(slot)s | conc:%(concurrency)2d | "
  79                  "delay:%(delay)5d ms (%(delaydiff)+d) | "
  80                  "latency:%(latency)5d ms | size:%(size)6d bytes",
  81                  {
  82                      "slot": key,
  83                      "concurrency": conc,
  84                      "delay": slot.delay * 1000,
  85                      "delaydiff": diff * 1000,
  86                      "latency": latency * 1000,
  87                      "size": size,
  88                  },
  89                  extra={"spider": spider},
  90              )
  91  
  92      def _get_slot(
  93          self, request: Request, spider: Spider
  94      ) -> tuple[str | None, Slot | None]:
  95          key: str | None = request.meta.get("download_slot")
  96          if key is None:
  97              return None, None
  98          return key, self.crawler.engine.downloader.slots.get(key)
  99  
 100      def _adjust_delay(self, slot: Slot, latency: float, response: Response) -> None:
 101          """Define delay adjustment policy"""
 102  
 103          # If a server needs `latency` seconds to respond then
 104          # we should send a request each `latency/N` seconds
 105          # to have N requests processed in parallel
 106          target_delay = latency / self.target_concurrency
 107  
 108          # Adjust the delay to make it closer to target_delay
 109          new_delay = (slot.delay + target_delay) / 2.0
 110  
 111          # If target delay is bigger than old delay, then use it instead of mean.
 112          # It works better with problematic sites.
 113          new_delay = max(target_delay, new_delay)
 114  
 115          # Make sure self.mindelay <= new_delay <= self.maxdelay
 116          new_delay = min(max(self.mindelay, new_delay), self.maxdelay)
 117  
 118          # Dont adjust delay if response status != 200 and new delay is smaller
 119          # than old one, as error pages (and redirections) are usually small and
 120          # so tend to reduce latency, thus provoking a positive feedback by
 121          # reducing delay instead of increase.
 122          if response.status != 200 and new_delay <= slot.delay:
 123              return
 124  
 125          slot.delay = new_delay
```

**c2** `docs/topics/autothrottle.rst:51-110` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/docs/topics/autothrottle.rst#L51-L110))

```rst
  51  
  52  AutoThrottle doesn't have these issues.
  53  
  54  Throttling algorithm
  55  ====================
  56  
  57  AutoThrottle algorithm adjusts download delays based on the following rules:
  58  
  59  1. spiders always start with a download delay of
  60     :setting:`AUTOTHROTTLE_START_DELAY`;
  61  2. when a response is received, the target download delay is calculated as
  62     ``latency / N`` where ``latency`` is a latency of the response,
  63     and ``N`` is :setting:`AUTOTHROTTLE_TARGET_CONCURRENCY`.
  64  3. download delay for next requests is set to the average of previous
  65     download delay and the target download delay;
  66  4. latencies of non-200 responses are not allowed to decrease the delay;
  67  5. download delay can't become less than :setting:`DOWNLOAD_DELAY` or greater
  68     than :setting:`AUTOTHROTTLE_MAX_DELAY`
  69  
  70  .. note:: The AutoThrottle extension honours the standard Scrapy settings for
  71     concurrency and delay. This means that it will respect
  72     :setting:`CONCURRENT_REQUESTS_PER_DOMAIN` and
  73     never set a download delay lower than :setting:`DOWNLOAD_DELAY`.
  74  
  75  .. _download-latency:
  76  
  77  In Scrapy, the download latency is measured as the time elapsed between
  78  sending the request and receiving the HTTP headers.
  79  
  80  Note that these latencies are very hard to measure accurately in a cooperative
  81  multitasking environment because Scrapy may be busy processing a spider
  82  callback, for example, and unable to attend downloads. However, these latencies
  83  should still give a reasonable estimate of how busy Scrapy (and ultimately, the
  84  server) is, and this extension builds on that premise.
  85  
  86  .. reqmeta:: autothrottle_dont_adjust_delay
  87  
  88  Prevent specific requests from triggering slot delay adjustments
  89  ================================================================
  90  
  91  .. versionadded:: 2.12.0
  92  
  93  AutoThrottle adjusts the delay of download slots based on the latencies of
  94  responses that belong to that download slot. The only exceptions are non-200
  95  responses, which are only taken into account to increase that delay, but
  96  ignored if they would decrease that delay.
  97  
  98  You can also set the ``autothrottle_dont_adjust_delay`` request metadata key to
  99  ``True`` in any request to prevent its response latency from impacting the
 100  delay of its download slot:
 101  
 102  .. code-block:: python
 103  
 104      from scrapy import Request
 105  
 106      Request("https://example.com", meta={"autothrottle_dont_adjust_delay": True})
 107  
 108  Note, however, that AutoThrottle still determines the starting delay of every
 109  download slot. If you want AutoThrottle not to impact a download slot at all,
 110  in addition to setting this meta key in all requests that use that download
```

</details>
