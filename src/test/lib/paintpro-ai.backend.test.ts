import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("VITE_AI_BACKEND_URL", "/api/paintpro-ai");
  vi.stubEnv("VITE_AI_MODE", "hybrid");
  vi.stubEnv("VITE_LOCAL_IMAGE_API_URL", "http://immagini.locale/genera");
});
vi.mock("@/integrations/supabase/client", async () => (await import("../helpers/supabase-mock")).supabaseClientModule);

import { sendPaintProChat } from "@/lib/paintpro-ai";
import { resetSupabaseMock, supabaseMock } from "../helpers/supabase-mock";

const user = (content: string) => [{ role: "user" as const, content }];
const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetSupabaseMock();
  window.localStorage.clear();
  supabaseMock.auth.getSession.mockResolvedValue({ data: { session: { access_token: "token-finto" } }, error: null });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe("sendPaintProChat con backend AI (fetch simulato)", () => {
  it("per domande tecniche usa il backend con token, contesto e massimo 8 messaggi", async () => {
    fetchMock.mockResolvedValueOnce(okJson({ content: "Ciclo consigliato", savedToHistory: false }));
    const history = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? ("assistant" as const) : ("user" as const), content: `m${i}` }));
    const res = await sendPaintProChat([...history, { role: "user", content: "consigli per la lista materiali" }], null);
    expect(res).toMatchObject({ source: "cloud-api", content: "Ciclo consigliato" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/paintpro-ai");
    expect(init.headers.Authorization).toBe("Bearer token-finto");
    const body = JSON.parse(init.body);
    expect(body.messages).toHaveLength(8);
    expect(body.appContext).toContain("Contesto gestionale PaintPro");
  });

  it("se il cloud fallisce risponde con i dati locali e una nota tecnica", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: "Account non autorizzato" }) });
    const res = await sendPaintProChat(user("cosa ho in logistica?"), null);
    expect(res.source).toBe("local-rules");
    expect(res.content).toContain("Non hai ancora elementi salvati in logistica.");
    expect(res.content).toContain("Nota tecnica: il ragionamento AI cloud non e' partito (Account non autorizzato)");
  });

  it("senza sessione non chiama il backend", async () => {
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    const res = await sendPaintProChat(user("organizza la settimana"), null);
    expect(res.content).toContain("Sessione scaduta");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("le immagini passano prima dal servizio immagini locale", async () => {
    fetchMock.mockResolvedValueOnce(okJson({ image_url: "http://immagini.locale/out.png" }));
    const res = await sendPaintProChat(user("genera anteprima RAL 7016"), "data:image/jpeg;base64,AA");
    expect(res).toMatchObject({ source: "local-image-api", image: { url: "http://immagini.locale/out.png", prompt: "genera anteprima RAL 7016" } });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ prompt: "genera anteprima RAL 7016", sourceImage: "data:image/jpeg;base64,AA" });
  });

  it("se il servizio locale fallisce usa il backend cloud per l'immagine", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValueOnce(okJson({ content: "", image: { url: "data:image/png;base64,BB", prompt: "p", colore: null, zona: null }, savedToHistory: true }));
    const res = await sendPaintProChat(user("simula il colore"), null);
    expect(res).toMatchObject({ source: "cloud-api", content: "Ecco l'anteprima.", savedToHistory: true });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).appContext).toBe("");
  });

  it("un errore del backend immagini viene spiegato all'utente", async () => {
    fetchMock
      .mockResolvedValueOnce(okJson({}))
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => { throw new Error("non json"); } });
    const res = await sendPaintProChat(user("genera una foto"), null);
    expect(res.source).toBe("offline");
    expect(res.content).toContain("Dettaglio: Errore backend AI (500)");
  });

  it("domande generiche: dopo Ollama non disponibile usa il cloud", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("ollama spento"))
      .mockResolvedValueOnce(okJson({ content: "Risposta cloud" }));
    const res = await sendPaintProChat(user("ciao"), null);
    expect(res).toMatchObject({ source: "cloud-api", content: "Risposta cloud" });
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:11434/api/chat");
  });

  it("domande generiche: se anche il cloud fallisce mostra l'errore", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("ollama spento"))
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ error: "quota esaurita" }) });
    const res = await sendPaintProChat(user("ciao"), null);
    expect(res).toMatchObject({ source: "offline", content: "quota esaurita" });
  });
});
