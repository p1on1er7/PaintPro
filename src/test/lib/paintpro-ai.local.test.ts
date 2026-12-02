import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", async () => (await import("../helpers/supabase-mock")).supabaseClientModule);

import { cleanupPaintProAiCache, compressImageForAi, sendPaintProChat } from "@/lib/paintpro-ai";
import { saveEvento, saveLogisticaItem, savePreventivo } from "@/lib/app-data";

const user = (content: string) => [{ role: "user" as const, content }];
const CACHE = "paintpro.ai-cache.v2";

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  fetchMock = vi.fn().mockRejectedValue(new Error("rete disattivata nei test"));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("sendPaintProChat senza backend (modalita' locale)", () => {
  it("stima la vernice per i m² con regole locali e poi usa la cache", async () => {
    const first = await sendPaintProChat(user("Quanta pittura per 40 mq?"), null);
    expect(first.source).toBe("local-rules");
    expect(first.content).toContain("**8 litri**");
    expect(first.content).toContain("**2 mani**");
    const second = await sendPaintProChat(user("quanta  pittura per 40 MQ?"), null);
    expect(second).toMatchObject({ source: "local-cache", content: first.content });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("considera mani e supporti assorbenti, con decimali a virgola", async () => {
    expect((await sendPaintProChat(user("12,5 m2 di cartongesso a 3 mani"), null)).content).toContain("**6 litri**");
    expect((await sendPaintProChat(user("10 mq una mano"), null)).content).toContain("**1 mani**");
  });

  it.each([
    ["serve un primer o un fissativo?", "Scelta rapida del fondo"],
    ["ciclo al quarzo per facciata", "Per esterni"],
    ["consigli su RAL 9010", "codice colore"],
  ])("risponde con la regola locale a '%s'", async (prompt, expected) => {
    expect((await sendPaintProChat(user(prompt), null)).content).toContain(expected);
  });

  it("con una foto senza richiesta di immagine non la invia a servizi esterni", async () => {
    const res = await sendPaintProChat(user("ecco la parete"), "data:image/jpeg;base64,AAAA");
    expect(res.content).toContain("Ho ricevuto la foto");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("legge logistica, preventivi e calendario salvati in locale", async () => {
    await saveLogisticaItem({ category: "colori", name: "Idropittura", quantity: 2, unit: "lt", price: 12.5, notes: null, metadata: { brand: "MarcaX", code: "RAL 9010" } });
    await savePreventivo({ cliente: "Cliente Fittizio", ragione_sociale: null, luogo: null, data_lavoro: "2026-06-01", ora: null, note: null, voci: [], totale: 300 });
    const domani = new Date();
    domani.setDate(domani.getDate() + 1);
    domani.setHours(9, 0, 0, 0);
    await saveEvento({ titolo: "Sopralluogo Rossi", descrizione: null, data_inizio: domani.toISOString(), data_fine: null, luogo: "Via Prova 1", cliente: "Rossi", tipo: "sopralluogo" });

    const logistica = await sendPaintProChat(user("cosa ho in logistica?"), null);
    expect(logistica.source).toBe("local-rules");
    expect(logistica.content).toContain("Vernici e materiali (1)");
    expect(logistica.content).toContain("Idropittura (2 lt | MarcaX | RAL 9010 | EUR 12.50)");

    const preventivi = await sendPaintProChat(user("riassumi i preventivi"), null);
    expect(preventivi.content).toContain("1 preventivi, totale EUR 300.00");
    expect(preventivi.content).toContain("Cliente Fittizio: EUR 300.00");

    const agenda = await sendPaintProChat(user("appuntamenti di domani"), null);
    expect(agenda.content).toContain("Sopralluogo Rossi");
    expect(agenda.content).toContain("cliente Rossi, luogo Via Prova 1");

    const oggi = await sendPaintProChat(user("agenda di oggi"), null);
    expect(oggi.content).toContain("Non ho trovato eventi");
  });

  it("dichiara quando i dati sono vuoti", async () => {
    const res = await sendPaintProChat(user("cosa ho in lista e nei preventivi?"), null);
    expect(res.content).toContain("Non hai ancora elementi salvati in logistica.");
    expect(res.content).toContain("Non hai ancora preventivi salvati.");
  });

  // BUG: src/lib/paintpro-ai.ts:55 - la regola delle immagini contiene "mostra", che corrisponde anche a "mostrami".
  // "mostrami i preventivi" viene trattata come richiesta di immagine invece che come domanda sui dati.
  it.fails("BUG: 'mostrami i preventivi' legge i dati invece di chiedere un'immagine", async () => {
    const res = await sendPaintProChat(user("mostrami i preventivi"), null);
    expect(res.content).toContain("Non hai ancora preventivi salvati.");
  });

  it("per domande libere usa Ollama locale e salva in cache", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ message: { content: " Risposta Ollama " } }) });
    const res = await sendPaintProChat(user("raccontami una curiosita'"), null);
    expect(res).toMatchObject({ source: "local-ollama", content: "Risposta Ollama" });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:11434/api/chat", expect.objectContaining({ method: "POST" }));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe("llama3.1:8b-instruct-q4_K_M");
    expect(body.messages[0].role).toBe("system");
    expect((await sendPaintProChat(user("raccontami una curiosita'"), null)).source).toBe("local-cache");
  });

  it("se Ollama non risponde mostra il messaggio di configurazione", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    const res = await sendPaintProChat(user("domanda generica"), null);
    expect(res.source).toBe("offline");
    expect(res.content).toContain("Backend letto dall'app: mancante");
  });

  it("una richiesta di immagine senza backend restituisce un messaggio chiaro", async () => {
    const res = await sendPaintProChat(user("genera un'anteprima RAL 7016"), "data:image/jpeg;base64,AAAA");
    expect(res.source).toBe("offline");
    expect(res.content).toContain("Generazione immagini non partita");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("cleanupPaintProAiCache", () => {
  it("rimuove la cache v1, toglie immagini pesanti dalla v2 e scarta dati non validi", () => {
    window.localStorage.setItem("paintpro.ai-cache.v1", JSON.stringify([{ key: "a" }]));
    window.localStorage.setItem(CACHE, JSON.stringify([
      { key: "x", content: "c", image: { url: "data:image/png;base64,AAA" } },
      { key: "y", content: "c", image: { url: "https://img.test/a.png" } },
    ]));
    cleanupPaintProAiCache();
    expect(window.localStorage.getItem("paintpro.ai-cache.v1")).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(CACHE)!)).toEqual([{ key: "y", content: "c", image: null }]);

    window.localStorage.setItem(CACHE, "{non json");
    cleanupPaintProAiCache();
    expect(window.localStorage.getItem(CACHE)).toBeNull();

    window.localStorage.setItem(CACHE, JSON.stringify({ non: "array" }));
    cleanupPaintProAiCache();
    expect(window.localStorage.getItem(CACHE)).toBeNull();
  });
});

describe("compressImageForAi", () => {
  const file = new File([new Uint8Array([1, 2, 3])], "foto.jpg", { type: "image/jpeg" });
  let drawImage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => vi.restoreAllMocks());

  it("ridimensiona il lato lungo a 1152 px e restituisce un JPEG", async () => {
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 2304, height: 1000, close }));
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(new Blob(["x"], { type: "image/jpeg" })));
    const result = await compressImageForAi(file);
    expect(result).toMatch(/^data:image\/jpeg;base64,/);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1152, 500);
    expect(close).toHaveBeenCalled();
  });

  it("segnala una foto che il telefono non sa leggere", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("no")));
    URL.createObjectURL = vi.fn(() => "blob:finto");
    URL.revokeObjectURL = vi.fn();
    class BrokenImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) { setTimeout(() => this.onerror?.(), 0); }
    }
    vi.stubGlobal("Image", BrokenImage);
    await expect(compressImageForAi(file)).rejects.toThrow("Il telefono non riesce a leggere questa foto");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:finto");
  });

  // BUG: src/lib/paintpro-ai.ts:425 confronta con "data:image/jpeg," ma toDataURL restituisce "data:image/jpeg;base64,...".
  // Quando toBlob non restituisce un JPEG (alcuni browser mobili), un JPEG valido viene rifiutato.
  it.fails("BUG: accetta il JPEG di toDataURL quando toBlob non e' disponibile", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 100, height: 100, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(null));
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,/9j/AAAA");
    await expect(compressImageForAi(file)).resolves.toBe("data:image/jpeg;base64,/9j/AAAA");
  });
});
