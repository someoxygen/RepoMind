# Kayıtlı yanıtlar (Aşama 5, onay bekliyor)

Canlı yanıt kapalıyken (günlük kota dolduğunda veya canlı sorunun kapalı olduğu bölgelerde) gösterilecek yanıtların taslağı. Her demo repo için 4 soru, TR ve EN.

- Üretim yolu: `answer.v3`, aynı arama ve bağlam, model `gemini-3.5-flash-lite` (sabitlendi). Ham denemeler: `evals/saved/drafts.jsonl` (üzerine yazılmaz); birleşik veri: `evals/saved/answers.json`.
- TR ve EN yanıtlar ayrı üretildi; atıflar tek listede birleştirildi (`demo_questions.citations` tek liste tutar), işaretler yeniden numaralandı.
- **Durum: taslak.** `demo_questions` tablosuna yazılmadı; onayınızdan sonra `demo:publish` (Aşama 6) ile yayımlanacak.

## axios/axios @ `336118113ba9`

### axios-adapters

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

**TR:** axios'ta istek ve yanıt interceptor'ları hangi sırayla çalışıyor?

Axios, istek (request) interceptor'larını varsayılan olarak sondan ekneye doğru ters sırada (LIFO), yanıt (response) interceptor'larını ise eklendikleri sırayla (FIFO) çalıştırır [[c1]][[c2]][[c3]]. İstek interceptor'larının sırası `transitional.legacyInterceptorReqResOrdering` ayarına bağlıdır; bu ayar `lib/defaults/transitional.js` içinde `true` olarak tanımlanmıştır [[c1]][[c4]].

İstek ve yanıt zincirlerinin çalışma adımları şu şekildedir:

1. `Axios` nesnesinin `this.interceptors.request` yöneticisi `forEach` yöntemiyle taranır [[c5]][[c1]].
2. Her bir istek interceptor'ı için `interceptor.runWhen` fonksiyonu varsa kontrol edilir; eğer `false` döndürürse interceptor atlanır [[c5]][[c1]].
3. `transitional.legacyInterceptorReqResOrdering` değerine (varsayılanı `true`) bağlı olarak, `requestInterceptorChain` dizisine interceptor'lar `unshift` (ters sıra) veya `push` (eklenme sırası) yöntemiyle eklenir [[c1]][[c4]].
4. Yanıt interceptor'ları `this.interceptors.response.forEach` kullanılarak sırayla `responseInterceptorChain` dizisine `push` edilir [[c1]].
5. İstek interceptor'larının eşzamanlı (synchronous) olup olmadığına bağlı olarak zincir `Promise` yapılarıyla veya senkron bir `while` döngüsüyle yürütülür [[c1]].

**EN:** In what order do axios request and response interceptors run?

Request interceptors run in reverse order (LIFO) by default, whereas response interceptors run in the order they were added (FIFO) [[c2]].

1. When a request is dispatched, axios iterates over the request interceptors registered in `this.interceptors.request` [[c5]][[c1]].
2. Each interceptor's transitional option `legacyInterceptorReqResOrdering` (defaulting to `true` as defined in `lib/defaults/transitional.js`) determines how they are accumulated [[c1]][[c4]].
3. Under the default legacy ordering (`legacyInterceptorReqResOrdering: true`), request interceptors are added to the front of the chain using `Array.prototype.unshift`, causing them to execute in reverse order (last added, first run) [[c1]][[c2]][[c4]]. If `legacyInterceptorReqResOrdering` is set to `false`, they are added with `Array.prototype.push` and execute in forward order [[c1]][[c6]][[c7]].
4. Response interceptors registered in `this.interceptors.response` are always pushed into the response chain using `Array.prototype.push`, ensuring they execute in the order they were added (FIFO) [[c1]][[c2]].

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

**c3** `README.md:1501-1560` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/README.md#L1501-L1560))

```md
1501  
1502  ```js
1503  const instance = axios.create();
1504  
1505  const interceptor = (id) => (base) => {
1506    console.log(id);
1507    return base;
1508  };
1509  
1510  instance.interceptors.request.use(interceptor('Request Interceptor 1'));
1511  instance.interceptors.request.use(interceptor('Request Interceptor 2'));
1512  instance.interceptors.request.use(interceptor('Request Interceptor 3'));
1513  instance.interceptors.response.use(interceptor('Response Interceptor 1'));
1514  instance.interceptors.response.use(interceptor('Response Interceptor 2'));
1515  instance.interceptors.response.use(interceptor('Response Interceptor 3'));
1516  
1517  await instance.get('/user');
1518  
1519  // Console output for a successful request with the default ordering:
1520  // Request Interceptor 3
1521  // Request Interceptor 2
1522  // Request Interceptor 1
1523  // Response Interceptor 1
1524  // Response Interceptor 2
1525  // Response Interceptor 3
1526  ```
1527  
1528  ### Multiple interceptors
1529  
1530  When a response is fulfilled and multiple response interceptors are registered:
1531  
1532  - Each interceptor runs in registration order.
1533  - Each interceptor receives the result from the previous interceptor.
1534  - The chain returns the result from the last interceptor.
1535  - If a fulfillment interceptor throws, Axios skips the next fulfillment interceptor and calls the next rejection interceptor.
1536  - After the error is caught, later fulfillment interceptors run again, just like in a promise chain.
1537  
1538  Read [the interceptor tests](./tests/browser/interceptors.browser.test.js) to see all this in code.
1539  
1540  ## Error types
1541  
1542  Axios error messages include details that can help you debug the request.
1543  
1544  Axios errors use this structure:
1545  | Property | Definition |
1546  | -------- | ---------- |
1547  | message | A quick summary of the error message and the status it failed with. |
1548  | name | The error name: usually `AxiosError`, `CanceledError` for cancellations, or the original name of a wrapped error. Use `axios.isAxiosError(error)` to identify Axios errors and `axios.isCancel(error)` to detect cancellations. |
1549  | stack | Stack trace for the error. |
1550  | config | An axios config object with specific instance configurations defined by the user from when the request was made |
1551  | code | Axios error code. The table below lists internal Axios error codes. |
1552  | status | HTTP response status code. See [here](https://en.wikipedia.org/wiki/List_of_HTTP_status_codes) for common HTTP response status code meanings.
1553  
1554  These are the internal Axios error codes:
1555  
1556  | Code                      | Definition                                                                                                                                                                                                                                                                                                                                                                                     |
1557  | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
1558  | ERR_BAD_OPTION_VALUE      | Invalid value provided in axios configuration.                                                                                                                                                                                                                                                                                                                                                 |
1559  | ERR_BAD_OPTION            | Invalid option provided in axios configuration.                                                                                                                                                                                                                                                                                                                                                |
1560  | ERR_NOT_SUPPORT           | Feature or method not supported in the current axios environment.                                                                                                                                                                                                                                                                                                                              |
```

**c4** `lib/defaults/transitional.js:1-11` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/defaults/transitional.js#L1-L11))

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

**c5** `lib/core/Axios.js:178-237` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L178-L237))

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

**c6** `tests/browser/interceptors.browser.test.js:223-282` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/tests/browser/interceptors.browser.test.js#L223-L282))

```js
 223  
 224      const responsePromise = axios('/foo');
 225      asyncFlag = true;
 226  
 227      const request = await waitForRequest();
 228      expect(request.requestHeaders.foo).toBe('uh oh, async');
 229      expect(request.requestHeaders.test).toBe('added by synchronous interceptor');
 230      request.respondWith();
 231      await responsePromise;
 232    });
 233  
 234    it('should execute request interceptor in legacy order', async () => {
 235      let sequence = '';
 236  
 237      axios.interceptors.request.use((config) => {
 238        sequence += '1';
 239        return config;
 240      });
 241  
 242      axios.interceptors.request.use((config) => {
 243        sequence += '2';
 244        return config;
 245      });
 246  
 247      axios.interceptors.request.use((config) => {
 248        sequence += '3';
 249        return config;
 250      });
 251  
 252      const responsePromise = axios({ url: '/foo' });
 253      const request = await waitForRequest();
 254  
 255      expect(sequence).toBe('321');
 256      request.respondWith();
 257      await responsePromise;
 258    });
 259  
 260    it('should execute request interceptor in order', async () => {
 261      let sequence = '';
 262  
 263      axios.interceptors.request.use((config) => {
 264        sequence += '1';
 265        return config;
 266      });
 267  
 268      axios.interceptors.request.use((config) => {
 269        sequence += '2';
 270        return config;
 271      });
 272  
 273      axios.interceptors.request.use((config) => {
 274        sequence += '3';
 275        return config;
 276      });
 277  
 278      const responsePromise = axios({
 279        url: '/foo',
 280        transitional: {
 281          legacyInterceptorReqResOrdering: false,
 282        },
```

**c7** `tests/browser/interceptors.browser.test.js:273-332` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/tests/browser/interceptors.browser.test.js#L273-L332))

```js
 273      axios.interceptors.request.use((config) => {
 274        sequence += '3';
 275        return config;
 276      });
 277  
 278      const responsePromise = axios({
 279        url: '/foo',
 280        transitional: {
 281          legacyInterceptorReqResOrdering: false,
 282        },
 283      });
 284      const request = await waitForRequest();
 285  
 286      expect(sequence).toBe('123');
 287      request.respondWith();
 288      await responsePromise;
 289    });
 290  
 291    it('runs the interceptor if runWhen function is provided and resolves to true', async () => {
 292      const onGetCall = (config) => config.method === 'get';
 293  
 294      axios.interceptors.request.use(
 295        (config) => {
 296          config.headers.test = 'special get headers';
 297          return config;
 298        },
 299        null,
 300        { runWhen: onGetCall }
 301      );
 302  
 303      const responsePromise = axios('/foo');
 304      const request = await waitForRequest();
 305  
 306      expect(request.requestHeaders.test).toBe('special get headers');
 307      request.respondWith();
 308      await responsePromise;
 309    });
 310  
 311    it('does not run the interceptor if runWhen function is provided and resolves to false', async () => {
 312      const onPostCall = (config) => config.method === 'post';
 313  
 314      axios.interceptors.request.use(
 315        (config) => {
 316          config.headers.test = 'special get headers';
 317          return config;
 318        },
 319        null,
 320        { runWhen: onPostCall }
 321      );
 322  
 323      const responsePromise = axios('/foo');
 324      const request = await waitForRequest();
 325  
 326      expect(request.requestHeaders.test).toBeUndefined();
 327      request.respondWith();
 328      await responsePromise;
 329    });
 330  
 331    it('does not run async interceptor if runWhen resolves to false (and runs synchronously)', async () => {
 332      let asyncFlag = false;
```

</details>

### axios-merge-config

**TR:** axios örnek (instance) varsayılanlarını istek başına verilen ayarlarla nasıl birleştiriyor?

Axios, isteklerin yapılandırma (config) ayarlarını birleştirirken öncelik sırasını izler: önce kütüphane varsayılanları, ardından örnek (instance) varsayılanları ve son olarak istek sırasında iletilen `config` argümanı uygulanır [[c1]].

İşlem akışı şu adımlardan oluşur:
1. `createInstance` fonksiyonu çağrıldığında, `defaultConfig` ile yeni bir `Axios` nesnesi (`context`) oluşturulur ve istekler `Axios.prototype.request` yöntemi üzerinden yönlendirilir [[c2]].
2. İstek yöntemleri (`delete`, `get`, `head`, `options`, `post`, `put`, `patch`, `query`) çağrıldığında `mergeConfig` fonksiyonu devreye girer [[c3]].
3. `mergeConfig` fonksiyonu, örnek varsayılanları ile istek `config` argümanını birleştirerek nihai istek yapılandırmasını oluşturur [[c2]][[c3]][[c1]].

**EN:** How does axios merge instance defaults with the config passed to a single request?

Axios merges instance defaults with request-specific configuration by utilizing `mergeConfig` or `mergeConfigWithUrl`, depending on whether a URL string is provided as the first argument.

1. When a request is invoked via the `request` method on an `Axios` instance, execution enters `_request` in `lib/core/Axios.js` [[c4]][[c5]].
2. If the first argument passed to the request is a string (shorthand `axios('example/url', config)`), `mergeConfigWithUrl` is called with `this.defaults`, the caller's config object, and the URL string [[c5]].
3. Within `mergeConfigWithUrl`, `mergeConfigs` is invoked with `skipUrl` set to `true`, and the `url` property is then explicitly set on the resulting configuration object [[c6]][[c7]].
4. If the first argument is an object (or omitted), `mergeConfig` is called with `this.defaults` and `configOrUrl || {}` [[c5]].
5. Inside `mergeConfigs`, a new null-prototype object is created, and properties from both configuration objects are iterated and merged using strategies defined in `mergeMap` or a deep-merge utility [[c7]][[c8]].

<details><summary>Kaynak satırları</summary>

**c1** `README.md:1301-1360` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/README.md#L1301-L1360))

```md
1301  axios.defaults.headers.post['Content-Type'] = 'application/x-www-form-urlencoded';
1302  ```
1303  
1304  `headers.common` applies to every request, and `headers.get`, `headers.post`, and the other lower-case method names apply only to requests with that method. These keys are treated as defaults buckets only when their value is a plain object, a null-prototype object, or an `AxiosHeaders` instance, so a literal header named after a method, such as `Link`, is sent as an ordinary header. If you build defaults with your own class, convert the instance first:
1305  
1306  ```js
1307  const instance = axios.create({
1308    headers: {
1309      post: { ...customDefaults },
1310      // or: post: new AxiosHeaders({ ...customDefaults }),
1311    },
1312  });
1313  ```
1314  
1315  Otherwise the class instance's string representation is sent as a literal header on every request, including requests with other methods.
1316  
1317  ### Custom instance defaults
1318  
1319  ```js
1320  // Set config defaults when creating the instance
1321  const instance = axios.create({
1322    baseURL: 'https://api.example.com',
1323  });
1324  
1325  // Alter defaults after instance has been created
1326  instance.defaults.headers.common['Authorization'] = AUTH_TOKEN;
1327  ```
1328  
1329  ### Config order of precedence
1330  
1331  Axios merges config in this order: library defaults from [lib/defaults/index.js](https://github.com/axios/axios/blob/main/lib/defaults/index.js#L49), the instance `defaults` property, and the request `config` argument. Later values take precedence over earlier ones.
1332  
1333  Some options are request-specific and are only taken from the request `config`. `data` is one of those options: axios does not inherit or deep-merge request bodies from global or instance defaults. If every request needs shared body fields, add them with a request interceptor or `transformRequest`, and scope that logic carefully so sensitive values are not sent to the wrong endpoint.
1334  
1335  ```js
1336  // Create an instance using the config defaults provided by the library
1337  // At this point the timeout config value is `0` as is the default for the library
1338  const instance = axios.create();
1339  
1340  // Override timeout default for the library
1341  // Now all requests using this instance will wait 2.5 seconds before timing out
1342  instance.defaults.timeout = 2500;
1343  
1344  // Override timeout for this request as it's known to take a long time
1345  instance.get('/longRequest', {
1346    timeout: 5000,
1347  });
1348  ```
1349  
1350  ## Interceptors
1351  
1352  You can intercept requests or responses before methods like `.get()` or `.post()`
1353  resolve their promises (before code inside `then` or `catch`, or after `await`)
1354  
1355  ```js
1356  const instance = axios.create();
1357  
1358  // Add a request interceptor
1359  instance.interceptors.request.use(
1360    function (config) {
```

**c2** `lib/axios.js:21-44` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/axios.js#L21-L44))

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

**c3** `lib/core/Axios.js:329-372` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L329-L372))

```js
 329  }
 330  
 331  // Provide aliases for supported request methods
 332  utils.forEach(['delete', 'get', 'head', 'options'], function forEachMethodNoData(method) {
 333    /*eslint func-names:0*/
 334    Axios.prototype[method] = async function (url, config) {
 335      return this.request(
 336        mergeConfig(config || {}, {
 337          method,
 338          url,
 339          data: config && utils.hasOwnProp(config, 'data') ? config.data : undefined,
 340        })
 341      );
 342    };
 343  });
 344  
 345  utils.forEach(['post', 'put', 'patch', 'query'], function forEachMethodWithData(method) {
 346    function generateHTTPMethod(isForm) {
 347      return async function httpMethod(url, data, config) {
 348        return this.request(
 349          mergeConfig(config || {}, {
 350            method,
 351            headers: isForm
 352              ? {
 353                  'Content-Type': 'multipart/form-data',
 354                }
 355              : {},
 356            url,
 357            data,
 358          })
 359        );
 360      };
 361    }
 362  
 363    Axios.prototype[method] = generateHTTPMethod();
 364  
 365    // QUERY is a safe/idempotent read method; multipart form bodies don't fit
 366    // its semantics, so no queryForm shorthand is generated.
 367    if (method !== 'query') {
 368      Axios.prototype[method + 'Form'] = generateHTTPMethod(true);
 369    }
 370  });
 371  
 372  export default Axios;
```

**c4** `lib/core/Axios.js:67-126` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L67-L126))

```js
  67    /**
  68     * Dispatch a request
  69     *
  70     * @param {String|Object} configOrUrl The config specific for this request (merged with this.defaults)
  71     * @param {?Object} config
  72     *
  73     * @returns {Promise} The Promise to be fulfilled
  74     */
  75    async request(configOrUrl, config) {
  76      try {
  77        return await this._request(configOrUrl, config);
  78      } catch (err) {
  79        if (err instanceof Error) {
  80          try {
  81            let dummy = {};
  82  
  83            Error.captureStackTrace ? Error.captureStackTrace(dummy) : (dummy = new Error());
  84  
  85            const dummyStack = dummy.stack;
  86            let stack = '';
  87  
  88            // slice off the Error: ... line
  89            if (typeof dummyStack === 'string') {
  90              const firstNewlineIndex = dummyStack.indexOf('\n');
  91  
  92              stack = firstNewlineIndex === -1 ? '' : dummyStack.slice(firstNewlineIndex + 1);
  93            }
  94  
  95            if (!err.stack) {
  96              err.stack = stack;
  97            } else if (stack) {
  98              // Match a common suffix after the 2 top frames when available,
  99              // otherwise compare the full reconstructed stack.
 100              const firstNewlineIndex = stack.indexOf('\n');
 101              const secondNewlineIndex =
 102                firstNewlineIndex === -1 ? -1 : stack.indexOf('\n', firstNewlineIndex + 1);
 103              const duplicateCheckSuffix =
 104                secondNewlineIndex === -1 ? stack : stack.slice(secondNewlineIndex + 1);
 105  
 106              // `AxiosError.from()` may have already inlined the wrapped error's
 107              // stack under a `Caused by:` marker. Keep the reconstructed caller
 108              // frames ahead of that marker so stack-only reporters do not read
 109              // them as part of the low-level cause.
 110              const currentStack = String(err.stack);
 111              const causeIndex = getCauseStackIndex(err, currentStack);
 112              const stackHead = causeIndex === -1 ? currentStack : currentStack.slice(0, causeIndex);
 113              const causeSection = causeIndex === -1 ? '' : currentStack.slice(causeIndex);
 114  
 115              if (!stackHead.endsWith(duplicateCheckSuffix)) {
 116                err.stack = stackHead + '\n' + stack + causeSection;
 117              }
 118            }
 119          } catch (e) {
 120            // Ignore failures from custom stack hooks or un-writable stack properties.
 121          }
 122        }
 123  
 124        throw err;
 125      }
 126    }
```

**c5** `lib/core/Axios.js:128-187` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L128-L187))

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

**c6** `lib/core/mergeConfig.js:222-238` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L222-L238))

```js
 222  /**
 223   * Merges two configs like mergeConfig and sets `url` on the result, for the
 224   * url-first `axios(url, config)` shorthand. Neither config's `url` is read,
 225   * so a getter or Proxy trap for it never runs, and the caller's config is
 226   * never written to.
 227   *
 228   * @param {Object} config1
 229   * @param {Object} config2
 230   * @param {string} url
 231   *
 232   * @returns {Object} New object resulting from merging config2 to config1
 233   */
 234  export function mergeConfigWithUrl(config1, config2, url) {
 235    const config = mergeConfigs(config1, config2, true);
 236    config.url = url;
 237    return config;
 238  }
```

**c7** `lib/core/mergeConfig.js:240-279` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L240-L279))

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

**c8** `lib/core/mergeConfig.js:161-207` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/mergeConfig.js#L161-L207))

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

</details>

### axios-validate-status

**TR:** axios varsayılan validateStatus ile hangi HTTP durum kodlarında isteği hata olarak reddediyor, bu nasıl değiştirilir?

Axios, varsayılan olarak durum kodu 200 ile 299 aralığında (2xx aralığı) olmayan yanıtları bir hata olarak reddeder [[c1]][[c2]]. 

Bu davranışı değiştirmek için `validateStatus` yapılandırma seçeneği kullanılabilir [[c1]][[c2]]. `validateStatus` fonksiyonu, kabul etmek istediğiniz durum kodu aralığı için `true` döndürmelidir [[c1]][[c2]]. Örneğin, durum kodunun 500'den küçük olduğu durumlarda isteğin başarılı kabul edilmesini şu şekilde sağlayabilirsiniz [[c3]][[c2]]:

```js
axios.get('/user/12345', {
  validateStatus: function (status) {
    return status < 500; // Resolve only if the status code is less than 500
  },
});
```

Ayrıca `validateStatus: null` veya herhangi bir durum için `true` döndüren bir fonksiyon kullanarak tüm yanıt durumlarının reddedilmeden çözümlenmesini (resolve) sağlayabilirsiniz [[c1]][[c2]]. Açıkça `validateStatus: undefined` verilmesi durumunda ise, `transitional.validateStatusUndefinedResolves` değerinin varsayılan olarak `true` olması sayesinde eski (legacy) davranış korunur ve her yanıt durumu çözümlenir [[c1]][[c2]]. Eğer `transitional.validateStatusUndefinedResolves` değerini `false` yaparsanız, açıkça belirtilen `validateStatus: undefined` seçeneği bu seçenek atlanmış gibi davranır ve axios varsayılan doğrulayıcısını kullanarak 2xx aralığında olmayan yanıtları reddeder [[c1]][[c2]].

**EN:** With the default validateStatus, for which HTTP status codes does axios reject the request as an error, and how can that be changed?

With the default `validateStatus`, axios rejects request promises for HTTP status codes that are not in the range of 200 through 299 [[c1]]. This behavior can be changed by providing a custom `validateStatus` function in the request configuration or by setting it to `null` [[c1]].

1. Pass a custom `validateStatus` function in the request config, which receives the response status code and returns `true` to resolve or `false` to reject [[c3]].
2. Set `validateStatus` to `null` to accept every response status [[c1]].
3. Configure `transitional.validateStatusUndefinedResolves` to control how explicit `validateStatus: undefined` behaves [[c1]].

> İnceleme notu: Soru metni validateStatus adını içeriyor: adı geçmeyen TR soru iki kez ret aldı (arama lib/defaults/index.js dosyasını getirmedi). EN yanıt yalnızca docs sayfalarına atıf yapıyor; değer (200-299) kodla uyumlu (lib/defaults/index.js:162-164).

<details><summary>Kaynak satırları</summary>

**c1** `docs/pages/advanced/request-config.md:251-310` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/docs/pages/advanced/request-config.md#L251-L310))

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

**c2** `README.md:1571-1630` ([GitHub](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/README.md#L1571-L1630))

```md
1571  | ERR_FORM_DATA_DEPTH_EXCEEDED | An object exceeds the configured `maxDepth` while serializing `params` or form data. Default limit is 100 levels. Parsing FormData into JSON, by `axios.formToJSON()` or when a spec-compliant `FormData` (one with an `entries()` method) or HTML form is sent with `Content-Type: application/json`, has a fixed limit of 100 levels that `maxDepth` does not change.                                                                                                                                                   |
1572  
1573  ## Handling errors
1574  
1575  By default, Axios rejects responses with status codes outside the 2xx range.
1576  
1577  ```js
1578  axios.get('/user/12345').catch(function (error) {
1579    if (error.response) {
1580      // The request was made and the server responded with a status code
1581      // that falls out of the range of 2xx
1582      console.log(error.response.data);
1583      console.log(error.response.status);
1584      console.log(error.response.headers);
1585    } else if (error.request) {
1586      // The request was made but no response was received
1587      // `error.request` is an instance of XMLHttpRequest in the browser and an instance of
1588      // http.ClientRequest in node.js
1589      console.log(error.request);
1590    } else {
1591      // Something happened in setting up the request that triggered an Error
1592      console.log('Error', error.message);
1593    }
1594    console.log(error.config);
1595  });
1596  ```
1597  
1598  Axios rejects an `http:` or `https:` request `url` or `baseURL` that omits `//` after the protocol. For example, `https:example.com` and `https:/example.com` reject with `AxiosError` code `ERR_INVALID_URL` instead of being silently normalized. Pass a well-formed URL such as `https://example.com`.
1599  
1600  The error identifies the malformed URL, for example `Invalid URL "https:example.com": missing "//" after protocol`. To keep logs useful without leaking secrets, Axios reports the control-character-normalized URL with credentials, query parameter values, and fragment contents redacted; the scheme, host, path, and query parameter names remain visible.
1601  
1602  Use `validateStatus` to override the default condition (`status >= 200 && status < 300`). For responses with an HTTP status code, return `true` to resolve the response promise, or `false` to reject it.
1603  
1604  ```js
1605  axios.get('/user/12345', {
1606    validateStatus: function (status) {
1607      return status < 500; // Resolve only if the status code is less than 500
1608    },
1609  });
1610  ```
1611  
1612  In this example, a `404` response resolves, while a `500` response rejects.
1613  
1614  By default, explicit `validateStatus: undefined` keeps legacy behavior and resolves every response status because `transitional.validateStatusUndefinedResolves` defaults to `true`. Set it to `false` to make explicit `validateStatus: undefined` behave like the option was omitted, so Axios uses the configured/default validator and rejects non-2xx responses by default.
1615  
1616  `validateStatus: null` still accepts every response status. If you disable the transitional behavior and intentionally want all statuses to resolve, use `null` or `() => true`.
1617  
1618  ```js
1619  axios.get('/user/12345', {
1620    validateStatus: undefined,
1621    transitional: {
1622      validateStatusUndefinedResolves: false,
1623    },
1624  });
1625  ```
1626  
1627  Use `toJSON` to get more information about the HTTP error.
1628  
1629  ```js
1630  axios.get('/user/12345').catch(function (error) {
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

</details>

## honojs/hono @ `e5918fd32b51`

### hono-router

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

**TR:** Hono'da middleware zinciri (compose ve next) nasıl çalışıyor?

Hono'da middleware zinciri, `koa-compose` paketinden esinlenen `compose` fonksiyonu aracılığıyla yönetilir ve sıradaki middleware'in `next()` fonksiyonu ile tetiklenmesiyle çalışır [[c1]].

İşleyiş adımları şu şekildedir:

1. `compose` fonksiyonu, middleware dizisini ve isteğe bağlı hata/bulunamadı yöneticilerini alarak bir `(context, next) => Promise<Context>` fonksiyonu döndürür [[c1]].
2. Döndürülen fonksiyon çağrıldığında, `dispatch(0)` fonksiyonu ile zincirin ilk elemanı tetiklenir [[c1]].
3. İçerideki asenkron `dispatch(i)` fonksiyonu, `i <= index` kontrolü yaparak `next()` fonksiyonunun birden fazla kez çağrılıp çağrılmadığını denetler ve hata fırlatır [[c1]].
4. `middleware[i]` mevcutsa ilgili işleyici (`handler`) alınır ve `context.req.routeIndex` güncellenir; aksi takdirde bitiş kontrolü yapılarak varsa `next` çalıştırılır [[c1]].
5. İşleyici mevcutsa, `handler(context, nextFn)` bloğu `try...catch` içerisinde çalıştırılır [[c1]]. Burada `nextFn` çağrıldığında, `dispatch(i + 1)` çağrılarak bir sonraki middleware'e geçilir [[c1]].
6. Çalışma sırasında bir hata fırlatılırsa ve `onError` tanımlıysa, hata `toError(err)` ile dönüştürülüp `context.error` alanına atanır, ardından `onError` çalıştırılır; aksi takdirde hata yeniden fırlatılır [[c1]].
7. İşleyici bittikten sonra dönen sonuç (`res`) henüz `finalized` değilse veya hata oluştuysa `context.res` içerisine kaydedilir ve `context` döndürülür [[c1]].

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

**TR:** Hono'da app.route() bir alt uygulamayı bir yol önekiyle nasıl bağlıyor?

Hono'da `app.route()` metodu, bir alt Hono uygulamasını verilen bir yol öneki altında mevcut uygulamaya bağlar [[c1]].

İşleyiş adımları şu şekildedir:

1. `route()` metodu çağrıldığında, `this.basePath(path)` yardımıyla verilen yol önekine sahip yeni bir `subApp` örneği oluşturulur [[c1]][[c2]].
2. Alt uygulamanın `app.routes` dizisindeki her bir rota üzerinde dönülerek ele alınılır [[c1]].
3. Eğer alt uygulamanın hata yöneticisi varsayılan `errorHandler` ile aynı ise, rota işleyicisi doğrudan alınır [[c1]].
4. Farklı bir hata yöneticisi varsa, istek işlendiğinde alt uygulamanın hata yöneticisini `c.errorHandler` üzerine atayan ve `compose` fonksiyonunu çalıştıran sarmalayıcı bir asenkron işleyici oluşturulur [[c1]].
5. Son olarak, `subApp.#addRoute()` metodu çağrılarak rotanın metodu, yolu, işleyicisi ve taban yolu alt uygulamaya eklenir [[c1]][[c3]].

**EN:** How does app.route() mount a sub-app under a path prefix in Hono?

The `app.route()` method mounts another Hono instance under a specified path prefix by registering each of the sub-app's routes onto the parent app with the prefix applied [[c1]].

1. The `route()` method calls `this.basepath(path)` to create a `subApp` whose base path is merged with the given `path` [[c1]][[c2]].
2. It maps over `app.routes` from the sub-application to iterate through every route definition [[c1]].
3. For each route, it checks if `app.errorHandler` matches the default `errorHandler`, and if not, wraps the route handler to set up the sub-app's custom error handler and composition during execution [[c1]].
4. Finally, it invokes `subApp.#addRoute(r.method, r.path, handler, r.basePath)` to add the route to the router with the correct method, path, handler, and base path [[c1]].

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

**c3** `src/hono-base.ts:316-333` ([GitHub](https://github.com/honojs/hono/blob/e5918fd32b515eae9fdc6660b2213e301ff51aaf/src/hono-base.ts#L316-L333))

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

**TR:** Scrapy'de bir istek örümcekten engine, scheduler ve downloader üzerinden nasıl geçiyor?

Scrapy'de bir istek (request) örümcekten başlatılarak engine, scheduler ve downloader bileşenleri üzerinden belirli bir akışla işlenir.

1. Örümcek açıldığında, `ExecutionEngine.open_spider_async` metodu çağrılarak motor hazırlıkları yapılır ve zamanlanmış istekler `_start_scheduled_requests` ile işlenmek üzere planlanır [[c1]].
2. Scheduler üzerindeki istekler, `Scheduler.next_request` metodu çağrılarak bellek veya disk kuyruklarından öncelik sırasına göre alınır [[c2]].
3. İndirilecek istek `Downloader` bileşenine iletilir ve transfer süreci tamamlandığında `Downloader._end_transfer` metodu çağrılarak istek downloader'dan ayrılır [[c3]].

**EN:** How does a request travel from the spider through the engine, scheduler and downloader in Scrapy?

A request travels from the spider through the engine, scheduler, and downloader in Scrapy via a coordinated sequence of asynchronous operations managed by the execution engine and component slots.

1. The spider yields or generates requests (such as through `Spider.start` or callbacks).
2. The `ExecutionEngine` receives requests and interacts with components.
3. Requests are passed to the `Scheduler` (such as `Scheduler`), which uses priority queues and checks duplicate filters like `DUPEFILTER_CLASS` to store or filter them [[c4]].
4. The engine retrieves scheduled requests and dispatches them to the `Downloader` (configured via the `DOWNLOADER` setting, defaulting to `"scrapy.core.downloader.Downloader"`) [[c5]][[c6]].
5. The `Downloader` passes the request through its downloader middlewares (such as those defined in `DOWNLOADER_MIDDLEWARES_BASE`) before fetching the actual content [[c7]][[c8]].

> İnceleme notu: EN yanıtın ilk iki adımı atıfsız; akış doğru ama genel.

<details><summary>Kaynak satırları</summary>

**c1** `scrapy/core/engine.py:791-863` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L791-L863))

```py
 791      async def open_spider_async(self, *, close_if_idle: bool = True) -> None:
 792          """Open the spider.
 793  
 794          .. versionadded:: 2.14
 795  
 796          .. versionchanged:: 2.20.0
 797              In earlier versions, a :exc:`~scrapy.exceptions.CloseSpider`
 798              exception raised while the spider was opening was re-raised.
 799  
 800          Raises :exc:`RuntimeError` if a spider has already been opened.
 801  
 802          If an exception is raised during opening, the spider is still
 803          considered open (the engine always transitions to the
 804          :attr:`EngineState.SPIDER_OPEN` state).
 805  
 806          If the engine is requested to close the spider during opening, that is
 807          done right after the spider is opened.
 808          """
 809          assert self.crawler.spider
 810          if self._state is EngineState.STOPPED:
 811              raise RuntimeError(
 812                  f"Cannot open spider {self.crawler.spider.name!r}:"
 813                  f" the engine has already been stopped"
 814              )
 815          if self._state is not EngineState.CREATED:
 816              raise RuntimeError(
 817                  f"No free spider slot when opening {self.crawler.spider.name!r}"
 818              )
 819          scheduler = build_from_crawler(self.scheduler_cls, self.crawler)
 820          self._transition_to(EngineState.SPIDER_OPENING)
 821          logger.info("Spider opened", extra={"spider": self.crawler.spider})
 822          self.spider = self.crawler.spider
 823          nextcall = CallLaterOnce(self._start_scheduled_requests)
 824          self._slot = _Slot(close_if_idle, nextcall, scheduler)
 825          try:
 826              # A component that fails to start can ask for the spider to be closed.
 827              # The rest of the startup runs anyway, so that components that are
 828              # started also get stopped, and the request is honored once the spider
 829              # is open.
 830              try:
 831                  self._start = await self._scraper.spidermw.process_start()
 832                  if hasattr(scheduler, "open"):
 833                      await ensure_awaitable(
 834                          scheduler.open(self.crawler.spider),
 835                          _warn=global_object_name(scheduler.open),
 836                      )
 837                  await self._scraper.open_spider_async()
 838              except CloseSpider as exc:
 839                  await self.close_spider_async(reason=exc.reason, error=exc.error)
 840              stats = self.crawler.stats
 841              if argument_is_required(stats.open_spider, "spider"):
 842                  warnings.warn(
 843                      f"The open_spider() method of {global_object_name(type(stats))} requires a spider argument,"
 844                      f" this is deprecated and the argument will not be passed in future Scrapy versions.",
 845                      ScrapyDeprecationWarning,
 846                      stacklevel=2,
 847                  )
 848                  stats.open_spider(spider=self.crawler.spider)
 849              else:
 850                  stats.open_spider()
 851              results = await self.signals.send_catch_log_async(
 852                  signals.spider_opened, spider=self.crawler.spider, dont_log=CloseSpider
 853              )
 854              for _, result in results:
 855                  if isinstance(result, CloseSpider):
 856                      await self.close_spider_async(
 857                          reason=result.reason, error=result.error
 858                      )
 859          finally:
 860              # Partially open counts as open because we still want to close the
 861              # components that were opened (close_spider_async() will do that).
 862              self._transition_to(EngineState.SPIDER_OPEN)
 863              await self._close_spider_if_pending()
```

**c2** `scrapy/core/scheduler.py:452-474` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/scheduler.py#L452-L474))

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

**c3** `scrapy/core/downloader/__init__.py:721-734` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/downloader/__init__.py#L721-L734))

```py
 721      def _end_transfer(self, slot: Slot, request: Request) -> None:
 722          slot.transferring.remove(request)
 723          unscheduled = request in self.middleware._unscheduled_requests
 724          if unscheduled:
 725              self._unscheduled_transfers -= 1
 726              self._unscheduled_rough_size -= self.middleware._rough_size(request)
 727          self._process_queue(slot)
 728          if unscheduled:
 729              self._resume_size_blocked()
 730          self.signals.send_catch_log(
 731              signal=signals.request_left_downloader,
 732              request=request,
 733              spider=self.crawler.spider,
 734          )
```

**c4** `scrapy/core/scheduler.py:176-307` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/scheduler.py#L176-L307))

```py
 176  class Scheduler(BaseScheduler):
 177      r"""Default scheduler.
 178  
 179      Requests are stored into priority queues
 180      (:setting:`SCHEDULER_PRIORITY_QUEUE`) that sort requests by
 181      :attr:`~scrapy.http.Request.priority`.
 182  
 183      By default, memory-based priority queues are used for all requests.
 184      When using :setting:`JOBDIR`, disk-based priority queues are also created,
 185      and only unserializable requests are stored in the memory-based priority
 186      queues. For a given priority value, requests in memory take precedence over
 187      requests in disk.
 188  
 189      Each priority queue stores requests in separate internal queues, one per
 190      priority value. The memory priority queue uses
 191      :setting:`SCHEDULER_MEMORY_QUEUE` queues, while the disk priority queue
 192      uses :setting:`SCHEDULER_DISK_QUEUE` queues. The internal queues determine
 193      :ref:`request order <request-order>` when requests have the same priority.
 194      :ref:`Start requests <start-requests>` are stored into separate internal
 195      queues by default, and :ref:`ordered differently <start-request-order>`.
 196  
 197      Duplicate requests are filtered out with an instance of
 198      :setting:`DUPEFILTER_CLASS`.
 199  
 200      .. _request-order:
 201  
 202      Request order
 203      =============
 204  
 205      With default settings, pending requests are stored in a LIFO_ queue
 206      (:ref:`except for start requests <start-request-order>`). As a result,
 207      crawling happens in `DFO order`_, which is usually the most convenient
 208      crawl order. However, you can enforce :ref:`BFO <bfo>` or :ref:`a custom
 209      order <custom-request-order>` (:ref:`except for the first few requests
 210      <concurrency-v-order>`).
 211  
 212      .. _LIFO: https://en.wikipedia.org/wiki/Stack_(abstract_data_type)
 213      .. _DFO order: https://en.wikipedia.org/wiki/Depth-first_search
 214  
 215      .. _start-request-order:
 216  
 217      Start request order
 218      -------------------
 219  
 220      :ref:`Start requests <start-requests>` are sent in the order they are
 221      yielded from :meth:`~scrapy.Spider.start`, and given the same
 222      :attr:`~scrapy.http.Request.priority`, other requests take precedence over
 223      start requests.
 224  
 225      You can set :setting:`SCHEDULER_START_MEMORY_QUEUE` and
 226      :setting:`SCHEDULER_START_DISK_QUEUE` to ``None`` to handle start requests
 227      the same as other requests when it comes to order and priority.
 228  
 229  
 230      .. _bfo:
 231  
 232      Crawling in BFO order
 233      ---------------------
 234  
 235      If you do want to crawl in `BFO order`_, you can do it by setting the
 236      following :ref:`settings <topics-settings>`:
 237  
 238      | :setting:`DEPTH_PRIORITY` = ``1``
 239      | :setting:`SCHEDULER_DISK_QUEUE` =
 240        ``"scrapy.squeues.PickleFifoDiskQueue"``
 241      | :setting:`SCHEDULER_MEMORY_QUEUE` = ``"scrapy.squeues.FifoMemoryQueue"``
 242  
 243      .. _BFO order: https://en.wikipedia.org/wiki/Breadth-first_search
 244  
 245  
 246      .. _custom-request-order:
 247  
 248      Crawling in a custom order
 249      --------------------------
 250  
 251      You can manually set :attr:`~scrapy.http.Request.priority` on requests to
 252      force a specific request order.
 253  
 254  
 255      .. _concurrency-v-order:
 256  
 257      Concurrency affects order
 258      -------------------------
 259  
 260      While pending requests are below the configured values of
 261      :setting:`CONCURRENT_REQUESTS` or
 262      :setting:`CONCURRENT_REQUESTS_PER_DOMAIN`, those requests are sent
 263      concurrently.
 264  
 265      As a result, the first few requests of a crawl may not follow the desired
 266      order. Lowering those settings to ``1`` enforces the desired order except
 267      for the very first request, but it significantly slows down the crawl as a
 268      whole.
 269  
 270      Job directory contents
 271      ======================
 272  
 273      .. warning:: The files that this class generates in the :ref:`job directory
 274          <job-dir>` are an implementation detail, and may change without a
 275          warning in a future version of Scrapy. Do not rely on the following
 276          information for anything other than debugging purposes.
 277  
 278      When using :setting:`JOBDIR`, this scheduler class:
 279  
 280      -   Creates a directory named ``requests.queue`` inside the :ref:`job
 281          directory <job-dir>`, meant to keep track of all requests stored in
 282          the scheduler (i.e. not downloaded yet).
 283  
 284      -   Generates inside that directory an ``active.json`` file with a JSON
 285          representation of the state (``startprios``) of
 286          :setting:`SCHEDULER_PRIORITY_QUEUE`.
 287  
 288          The file is generated whenever the job stops (cleanly) and is loaded
 289          when resuming the job. If :setting:`JOBDIR_SYNC_EVERY` is set and the
 290          priority queue implements
 291          :attr:`~scrapy.pqueues.PriorityQueueProtocol.changed` and
 292          :meth:`~scrapy.pqueues.PriorityQueueProtocol.state`, the file is also
 293          generated while the job runs.
 294  
 295      -   Instantiates the configured :setting:`SCHEDULER_PRIORITY_QUEUE` with
 296          ``requests.queue/`` as persistence directory (*key*) and
 297          :setting:`SCHEDULER_DISK_QUEUE` as *downstream_queue_cls*. The priority
 298          queue may create additional files and directories inside that
 299          directory, directly or though instances of
 300          :setting:`SCHEDULER_DISK_QUEUE`.
 301  
 302      This scheduler class also uses the configured :setting:`DUPEFILTER_CLASS`,
 303      which may also write data inside the job directory.
 304      """
 305  
 306      supports_skip_dupefilter_once = True
 307  
```

**c5** `scrapy/core/engine.py:191-254` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L191-L254))

```py
 191      def __init__(
 192          self,
 193          crawler: Crawler,
 194          spider_closed_callback: (
 195              Callable[[Spider], Coroutine[Any, Any, None] | Deferred[None] | None] | None
 196          ) = None,
 197      ) -> None:
 198          self.crawler: Crawler = crawler
 199          self.settings: Settings = crawler.settings
 200          self.signals: SignalManager = crawler.signals
 201          self.logformatter: LogFormatter = crawler.logformatter
 202          self._slot: _Slot | None = None
 203          self._warned_skip_dupefilter_once: bool = False
 204          self.spider: Spider | None = None
 205          self._state: EngineState = EngineState.CREATED
 206          # The reason and error flag of a close requested while the spider is
 207          # opening.
 208          self._pending_close: tuple[str, bool] | None = None
 209          self._stop_mode: _StopMode = "graceful"
 210          self._downloader_fast_stopped: bool = False
 211          self.paused: bool = False
 212          if spider_closed_callback is not None:
 213              warnings.warn(
 214                  "The spider_closed_callback argument of ExecutionEngine is"
 215                  " deprecated: closing the spider now stops the engine, and"
 216                  " Crawler.crawl_async() completes when that happens.",
 217                  ScrapyDeprecationWarning,
 218                  stacklevel=2,
 219              )
 220          self._spider_closed_callback: (
 221              Callable[[Spider], Coroutine[Any, Any, None] | Deferred[None] | None] | None
 222          ) = spider_closed_callback
 223          self.start_time: float | None = None
 224          self._start: AsyncIterator[Any] | None = None
 225          # Whether Spider.start() raised, i.e. some start items or requests may
 226          # never have reached the engine.
 227          self._start_error: bool = False
 228          self._closewait: Deferred[None] | None = None
 229          self._sending_engine_started: bool = False
 230          self._start_request_processing_awaitable: (
 231              asyncio.Future[None] | Deferred[None] | None
 232          ) = None
 233          downloader_cls: type[Downloader] = load_object(self.settings["DOWNLOADER"])
 234          try:
 235              self.scheduler_cls: type[BaseScheduler] = self._get_scheduler_class(
 236                  crawler.settings
 237              )
 238              self.downloader: Downloader = downloader_cls(crawler)
 239              self._downloader_fetch_needs_spider: bool = argument_is_required(
 240                  self.downloader.fetch, "spider"
 241              )
 242              if self._downloader_fetch_needs_spider:
 243                  warnings.warn(
 244                      f"The fetch() method of {global_object_name(downloader_cls)} requires a spider argument,"
 245                      f" this is deprecated and the argument will not be passed in future Scrapy versions.",
 246                      ScrapyDeprecationWarning,
 247                      stacklevel=2,
 248                  )
 249  
 250              self._scraper: Scraper = Scraper(crawler)
 251          except Exception:
 252              if hasattr(self, "downloader"):
 253                  self.downloader.close()
 254              raise
```

**c6** `scrapy/settings/default_settings.py:301-360` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/settings/default_settings.py#L301-L360))

```py
 301  DEFAULT_DROPITEM_LOG_LEVEL = "WARNING"
 302  
 303  DEFAULT_ITEM_CLASS = "scrapy.item.Item"
 304  
 305  DEFAULT_REQUEST_HEADERS = {
 306      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
 307      "Accept-Language": "en",
 308  }
 309  
 310  DEPTH_LIMIT = 0
 311  DEPTH_PRIORITY = 0
 312  DEPTH_STATS_VERBOSE = False
 313  
 314  DNSCACHE_ENABLED = True
 315  DNSCACHE_SIZE = 10000
 316  DNS_RESOLVER = "scrapy.resolver.CachingThreadedResolver"
 317  DNS_TIMEOUT = 60
 318  
 319  DOWNLOAD_BIND_ADDRESS = None
 320  
 321  DOWNLOAD_DELAY = 0
 322  DOWNLOAD_DELAY_JITTER = 0.5
 323  
 324  DOWNLOAD_FAIL_ON_DATALOSS = True
 325  
 326  DOWNLOAD_HANDLERS: dict[str, str] = {}
 327  DOWNLOAD_HANDLERS_BASE = {
 328      "data": "scrapy.core.downloader.handlers.datauri.DataURIDownloadHandler",
 329      "file": "scrapy.core.downloader.handlers.file.FileDownloadHandler",
 330      "http": "scrapy.core.downloader.handlers.http11.HTTP11DownloadHandler",
 331      "https": "scrapy.core.downloader.handlers.http11.HTTP11DownloadHandler",
 332      "s3": "scrapy.core.downloader.handlers.s3.S3DownloadHandler",
 333      "ftp": "scrapy.core.downloader.handlers.ftp.FTPDownloadHandler",
 334  }
 335  DOWNLOAD_HANDLERS_BY_NAME: dict[str, str] = {}
 336  
 337  # Firefox, the most lenient of the reference web browsers, allows 384k.
 338  DOWNLOAD_HEADERS_MAXSIZE = 384 * 1024  # 384k
 339  # Chromium, the least lenient of the reference web browsers, allows 256k.
 340  DOWNLOAD_HEADERS_WARNSIZE = 256 * 1024  # 256k
 341  
 342  DOWNLOAD_MAXSIZE = 1024 * 1024 * 1024  # 1024m
 343  DOWNLOAD_WARNSIZE = 32 * 1024 * 1024  # 32m
 344  
 345  DOWNLOAD_SLOTS: dict[str, dict[str, Any]] = {}
 346  
 347  DOWNLOAD_TIMEOUT = 180  # 3mins
 348  
 349  DOWNLOAD_TLS_MAX_VERSION = None
 350  DOWNLOAD_TLS_MIN_VERSION = None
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
```

**c7** `scrapy/core/downloader/__init__.py:359-411` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/downloader/__init__.py#L359-L411))

```py
 359      def _size_stall_ended(self) -> bool:
 360          """Return whether to let a scheduled request through
 361          RESPONSE_MAX_ACTIVE_SIZE because it has held scheduled requests back
 362          for _SIZE_BYPASS_DELAY seconds with no download or scraping in
 363          progress and no response released, or because garbage collection
 364          lifted it.
 365  
 366          This keeps responses that something keeps alive, e.g. in a reference
 367          cycle, from stalling the crawl.
 368          """
 369          start_time, size = self._size_stall
 370          current_time = monotonic()
 371          current_size = self.middleware._total_active_size
 372          engine = self.crawler.engine
 373          scheduled = bool(
 374              engine and engine._slot and engine._slot.scheduler.has_pending_requests()
 375          )
 376          # A response that is still being scraped is not garbage yet.
 377          scraping = bool(
 378              engine and engine._scraper.slot and not engine._scraper.slot.is_idle()
 379          )
 380          if (
 381              self.active
 382              or scraping
 383              or not scheduled
 384              or start_time is None
 385              or current_size < size
 386          ):
 387              self._size_stall = (current_time, current_size)
 388              return False
 389          if current_time - start_time < self._SIZE_BYPASS_DELAY:
 390              return False
 391          self._size_stall = (None, 0)
 392          if self._collect_responses():
 393              return not self._exceeds_max_active_size()
 394          assert self._stats is not None
 395          self._stats.inc_value("response_max_active_size/bypass_count")
 396          if not self._size_stall_warned:
 397              self._size_stall_warned = True
 398              logger.warning(
 399                  f"Letting a request through RESPONSE_MAX_ACTIVE_SIZE: "
 400                  f"responses, e.g. "
 401                  f"{_examples(self.middleware._tracked_responses)}, have used "
 402                  f"{current_size} B for at least {self._SIZE_BYPASS_DELAY:g} "
 403                  f"seconds with no request being downloaded, and garbage "
 404                  f"collection did not release them. If your code keeps "
 405                  f"responses, e.g. in the meta or cb_kwargs of scheduled "
 406                  f"requests, release them. See "
 407                  f"https://docs.scrapy.org/en/latest/topics/settings.html#response-max-active-size "
 408                  f"and the response_max_active_size/bypass_count stat. "
 409                  f"This message is only logged once."
 410              )
 411          return True
```

**c8** `scrapy/settings/default_settings.py:351-410` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/settings/default_settings.py#L351-L410))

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

</details>

### scrapy-middleware-order

**TR:** Scrapy downloader middleware'lerinin sırası nasıl belirleniyor?

Scrapy downloader middleware'lerinin sırası, :setting:`DOWNLOADER_MIDDLEWARES` ve :setting:`DOWNLOADER_MIDDLEWARES_BASE` ayarlarının birleştirilip, sıralama değerlerine göre artan düzende sıralanmasıyla belirlenir [[c1]].

1. Kullanıcının projesinde tanımladığı :setting:`DOWNLOADER_MIDDLEWARES` sözlüğü, Scrapy'nin varsayılan olarak tanımladığı :setting:`DOWNLOADER_MIDDLEWARES_BASE` sözlüğü ile birleştirilir [[c1]].
2. Değeri `None` olarak atanan yerleşik middleware'ler devre dışı bırakılır [[c1]].
3. Kalan middleware'ler, sözlük değerleri (sıralama numaraları) baz alınarak artan sırada (100, 200, 300, ...) sıralanır [[c1]].
4. Sıralama sonucunda düşük numaraya sahip middleware'ler motora daha yakın, yüksek numaraya sahip middleware'ler ise downloader'a daha yakın konuma yerleştirilir [[c1]].
5. Her bir middleware'in `process_request` metodu artan sırada çağrılırken, `process_response` metodu azalan sırada çağrılır [[c1]].

**EN:** How is the order of Scrapy downloader middlewares decided?

The order of Scrapy downloader middlewares is determined by merging the user settings with Scrapy's base settings and sorting them by their assigned numeric order values, where lower numbers run closer to the engine and higher numbers run closer to the downloader [[c1]].

1. Scrapy starts with the base downloader middlewares defined in `DOWNLOADER_MIDDLEWARES_BASE` [[c1]][[c2]][[c3]].
2. These base middlewares are combined with any custom middlewares defined in the `DOWNLOADER_MIDDLEWARES` setting [[c1]].
3. The resulting collection is sorted by order, placing lower orders closer to the engine and higher orders closer to the downloader [[c1]].

> İnceleme notu: Yalnızca docs ve default_settings.py atıfı var; sıralamayı yapan kod (scrapy/utils/conf.py build_component_list) bağlama girmedi. İçerik docs ile uyumlu.

<details><summary>Kaynak satırları</summary>

**c1** `docs/topics/downloader-middleware.rst:1-60` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/docs/topics/downloader-middleware.rst#L1-L60))

```rst
   1  .. module:: scrapy.downloadermiddlewares
   2  
   3  .. _topics-downloader-middleware:
   4  
   5  =====================
   6  Downloader Middleware
   7  =====================
   8  
   9  The downloader middleware is a framework of hooks into Scrapy's
  10  request/response processing.  It's a light, low-level system for globally
  11  altering Scrapy's requests and responses at the HTTP level. See
  12  :ref:`concepts` for a rundown of other alternatives.
  13  
  14  .. _topics-downloader-middleware-setting:
  15  
  16  Activating a downloader middleware
  17  ==================================
  18  
  19  To activate a downloader middleware component, add it to the
  20  :setting:`DOWNLOADER_MIDDLEWARES` setting, which is a dict whose keys are the
  21  middleware class paths and their values are the middleware orders.
  22  
  23  Here's an example:
  24  
  25  .. code-block:: python
  26  
  27      DOWNLOADER_MIDDLEWARES = {
  28          "myproject.middlewares.CustomDownloaderMiddleware": 543,
  29      }
  30  
  31  The :setting:`DOWNLOADER_MIDDLEWARES` setting is merged with the
  32  :setting:`DOWNLOADER_MIDDLEWARES_BASE` setting defined in Scrapy (and not meant
  33  to be overridden) and then sorted by order to get the final sorted list of
  34  enabled middlewares: the first middleware is the one closer to the engine and
  35  the last is the one closer to the downloader. In other words, the
  36  :meth:`~DownloaderMiddleware.process_request` method of each middleware will be
  37  invoked in increasing middleware order (100, 200, 300, ...) and the
  38  :meth:`~DownloaderMiddleware.process_response` method of each middleware will
  39  be invoked in decreasing order.
  40  
  41  To decide which order to assign to your middleware see the
  42  :setting:`DOWNLOADER_MIDDLEWARES_BASE` setting and pick a value according to
  43  where you want to insert the middleware. The order does matter because each
  44  middleware performs a different action and your middleware could depend on some
  45  previous (or subsequent) middleware being applied.
  46  
  47  If you want to disable a built-in middleware (the ones defined in
  48  :setting:`DOWNLOADER_MIDDLEWARES_BASE` and enabled by default) you must define it
  49  in your project's :setting:`DOWNLOADER_MIDDLEWARES` setting and assign ``None``
  50  as its value.  For example, if you want to disable the user-agent middleware:
  51  
  52  .. code-block:: python
  53  
  54      DOWNLOADER_MIDDLEWARES = {
  55          "myproject.middlewares.CustomDownloaderMiddleware": 543,
  56          "scrapy.downloadermiddlewares.useragent.UserAgentMiddleware": None,
  57      }
  58  
  59  Finally, keep in mind that some middlewares may need to be enabled through a
  60  particular setting. See each middleware documentation for more info.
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

**c3** `docs/topics/settings.rst:1001-1060` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/docs/topics/settings.rst#L1001-L1060))

```rst
1001  the TLS-related libraries.
1002  
1003  .. note::
1004  
1005      Handling of this setting needs to be implemented inside the :ref:`download
1006      handler <topics-download-handlers>`, so it's not guaranteed to be supported
1007      by all 3rd-party handlers.
1008  
1009  .. setting:: DOWNLOADER_MIDDLEWARES
1010  
1011  DOWNLOADER_MIDDLEWARES
1012  ----------------------
1013  
1014  Default: ``{}``
1015  
1016  A dict containing the downloader middlewares enabled in your project, and their
1017  orders. For more info see :ref:`topics-downloader-middleware-setting`.
1018  
1019  .. setting:: DOWNLOADER_MIDDLEWARES_BASE
1020  
1021  DOWNLOADER_MIDDLEWARES_BASE
1022  ---------------------------
1023  
1024  Default:
1025  
1026  .. code-block:: python
1027  
1028      {
1029          "scrapy.downloadermiddlewares.offsite.OffsiteMiddleware": 50,
1030          "scrapy.downloadermiddlewares.robotstxt.RobotsTxtMiddleware": 100,
1031          "scrapy.downloadermiddlewares.uriuserinfo.UriUserInfoMiddleware": 200,
1032          "scrapy.downloadermiddlewares.httpauth.HttpAuthMiddleware": 300,
1033          "scrapy.downloadermiddlewares.downloadtimeout.DownloadTimeoutMiddleware": 350,
1034          "scrapy.downloadermiddlewares.defaultheaders.DefaultHeadersMiddleware": 400,
1035          "scrapy.downloadermiddlewares.useragent.UserAgentMiddleware": 500,
1036          "scrapy.downloadermiddlewares.retry.RetryMiddleware": 550,
1037          "scrapy.downloadermiddlewares.jsonvalidation.JsonValidationMiddleware": 560,
1038          "scrapy.downloadermiddlewares.redirect.MetaRefreshMiddleware": 580,
1039          "scrapy.downloadermiddlewares.httpcompression.HttpCompressionMiddleware": 590,
1040          "scrapy.downloadermiddlewares.redirect.RedirectMiddleware": 600,
1041          "scrapy.downloadermiddlewares.cookies.CookiesMiddleware": 700,
1042          "scrapy.downloadermiddlewares.httpproxy.HttpProxyMiddleware": 750,
1043          "scrapy.downloadermiddlewares.stats.DownloaderStats": 850,
1044          "scrapy.downloadermiddlewares.httpcache.HttpCacheMiddleware": 900,
1045      }
1046  
1047  A dict containing the downloader middlewares enabled by default in Scrapy. Low
1048  orders are closer to the engine, high orders are closer to the downloader. You
1049  should never modify this setting in your project, modify
1050  :setting:`DOWNLOADER_MIDDLEWARES` instead.  For more info see
1051  :ref:`topics-downloader-middleware-setting`.
1052  
1053  .. setting:: DOWNLOADER_MIDDLEWARE_RESPONSE_EXCEPTIONS
1054  
1055  DOWNLOADER_MIDDLEWARE_RESPONSE_EXCEPTIONS
1056  -----------------------------------------
1057  
1058  .. versionadded:: 2.20.0
1059  
1060  Default: ``False``
```

</details>

### scrapy-dupefilter

**TR:** Scrapy varsayılan DUPEFILTER_CLASS ile bir isteğin daha önce görüldüğüne nasıl karar veriyor?

Scrapy, varsayılan olarak `RFPDupeFilter` sınıfını kullanır ve isteklerin daha önce görülüp görülmediğine istek parmak izlerini (`fingerprint`) bellekte saklayarak karar verir [[c1]][[c2]][[c3]].

İsteğin işlenme adımları şu şekildedir:
1. İsteğin parmak izi, `RFPDupeFilter` altındaki bir mekanizma ile hesaplanır ve bu parmak izi dahili koleksiyonda aranır [[c4]].
2. İstek daha önce görülmediyse yeni parmak izi kaydedilir ve `request_seen` metodu `False` döndürür [[c5]][[c3]].
3. İstek daha önce görülmüşse `request_seen` metodu `True` döndürür [[c5]][[c3]].
4. `DUPEFILTER_DEBUG` ayarına bağlı olarak, yinelenen bu istekler loglanır veya ilk tekrardan sonra gizlenir [[c3]].

**EN:** With the default DUPEFILTER_CLASS, how does Scrapy decide that a request has already been seen?

With the default `DUPEFILTER_CLASS` setting, Scrapy determines that a request has been seen by checking its fingerprint against stored seen request fingerprints using `RFPDupeFilter`.

1. The execution engine invokes `ExecutionEngine._schedule_request()` when a request is scheduled [[c6]].
2. The method calls `Scheduler.enqueue_request()` on the scheduler slot [[c6]].
3. Within the duplicate filter (which defaults to `RFPDupeFilter`), the request's fingerprint is computed using the configured request fingerprinter, and `request_seen()` checks and records this fingerprint [[c7]][[c5]].

> İnceleme notu: Soru metni DUPEFILTER_CLASS adını içeriyor: adı geçmeyen TR soru bir kez ret aldı, bir kez de varsayılanı yanlış olarak BaseDupeFilter dedi (doğrusu RFPDupeFilter, scrapy/settings/default_settings.py:386). Atıfların bazıları zayıf (scrapy/commands/shell.py, tests/test_dupefilters.py).

<details><summary>Kaynak satırları</summary>

**c1** `scrapy/commands/shell.py:30-157` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/commands/shell.py#L30-L157))

```py
  30  class Command(ScrapyCommand):
  31      default_settings: ClassVar[dict[str, Any]] = {
  32          "DUPEFILTER_CLASS": "scrapy.dupefilters.BaseDupeFilter",
  33          "LOGSTATS_INTERVAL": 0,
  34          "TELNETCONSOLE_ENABLED": False,
  35          "REMOTE_CONTROL_ENABLED": False,
  36          # The shell keeps the previous response while fetch() downloads the
  37          # next one.
  38          "RESPONSE_MAX_ACTIVE_SIZE": 0,
  39      }
  40  
  41      def syntax(self) -> str:
  42          return "[url|file]"
  43  
  44      def short_desc(self) -> str:
  45          return "Interactive scraping console"
  46  
  47      def long_desc(self) -> str:
  48          return (
  49              "Interactive console for scraping the given url or file. "
  50              "Use ./file.html syntax or full path for local file."
  51          )
  52  
  53      def complete_option(self, dest: str) -> Iterable[str]:
  54          if dest == "spider":
  55              return self._spider_names()
  56          return super().complete_option(dest)
  57  
  58      def add_options(self, parser: ArgumentParser) -> None:
  59          super().add_options(parser)
  60          _add_curl_option(parser)
  61          parser.add_argument(
  62              "-c",
  63              dest="code",
  64              help="evaluate the code in the shell, print the result and exit",
  65          )
  66          parser.add_argument("--spider", dest="spider", help="use this spider")
  67          parser.add_argument(
  68              "--no-redirect",
  69              dest="no_redirect",
  70              action="store_true",
  71              default=False,
  72              help="do not handle HTTP 3xx status codes and print response as-is",
  73          )
  74  
  75      def update_vars(self, vars: dict[str, Any]) -> None:  # noqa: A002
  76          """You can use this function to update the Scrapy objects that will be
  77          available in the shell
  78          """
  79  
  80      def run(self, args: list[str], opts: Namespace) -> None:
  81          url = args[0] if args else None
  82          request: Request | None = None
  83          if opts.curl:
  84              if url:
  85                  raise UsageError("--curl cannot be combined with a URL argument")
  86              request = _request_from_curl(opts.curl, dont_filter=True)
  87              request.meta["handle_http_codes"] = (
  88                  True if opts.no_redirect else SequenceExclude(range(300, 400))
  89              )
  90              url = request.url
  91          elif url:
  92              # first argument may be a local file
  93              url = guess_scheme(url)
  94  
  95          assert self.crawler_process
  96          spider_loader = self.crawler_process.spider_loader
  97  
  98          spidercls: type[Spider] = DefaultSpider
  99          if opts.spider:
 100              spidercls = spider_loader.load(opts.spider)
 101          elif request is not None:
 102              spidercls = spidercls_for_request(
 103                  spider_loader, request, spidercls, log_multiple=True
 104              )
 105          elif url:
 106              spidercls = spidercls_for_request(
 107                  spider_loader, Request(url), spidercls, log_multiple=True
 108              )
 109  
 110          # The crawler is created this way since the Shell manually handles the
 111          # crawling engine, so the set up in the crawl method won't work
 112          crawler = self.crawler_process._create_crawler(spidercls)
 113          crawler._apply_settings()
 114          loop: asyncio.AbstractEventLoop | None = None
 115          if crawler.settings.getbool("TWISTED_REACTOR_ENABLED"):
 116              self._init_with_reactor(crawler)
 117          else:
 118              self._init_without_reactor(crawler)
 119              loop = self._get_reactorless_loop()
 120          shell = Shell(crawler, update_vars=self.update_vars, code=opts.code, loop=loop)
 121          if request is not None:
 122              shell.start(request=request, redirect=not opts.no_redirect)
 123          else:
 124              shell.start(url=url, redirect=not opts.no_redirect)
 125  
 126      def _init_with_reactor(self, crawler: Crawler) -> None:
 127          # Create the engine in the main thread
 128          crawler.engine = ExecutionEngine(crawler)
 129          self._start_crawler_thread()
 130  
 131      def _init_without_reactor(self, crawler: Crawler) -> None:
 132          # Create the engine in the event loop thread
 133          loop = self._get_reactorless_loop()
 134          self._start_crawler_thread()
 135  
 136          async def _init_engine() -> None:
 137              crawler.engine = ExecutionEngine(crawler)
 138  
 139          future = asyncio.run_coroutine_threadsafe(_init_engine(), loop)
 140          future.result()
 141  
 142      def _get_reactorless_loop(self) -> asyncio.AbstractEventLoop:
 143          assert self.crawler_process
 144          assert isinstance(self.crawler_process, AsyncCrawlerProcess)
 145          loop = self.crawler_process._reactorless_loop
 146          assert loop
 147          return loop
 148  
 149      def _start_crawler_thread(self) -> None:
 150          """Run self.crawler_process.start() in a separate thread."""
 151          assert self.crawler_process
 152          t = Thread(
 153              target=self.crawler_process.start,
 154              kwargs={"stop_after_crawl": False, "install_signal_handlers": False},
 155          )
 156          t.daemon = True
 157          t.start()
```

**c2** `scrapy/settings/default_settings.py:51-110` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/settings/default_settings.py#L51-L110))

```py
  51      "CONNECTION_KEEPALIVE_TIMEOUT",
  52      "COOKIES_DEBUG",
  53      "COOKIES_ENABLED",
  54      "CRAWLSPIDER_FOLLOW_LINKS",
  55      "DEFAULT_DROPITEM_LOG_LEVEL",
  56      "DEFAULT_ITEM_CLASS",
  57      "DEFAULT_REQUEST_HEADERS",
  58      "DEPTH_LIMIT",
  59      "DEPTH_PRIORITY",
  60      "DEPTH_STATS_VERBOSE",
  61      "DNSCACHE_ENABLED",
  62      "DNSCACHE_SIZE",
  63      "DNS_TIMEOUT",
  64      "DOWNLOADER",
  65      "DOWNLOADER_CLIENTCONTEXTFACTORY",
  66      "DOWNLOADER_CLIENT_TLS_CIPHERS",
  67      "DOWNLOADER_CLIENT_TLS_METHOD",
  68      "DOWNLOADER_CLIENT_TLS_VERBOSE_LOGGING",
  69      "DOWNLOADER_MIDDLEWARES",
  70      "DOWNLOADER_MIDDLEWARES_BASE",
  71      "DOWNLOADER_MIDDLEWARE_RESPONSE_EXCEPTIONS",
  72      "DOWNLOADER_STATS",
  73      "DOWNLOAD_BIND_ADDRESS",
  74      "DOWNLOAD_DELAY",
  75      "DOWNLOAD_DELAY_JITTER",
  76      "DOWNLOAD_FAIL_ON_DATALOSS",
  77      "DOWNLOAD_HANDLERS",
  78      "DOWNLOAD_HANDLERS_BASE",
  79      "DOWNLOAD_HANDLERS_BY_NAME",
  80      "DOWNLOAD_HEADERS_MAXSIZE",
  81      "DOWNLOAD_HEADERS_WARNSIZE",
  82      "DOWNLOAD_MAXSIZE",
  83      "DOWNLOAD_SLOTS",
  84      "DOWNLOAD_TIMEOUT",
  85      "DOWNLOAD_TLS_MAX_VERSION",
  86      "DOWNLOAD_TLS_MIN_VERSION",
  87      "DOWNLOAD_VERIFY_CERTIFICATES",
  88      "DOWNLOAD_WARNSIZE",
  89      "DUPEFILTER_CLASS",
  90      "DUPEFILTER_DEBUG",
  91      "EDITOR",
  92      "EVENT_LOOP_LAG_THRESHOLD",
  93      "EXTENSIONS",
  94      "EXTENSIONS_BASE",
  95      "FEEDS",
  96      "FEED_EXPORTERS",
  97      "FEED_EXPORTERS_BASE",
  98      "FEED_EXPORT_BATCH_ITEM_COUNT",
  99      "FEED_EXPORT_ENCODING",
 100      "FEED_EXPORT_FIELDS",
 101      "FEED_EXPORT_INDENT",
 102      "FEED_FORMAT",
 103      "FEED_MODE",
 104      "FEED_STORAGES",
 105      "FEED_STORAGES_BASE",
 106      "FEED_STORAGE_FTP_ACTIVE",
 107      "FEED_STORAGE_GCS_ACL",
 108      "FEED_STORAGE_S3_ACL",
 109      "FEED_STORE_EMPTY",
 110      "FEED_TEMPDIR",
```

**c3** `docs/topics/settings.rst:1551-1610` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/docs/topics/settings.rst#L1551-L1610))

```rst
1551              return cls()
1552  
1553          def request_seen(self, request):
1554              """Returns ``True`` if *request* is a duplicate of another request
1555              seen in a previous call to :meth:`request_seen`, or ``False``
1556              otherwise."""
1557              return False
1558  
1559          def open(self):
1560              """Called before the spider opens. It may be a coroutine function."""
1561              pass
1562  
1563          def close(self, reason):
1564              """Called before the spider closes. It may be a coroutine function."""
1565              pass
1566  
1567          def log(self, request, spider):
1568              """Logs that a request has been filtered out.
1569  
1570              It is called right after a call to :meth:`request_seen` that
1571              returns ``True``.
1572  
1573              If :meth:`request_seen` always returns ``False``, such as in the
1574              case of :class:`~scrapy.dupefilters.BaseDupeFilter`, this method
1575              may be omitted.
1576              """
1577              pass
1578  
1579  .. autoclass:: scrapy.dupefilters.BaseDupeFilter
1580  
1581  .. autoclass:: scrapy.dupefilters.RFPDupeFilter
1582  
1583  .. autoclass:: scrapy.dupefilters.DiskDupeFilter
1584  
1585  
1586  .. setting:: DUPEFILTER_DEBUG
1587  
1588  DUPEFILTER_DEBUG
1589  ----------------
1590  
1591  Default: ``False``
1592  
1593  By default, ``RFPDupeFilter`` only logs the first duplicate request.
1594  Setting :setting:`DUPEFILTER_DEBUG` to ``True`` will make it log all duplicate requests.
1595  
1596  .. setting:: EDITOR
1597  
1598  EDITOR
1599  ------
1600  
1601  Default: ``vi`` (on Unix systems) or the IDLE editor (on Windows)
1602  
1603  The editor to use for editing spiders with the :command:`edit` command.
1604  Additionally, if the ``EDITOR`` environment variable is set, the :command:`edit`
1605  command will prefer it over the default setting.
1606  
1607  .. setting:: EVENT_LOOP_LAG_THRESHOLD
1608  
1609  EVENT_LOOP_LAG_THRESHOLD
1610  ------------------------
```

**c4** `tests/test_dupefilters.py:113-257` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/tests/test_dupefilters.py#L113-L257))

```py
 113  class TestRFPDupeFilter(DupeFilterTestMixin):
 114      dupefilter_class = RFPDupeFilter
 115  
 116      def test_df_from_crawler_scheduler(self):
 117          settings = {
 118              "DUPEFILTER_DEBUG": True,
 119              "DUPEFILTER_CLASS": FromCrawlerRFPDupeFilter,
 120          }
 121          crawler = get_crawler(settings_dict=settings)
 122          scheduler = build_from_crawler(Scheduler, crawler)
 123          dupefilter = cast("FromCrawlerRFPDupeFilter", scheduler.df)
 124          assert dupefilter.debug
 125          assert dupefilter.method == "from_crawler"
 126  
 127      def test_df_direct_scheduler(self):
 128          settings = {
 129              "DUPEFILTER_CLASS": DirectDupeFilter,
 130          }
 131          crawler = get_crawler(settings_dict=settings)
 132          scheduler = build_from_crawler(Scheduler, crawler)
 133          assert cast("DirectDupeFilter", scheduler.df).method == "n/a"
 134  
 135      def test_seenreq_truncated(self):
 136          r1 = Request("http://scrapytest.org/1")
 137          r2 = Request("http://scrapytest.org/2")
 138  
 139          path = tempfile.mkdtemp()
 140          try:
 141              df = _get_dupefilter(settings={"JOBDIR": path}, open_=False)
 142              try:
 143                  df.open()
 144                  df.request_seen(r1)
 145                  df.request_seen(r2)
 146              finally:
 147                  df.close("finished")
 148  
 149              seen_file = Path(path, "requests.seen")
 150              seen_file.write_bytes(seen_file.read_bytes()[:-1])
 151  
 152              df2 = _get_dupefilter(settings={"JOBDIR": path}, open_=False)
 153              try:
 154                  df2.open()
 155                  assert df2.request_seen(r1)
 156                  assert not df2.request_seen(r2)
 157              finally:
 158                  df2.close("finished")
 159          finally:
 160              shutil.rmtree(path)
 161  
 162      def test_log(self, caplog: pytest.LogCaptureFixture) -> None:
 163          settings = {
 164              "DUPEFILTER_DEBUG": False,
 165              "DUPEFILTER_CLASS": FromCrawlerRFPDupeFilter,
 166          }
 167          crawler = get_crawler(SimpleSpider, settings_dict=settings)
 168          spider = SimpleSpider.from_crawler(crawler)
 169          dupefilter = _get_dupefilter(crawler=crawler)
 170  
 171          r1 = Request("http://scrapytest.org/index.html")
 172          r2 = Request("http://scrapytest.org/index.html")
 173  
 174          with caplog.at_level(logging.DEBUG):
 175              dupefilter.log(r1, spider)
 176              dupefilter.log(r2, spider)
 177  
 178          assert crawler.stats.get_value("dupefilter/filtered") == 2
 179          assert (
 180              "scrapy.dupefilters",
 181              logging.DEBUG,
 182              (
 183                  "Filtered duplicate request: <GET http://scrapytest.org/index.html> - no more"
 184                  " duplicates will be shown (see DUPEFILTER_DEBUG to show all duplicates)"
 185              ),
 186          ) in caplog.record_tuples
 187  
 188          dupefilter.close("finished")
 189  
 190      @pytest.mark.parametrize("df", [None, FromCrawlerRFPDupeFilter])
 191      def test_log_debug(
 192          self, caplog: pytest.LogCaptureFixture, df: type[BaseDupeFilter] | None
 193      ) -> None:
 194          settings: dict[str, Any] = {
 195              "DUPEFILTER_DEBUG": True,
 196          }
 197          if df:
 198              settings["DUPEFILTER_CLASS"] = df
 199          crawler = get_crawler(SimpleSpider, settings_dict=settings)
 200          spider = SimpleSpider.from_crawler(crawler)
 201          dupefilter = _get_dupefilter(crawler=crawler)
 202  
 203          r1 = Request("http://scrapytest.org/index.html")
 204          r2 = Request(
 205              "http://scrapytest.org/index.html",
 206              headers={"Referer": "http://scrapytest.org/INDEX.html"},
 207          )
 208  
 209          with caplog.at_level(logging.DEBUG):
 210              dupefilter.log(r1, spider)
 211              dupefilter.log(r2, spider)
 212  
 213          assert crawler.stats.get_value("dupefilter/filtered") == 2
 214          assert (
 215              "scrapy.dupefilters",
 216              logging.DEBUG,
 217              "Filtered duplicate request: <GET http://scrapytest.org/index.html> (referer: None)",
 218          ) in caplog.record_tuples
 219          assert (
 220              "scrapy.dupefilters",
 221              logging.DEBUG,
 222              (
 223                  "Filtered duplicate request: <GET http://scrapytest.org/index.html>"
 224                  " (referer: http://scrapytest.org/INDEX.html)"
 225              ),
 226          ) in caplog.record_tuples
 227  
 228          dupefilter.close("finished")
 229  
 230      def test_fingerprints_deprecation(self):
 231          dupefilter = cast("RFPDupeFilter", _get_dupefilter())
 232          request = Request("http://scrapytest.org/index.html")
 233          dupefilter.request_seen(request)
 234          with pytest.warns(
 235              ScrapyDeprecationWarning,
 236              match=r"RFPDupeFilter\.fingerprints is deprecated\.",
 237          ):
 238              fingerprints = dupefilter.fingerprints
 239          assert fingerprints == {dupefilter.request_fingerprint(request)}
 240          dupefilter.close("finished")
 241  
 242      def test_request_fingerprint_override_deprecation(self):
 243          class LegacyDupeFilter(RFPDupeFilter):
 244              def request_fingerprint(self, request):
 245                  return hashlib.sha1(request.url.lower().encode()).hexdigest()
 246  
 247          with pytest.warns(
 248              ScrapyDeprecationWarning,
 249              match=r"Overriding RFPDupeFilter\.request_fingerprint\(\) is deprecated",
 250          ):
 251              dupefilter = _get_dupefilter(
 252                  settings={"DUPEFILTER_CLASS": LegacyDupeFilter}
 253              )
 254  
 255          assert not dupefilter.request_seen(Request("http://scrapytest.org/index.html"))
 256          assert dupefilter.request_seen(Request("http://scrapytest.org/INDEX.html"))
 257          dupefilter.close("finished")
```

**c5** `scrapy/dupefilters.py:179-244` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/dupefilters.py#L179-L244))

```py
 179  class DiskDupeFilter(RFPDupeFilter):
 180      """Duplicate request filtering class (:setting:`DUPEFILTER_CLASS`) that
 181      keeps seen request fingerprints on disk, in an SQLite database, instead of
 182      in memory, trading some speed for a much lower memory usage on crawls that
 183      send a large number of requests.
 184  
 185      .. versionadded:: 2.20.0
 186  
 187      Job directory contents
 188      ======================
 189  
 190      .. warning:: The files that this class generates in the :ref:`job directory
 191          <job-dir>` are an implementation detail, and may change without a
 192          warning in a future version of Scrapy. Do not rely on the following
 193          information for anything other than debugging purposes.
 194  
 195      When using :setting:`JOBDIR`, seen fingerprints are tracked in an SQLite
 196      database named :file:`requests.seen.db` in the :ref:`job directory
 197      <job-dir>`.
 198      """
 199  
 200      def __init__(
 201          self,
 202          path: str | None = None,
 203          debug: bool = False,
 204          *,
 205          fingerprinter: RequestFingerprinterProtocol | None = None,
 206      ) -> None:
 207          super().__init__(debug=debug, fingerprinter=fingerprinter)
 208          if path:
 209              self._tempdir: str | None = None
 210          else:
 211              self._tempdir = path = mkdtemp()
 212          self._db = sqlite3.connect(Path(path, "requests.seen.db"))
 213          self._db.execute("PRAGMA journal_mode=WAL").close()
 214          self._db.execute("PRAGMA synchronous=NORMAL")
 215          self._db.execute(
 216              "CREATE TABLE IF NOT EXISTS seen (fingerprint BLOB PRIMARY KEY)"
 217              " WITHOUT ROWID"
 218          )
 219          self._sync_every = 0
 220          self._changes = 0
 221  
 222      @classmethod
 223      def from_crawler(cls, crawler: Crawler) -> Self:
 224          dupefilter = super().from_crawler(crawler)
 225          dupefilter._sync_every = crawler.settings.getint("JOBDIR_SYNC_EVERY")
 226          return dupefilter
 227  
 228      def request_seen(self, request: Request) -> bool:
 229          fp = self._fingerprint(request)
 230          cursor = self._db.execute("INSERT OR IGNORE INTO seen VALUES (?)", (fp,))
 231          if not cursor.rowcount:
 232              return True
 233          if self._sync_every:
 234              self._changes += 1
 235              if self._changes >= self._sync_every:
 236                  self._changes = 0
 237                  self._db.commit()
 238          return False
 239  
 240      def close(self, reason: str) -> None:
 241          self._db.commit()
 242          self._db.close()
 243          if self._tempdir:
 244              rmtree(self._tempdir)
```

**c6** `scrapy/core/engine.py:667-698` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/scrapy/core/engine.py#L667-L698))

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

**c7** `docs/topics/request-response.rst:251-310` ([GitHub](https://github.com/scrapy/scrapy/blob/7fe6b3c90a273d1a749fbb363731e9c9361d17bc/docs/topics/request-response.rst#L251-L310))

```rst
 251  
 252  There are some aspects of scraping, such as filtering out duplicate requests
 253  (see :setting:`DUPEFILTER_CLASS`) or caching responses (see
 254  :setting:`HTTPCACHE_POLICY`), where you need the ability to generate a short,
 255  unique identifier from a :class:`~scrapy.Request` object: a request
 256  fingerprint.
 257  
 258  You often do not need to worry about request fingerprints, the default request
 259  fingerprinter works for most projects.
 260  
 261  However, there is no universal way to generate a unique identifier from a
 262  request, because different situations require comparing requests differently.
 263  For example, sometimes you may need to compare URLs case-insensitively, include
 264  URL fragments, exclude certain URL query parameters, include some or all
 265  headers, etc.
 266  
 267  To change how request fingerprints are built for your requests, use the
 268  :setting:`REQUEST_FINGERPRINTER_CLASS` setting.
 269  
 270  .. setting:: REQUEST_FINGERPRINTER_CLASS
 271  
 272  REQUEST_FINGERPRINTER_CLASS
 273  ~~~~~~~~~~~~~~~~~~~~~~~~~~~
 274  
 275  Default: :class:`scrapy.utils.request.RequestFingerprinter`
 276  
 277  A :ref:`request fingerprinter class <custom-request-fingerprinter>` or its
 278  import path.
 279  
 280  .. autoclass:: scrapy.utils.request.RequestFingerprinter
 281  
 282  .. _custom-request-fingerprinter:
 283  
 284  Writing your own request fingerprinter
 285  ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 286  
 287  A request fingerprinter is a :ref:`component <topics-components>` that must
 288  implement the following method:
 289  
 290  .. currentmodule:: None
 291  
 292  .. method:: fingerprint(self, request: scrapy.Request)
 293  
 294     Return a :class:`bytes` object that uniquely identifies *request*.
 295  
 296     See also :ref:`request-fingerprint-restrictions`.
 297  
 298  .. currentmodule:: scrapy.http
 299  
 300  The :meth:`fingerprint` method of the default request fingerprinter,
 301  :class:`scrapy.utils.request.RequestFingerprinter`, uses
 302  :func:`scrapy.utils.request.fingerprint` with its default parameters. For some
 303  common use cases you can use :func:`scrapy.utils.request.fingerprint` as well
 304  in your :meth:`fingerprint` method implementation:
 305  
 306  .. autofunction:: scrapy.utils.request.fingerprint
 307  
 308  By default, request fingerprinting canonicalizes the request URL. If
 309  :reqmeta:`verbatim_url` is set to ``True``, fingerprinting does not
 310  canonicalize the URL, and the ``keep_fragments`` parameter is ignored (it is
```

</details>

### scrapy-autothrottle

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
