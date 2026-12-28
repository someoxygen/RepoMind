import { describe, expect, it } from "vitest";
import { fixTurkish, fixTurkishDeep, glossaryRule } from "@/modules/architecture";

/** Stage 5: Turkish analysis texts keep the established terms. */
describe("fixTurkish", () => {
  it("promise, not vaat", () => {
    expect(fixTurkish("Tarayıcı ve Node.js için vaat (promise) tabanlı HTTP istemcisi.")).toBe("Tarayıcı ve Node.js için promise tabanlı HTTP istemcisi.");
    expect(fixTurkish("Vaat tabanlı bir API.")).toBe("Promise tabanlı bir API.");
  });
  it("interceptor with Turkish suffixes", () => {
    expect(fixTurkish("İstek ve yanıt araya girenleri yönetilir.")).toBe("İstek ve yanıt interceptor'ları yönetilir.");
    expect(fixTurkish("Araya girenler sırayla çalışır; araya girene bir hata, araya girenin sonucu, araya girenlerde sıra.")).toBe("Interceptor'lar sırayla çalışır; interceptor'a bir hata, interceptor'ın sonucu, interceptor'larda sıra.");
    expect(fixTurkish("araya girenler (interceptors) ve araya giren (interceptor)")).toBe("interceptor'lar ve interceptor");
    expect(fixTurkish("istekleri ve araya girenleri (interceptors) yönetir")).toBe("istekleri ve interceptor'ları yönetir");
  });
  it("documentation; request routing stays (it is right for routers)", () => {
    expect(fixTurkish("Dökümantasyon sitesi; proje dökümantasyonu.")).toBe("Dokümantasyon sitesi; proje dokümantasyonu.");
    expect(fixTurkish("İstek yönlendirme modülü")).toBe("İstek yönlendirme modülü");
  });
  it("leaves code and English alone; only tr fields in deep objects", () => {
    expect(fixTurkish("`vaat` ve `araya giren` adları")).toBe("`vaat` ve `araya giren` adları");
    expect(fixTurkishDeep({ name: { tr: "Dökümantasyon", en: "dökümantasyon" }, list: [{ tr: "vaat (promise) tabanlı" }] })).toEqual({ name: { tr: "Dokümantasyon", en: "dökümantasyon" }, list: [{ tr: "promise tabanlı" }] });
  });
  it("the prompt rule lists every term", () => {
    expect(glossaryRule()).toMatch(/promise tabanlı.*interceptor.*istek gönderimi.*dokümantasyon/);
  });
});
