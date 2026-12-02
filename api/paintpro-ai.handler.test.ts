// @vitest-environment node
// Test della funzione Vercel con fetch simulato: nessuna chiamata reale a Supabase o OpenAI.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "./paintpro-ai";

type Res = {
  statusCode: number;
  body: Record<string, unknown> | null;
  headers: Record<string, string>;
  ended: boolean;
  setHeader: (name: string, value: string) => Res;
  status: (code: number) => Res;
  json: (value: unknown) => Res;
  end: () => Res;
};

function makeRes(): Res {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    ended: false,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value as Record<string, unknown>; return this; },
    end() { this.ended = true; return this; },
  };
}

async function call(req: { method?: string; headers?: Record<string, string | string[]>; body?: unknown }) {
  const res = makeRes();
  await handler(req, res);
  return res;
}

const AUTH = { authorization: "Bearer sessione-finta" };
const authOk = (email = "titolare@example.test") => ({ ok: true, status: 200, json: async () => ({ id: "u1", email }) });
const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const textResponse = (status: number, text: string) => ({ ok: false, status, json: async () => JSON.parse(text), text: async () => text });

let fetchMock: ReturnType<typeof vi.fn>;
const post = (body: unknown, headers: Record<string, string | string[]> = AUTH) => call({ method: "POST", headers, body });
const openAiCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).startsWith("https://api.openai.com"));

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("PAINTPRO_ALLOWED_EMAILS", "titolare@example.test, Socio@Example.test");
  vi.stubEnv("OPENAI_API_KEY", "sk-finta-per-test");
  vi.stubEnv("OPENAI_TEXT_MODEL", undefined);
  vi.stubEnv("OPENAI_IMAGE_MODEL", undefined);
  vi.stubEnv("OPENAI_IMAGE_QUALITY", undefined);
  vi.stubEnv("OPENAI_ENABLE_WEB_SEARCH", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("metodi HTTP", () => {
  it("OPTIONS risponde 204 senza verifiche", async () => {
    const res = await call({ method: "OPTIONS" });
    expect(res.statusCode).toBe(204);
    expect(res.ended).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rifiuta i metodi non previsti con 405 e no-store", async () => {
    const res = await call({ method: "DELETE", headers: AUTH });
    expect(res.statusCode).toBe(405);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("autorizzazione", () => {
  it.each([
    ["senza header", {}],
    ["schema diverso da Bearer", { authorization: "Basic abc" }],
    ["Bearer vuoto", { authorization: "Bearer " }],
  ])("401 %s, senza contattare Supabase", async (_name, headers) => {
    const res = await call({ method: "GET", headers });
    expect(res.statusCode).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accetta 'bearer' minuscolo e header multipli (usa il primo)", async () => {
    fetchMock.mockResolvedValue(authOk());
    expect((await call({ method: "GET", headers: { authorization: "bearer tok" } })).statusCode).toBe(200);
    expect((await call({ method: "GET", headers: { authorization: ["Bearer primo", "Bearer secondo"] } })).statusCode).toBe(200);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer primo");
  });

  it("401 se Supabase rifiuta il token o non restituisce un id", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) });
    expect((await call({ method: "GET", headers: AUTH })).body).toEqual({ error: "Sessione scaduta. Accedi di nuovo a PaintPro." });
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ email: "titolare@example.test" }) });
    const res = await call({ method: "GET", headers: AUTH });
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: "Sessione non valida." });
  });

  it("503 se la verifica della sessione non riesce per rete", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    const res = await call({ method: "GET", headers: AUTH });
    expect(res.statusCode).toBe(503);
  });

  it("confronta le email consentite senza badare a maiuscole e spazi", async () => {
    fetchMock.mockResolvedValueOnce(authOk(" SOCIO@example.TEST "));
    const res = await call({ method: "GET", headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, userId: "u1" });
  });

  it("403 per account non consentito, anche quando la lista non e' impostata", async () => {
    fetchMock.mockResolvedValueOnce(authOk("estraneo@example.test"));
    expect((await call({ method: "GET", headers: AUTH })).statusCode).toBe(403);
    vi.stubEnv("PAINTPRO_ALLOWED_EMAILS", "");
    fetchMock.mockResolvedValueOnce(authOk("estraneo@example.test"));
    expect((await call({ method: "GET", headers: AUTH })).statusCode).toBe(403);
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: "u9" }) });
    expect((await call({ method: "GET", headers: AUTH })).statusCode).toBe(403);
  });

  it("un utente non autorizzato non arriva mai a OpenAI", async () => {
    fetchMock.mockResolvedValueOnce(authOk("estraneo@example.test"));
    await post({ messages: [{ role: "user", content: "ciao" }] });
    expect(openAiCalls()).toHaveLength(0);
  });
});

describe("validazione della richiesta", () => {
  beforeEach(() => fetchMock.mockResolvedValueOnce(authOk()));

  it("500 se manca la chiave OpenAI, senza chiamare OpenAI", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const res = await post({ messages: [{ role: "user", content: "ciao" }] });
    expect(res).toMatchObject({ statusCode: 500, body: { error: "OPENAI_API_KEY non configurata" } });
    expect(openAiCalls()).toHaveLength(0);
  });

  it.each([
    ["corpo assente", undefined],
    ["messages non array", { messages: "ciao" }],
    ["solo messaggi assistant", { messages: [{ role: "assistant", content: "x" }] }],
    ["messaggio utente vuoto", { messages: [{ role: "user", content: "   " }] }],
    ["contenuto non testuale", { messages: [{ role: "user", content: 42 }, null] }],
  ])("400 'Messaggio mancante' con %s", async (_name, body) => {
    const res = await post(body);
    expect(res).toMatchObject({ statusCode: 400, body: { error: "Messaggio mancante" } });
    expect(openAiCalls()).toHaveLength(0);
  });

  it("accetta il corpo come stringa JSON e invia a OpenAI al massimo 8 messaggi", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { output_text: "ok" }));
    const messages = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}`, extra: "x" }));
    messages.push({ role: "user", content: "ultima", extra: "x" });
    const res = await post(JSON.stringify({ messages }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(openAiCalls()[0][1].body);
    expect(body.input).toHaveLength(8);
    expect(body.input.at(-1)).toEqual({ role: "user", content: "ultima" });
  });

  // BUG: api/paintpro-ai.ts, JSON.parse del corpo dentro il try generale: un JSON malformato produce 500 invece di 400.
  it("Corretto: un corpo JSON malformato e' un errore del client (400), non del server (500)", async () => {
    const res = await post("{non json");
    expect(res.statusCode).toBe(400);
  });
});

describe("risposte testuali OpenAI (fetch simulato)", () => {
  beforeEach(() => fetchMock.mockResolvedValueOnce(authOk()));

  it("successo: modello predefinito, ragionamento minimo, contesto nelle istruzioni", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { output_text: "Usa due mani." }));
    const res = await post({ messages: [{ role: "user", content: "ciao" }], appContext: "Contesto fittizio" });
    expect(res).toMatchObject({ statusCode: 200, body: { content: "Usa due mani.", image: null, savedToHistory: false } });
    const [url, init] = openAiCalls()[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init.headers.Authorization).toBe("Bearer sk-finta-per-test");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: "gpt-5-mini", max_output_tokens: 2200, reasoning: { effort: "minimal" } });
    expect(body.instructions).toContain("Contesto fittizio");
    expect(body.tools).toBeUndefined();
  });

  it("modelli non di ragionamento non ricevono il parametro reasoning", async () => {
    vi.stubEnv("OPENAI_TEXT_MODEL", "gpt-4.1-mini");
    vi.stubEnv("OPENAI_TEXT_MAX_OUTPUT_TOKENS", "-5");
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { output_text: "ok" }));
    await post({ messages: [{ role: "user", content: "ciao" }] });
    const body = JSON.parse(openAiCalls()[0][1].body);
    expect(body.reasoning).toBeUndefined();
    expect(body.max_output_tokens).toBe(2200);
  });

  it("attiva la ricerca web per domande tecniche, se non disattivata", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { output_text: "ok" }));
    await post({ messages: [{ role: "user", content: "che primer uso sulla muffa?" }] });
    expect(JSON.parse(openAiCalls()[0][1].body).tools[0].type).toBe("web_search");

    fetchMock.mockResolvedValueOnce(authOk()).mockResolvedValueOnce(jsonResponse(200, { output_text: "ok" }));
    vi.stubEnv("OPENAI_ENABLE_WEB_SEARCH", "false");
    await post({ messages: [{ role: "user", content: "che primer uso sulla muffa?" }] });
    expect(JSON.parse(openAiCalls()[1][1].body).tools).toBeUndefined();
  });

  it("errore del provider: restituisce stato e messaggio con codice", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(429, { error: { message: "Rate limit", code: "rate_limit_exceeded" } }));
    const res = await post({ messages: [{ role: "user", content: "ciao" }] });
    expect(res).toMatchObject({ statusCode: 429, body: { error: "Rate limit (rate_limit_exceeded)" } });
  });

  it("errore del provider non JSON: usa il testo grezzo", async () => {
    fetchMock.mockResolvedValueOnce(textResponse(502, "Bad gateway"));
    const res = await post({ messages: [{ role: "user", content: "ciao" }] });
    expect(res).toMatchObject({ statusCode: 502, body: { error: "Bad gateway" } });
  });

  it("con ricerca web fallita riprova senza ricerca", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(400, { error: { message: "web_search non disponibile" } }))
      .mockResolvedValueOnce(jsonResponse(200, { output_text: "risposta senza web" }));
    const res = await post({ messages: [{ role: "user", content: "scheda tecnica del fissativo" }] });
    expect(res.body?.content).toBe("risposta senza web");
    expect(JSON.parse(openAiCalls()[1][1].body).tools).toBeUndefined();
  });

  it("se fallisce anche il secondo tentativo riporta entrambi gli errori", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(400, { error: { message: "primo" } }))
      .mockResolvedValueOnce(jsonResponse(500, { error: { message: "secondo" } }));
    const res = await post({ messages: [{ role: "user", content: "scheda tecnica del fissativo" }] });
    expect(res).toMatchObject({ statusCode: 500, body: { error: "primo\nFallback senza ricerca web: secondo" } });
  });

  it("risposta senza testo: 502 con dettagli su stato e token", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, usage: { output_tokens: 2200, output_tokens_details: { reasoning_tokens: 2100 } }, output: [] }));
    const res = await post({ messages: [{ role: "user", content: "ciao" }] });
    expect(res.statusCode).toBe(502);
    expect(res.body?.error).toBe("OpenAI ha risposto ma non ha prodotto testo visibile (status incomplete, motivo max_output_tokens, output token 2200 di cui 2100 di ragionamento).");
  });

  it("risposta vuota con ricerca web: riprova senza e usa il testo ottenuto", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { output: [] }))
      .mockResolvedValueOnce(jsonResponse(200, { output: [{ content: [{ text: "seconda" }] }] }));
    const res = await post({ messages: [{ role: "user", content: "ciclo applicativo per esterno" }] });
    expect(res.body?.content).toBe("seconda");
  });

  it("risposta vuota anche al secondo tentativo: 502", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { output: [] })).mockResolvedValueOnce(jsonResponse(200, {}));
    const res = await post({ messages: [{ role: "user", content: "ciclo applicativo per esterno" }] });
    expect(res.statusCode).toBe(502);
    expect(String(res.body?.error)).toContain("Fallback senza ricerca web");
  });

  it("eccezione di rete verso OpenAI: 500 con il messaggio", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNRESET"));
    const res = await post({ messages: [{ role: "user", content: "ciao" }] });
    expect(res).toMatchObject({ statusCode: 500, body: { error: "ECONNRESET" } });
  });
});

describe("immagini OpenAI (fetch simulato)", () => {
  beforeEach(() => fetchMock.mockResolvedValueOnce(authOk()));

  it("genera un'immagine senza foto e la restituisce come data URL", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: [{ b64_json: "QUJD" }] }));
    const res = await post({ messages: [{ role: "user", content: "genera una facciata gialla" }] });
    expect(res.body).toMatchObject({ content: "Ecco l'anteprima.", image: { url: "data:image/png;base64,QUJD", prompt: "genera una facciata gialla" } });
    const [url, init] = openAiCalls()[0];
    expect(url).toBe("https://api.openai.com/v1/images/generations");
    expect(JSON.parse(init.body)).toMatchObject({ model: "gpt-image-2.6-flare", size: "1024x1024", quality: "low", output_format: "png" });
  });

  it("modifica la foto inviata con images/edits", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: [{ url: "https://cdn.test/out.png" }] }));
    const res = await post({ messages: [{ role: "user", content: "simula RAL 7016" }], sourceImage: "data:image/jpeg;base64,/9j/AA==" });
    expect((res.body?.image as { url: string }).url).toBe("https://cdn.test/out.png");
    const [url, init] = openAiCalls()[0];
    expect(url).toBe("https://api.openai.com/v1/images/edits");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("image")).toBeInstanceOf(File);
  });

  it("se il primo modello fallisce prova quello di riserva", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(500, { error: { message: "errore mini" } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: [{ b64_json: "Wg==" }] }));
    const res = await post({ messages: [{ role: "user", content: "genera" }] });
    expect(res.statusCode).toBe(200);
    expect(openAiCalls().map(([, init]) => JSON.parse(init.body).model)).toEqual(["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]);
  });

  it("senza immagine nella risposta prova il modello successivo, poi 500", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: [{}] })).mockResolvedValueOnce(jsonResponse(200, { data: [] }));
    const res = await post({ messages: [{ role: "user", content: "genera" }] });
    expect(res.statusCode).toBe(500);
    expect(String(res.body?.error)).toContain("gpt-image-2.6-sunburst: nessuna immagine generata");
  });

  it("modello configurato spento: usa i modelli attuali e riporta tutti gli errori", async () => {
    vi.stubEnv("OPENAI_IMAGE_MODEL", "gpt-image-1");
    vi.stubEnv("OPENAI_IMAGE_QUALITY", "High");
    fetchMock.mockResolvedValueOnce(jsonResponse(504, { error: { message: "timeout" } }));
    const res = await post({ messages: [{ role: "user", content: "anteprima" }] });
    expect(res.statusCode).toBe(500);
    expect(String(res.body?.error)).toContain("gpt-image-2.6-flare: timeout");
    expect(openAiCalls()).toHaveLength(2);
    expect(JSON.parse(openAiCalls()[0][1].body).quality).toBe("high");
  });

  it("eccezione durante la modifica foto: errore con nome del modello", async () => {
    vi.stubEnv("OPENAI_IMAGE_QUALITY", "medium");
    fetchMock.mockRejectedValueOnce(new Error("rete giu"));
    const res = await post({ messages: [{ role: "user", content: "render" }], sourceImage: "data:image/png;base64,AA" });
    expect(res.statusCode).toBe(500);
    expect(String(res.body?.error)).toContain("gpt-image-2.6-flare: rete giu");
  });

  // BUG (sicurezza, gravita' media): api/paintpro-ai.ts, dataUrlToFile esegue fetch(sourceImage) su qualunque URL
  // ricevuto dal client. Un account autorizzato puo' far leggere al server indirizzi interni (SSRF).
  it("Corretto: non scarica URL arbitrari passati come sourceImage", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: [{ b64_json: "QQ==" }] }));
    fetchMock.mockResolvedValueOnce({ ok: true, blob: async () => new Blob(["x"], { type: "image/png" }) });
    await post({ messages: [{ role: "user", content: "simula colore" }], sourceImage: "http://169.254.169.254/latest/meta-data" });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain("http://169.254.169.254/latest/meta-data");
  });
});
