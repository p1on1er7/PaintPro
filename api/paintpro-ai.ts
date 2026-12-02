import { createHash } from "node:crypto";

// Keep these public anon credentials local to this function: Vercel packages api/ separately.
const PAINTPRO_SUPABASE_URL = "https://gnmomhozgwbdchlxiath.supabase.co";
const PAINTPRO_SUPABASE_ANON_KEY = "sb_publishable_MQwcTUaBZjLgFnFvTOwBOA_RMxEx5Z3";

const PRIVATE_ACCOUNT_HASHES = new Set([
  "f042bbb7a5554b01850bad53abc5ca5fbb7184b4e2a784fa9f654a8c1b0aa99a",
  "0ff1277dba4c40f61cf1497228f73266f5b959355683363be0df35185d33c819",
]);

type ApiResponse = {
  setHeader: (name: string, value: string) => void;
  status: (status: number) => ApiResponse;
  json: (body: unknown) => unknown;
  end: () => unknown;
};

type ApiRequest = {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
};

type OpenAiResponseData = {
  output_text?: unknown;
  output?: Array<{
    text?: unknown;
    output_text?: unknown;
    content?: Array<{ text?: unknown; output_text?: unknown; content?: unknown; refusal?: unknown }>;
  }>;
  status?: string;
  incomplete_details?: { reason?: string };
  usage?: { output_tokens?: number; output_tokens_details?: { reasoning_tokens?: number } };
};

function sendJson(res: ApiResponse, body: unknown, status = 200) {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json(body);
}

const SYSTEM_PROMPT = `Sei PaintPro AI, assistente di un decoratore italiano.
Rispondi sempre in italiano, in modo conciso, pratico e professionale.
Privilegia consigli operativi, materiali, colori, cicli applicativi, stime rapide e sequenze di lavoro.
Se l'utente chiede un'anteprima immagine, non spiegare troppo: genera o modifica l'immagine e conferma brevemente.`;

const IMAGE_PATTERN = /(genera|simula|\bmostra\b|anteprima|render|fammi vedere|preview)/i;
const WEB_SEARCH_PATTERN =
  /(internet|online|cerca|aggiornat|scheda tecnica|normativa|metodo|metodologia|ciclo applicativo|supporto|fondo|primer|fissativo|muffa|umidita|facciata|esterno|resina|microcemento|spatolato|velatura|cebos|sikkens|boero|kerakoll|mapei|oikos|san marco|caparol)/i;

function getEnv(name: string, fallback = "") {
  return typeof process !== "undefined" ? process.env[name] ?? fallback : fallback;
}

function getEnvBool(name: string, fallback = false) {
  const value = getEnv(name);
  if (!value) return fallback;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function getEnvNumber(name: string, fallback: number) {
  const value = Number(getEnv(name));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function authorizeRequest(req: { headers?: Record<string, string | string[] | undefined> }) {
  const rawAuthorization = req.headers?.authorization;
  const authorization = Array.isArray(rawAuthorization) ? rawAuthorization[0] : rawAuthorization;
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return { error: "Accedi a PaintPro per usare l'assistente AI.", status: 401 };

  try {
    const response = await fetch(`${PAINTPRO_SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: PAINTPRO_SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { error: "Sessione scaduta. Accedi di nuovo a PaintPro.", status: 401 };

    const user = (await response.json()) as { id?: string; email?: string };
    if (!user.id) return { error: "Sessione non valida.", status: 401 };

    const allowedEmails = getEnv("PAINTPRO_ALLOWED_EMAILS")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean);
    const email = user.email?.trim().toLowerCase() ?? "";
    const authorized = allowedEmails.length
      ? allowedEmails.includes(email)
      : PRIVATE_ACCOUNT_HASHES.has(createHash("sha256").update(email).digest("hex"));
    if (!authorized) {
      return { error: "Questo account non e' autorizzato a usare PaintPro AI.", status: 403 };
    }

    return { userId: user.id };
  } catch {
    return { error: "Impossibile verificare la sessione. Riprova tra poco.", status: 503 };
  }
}

function uniqueValues(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

// OpenAI shut down gpt-image-1 (23/10/2026) and gpt-image-1-mini, gpt-image-1.5,
// chatgpt-image-latest (01/12/2026). A configured retired model is skipped.
export const CURRENT_IMAGE_MODELS = ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"];
const RETIRED_IMAGE_MODEL = /^(gpt-image-1(\.5|-mini)?|chatgpt-image-latest)$/i;

export function imageModelsToTry(configuredModel: string) {
  const configured = configuredModel.trim();
  return uniqueValues([...(configured && !RETIRED_IMAGE_MODEL.test(configured) ? [configured] : []), ...CURRENT_IMAGE_MODELS]);
}

function looksLikeImageRequest(text: string) {
  return IMAGE_PATTERN.test(text);
}

function shouldUseWebSearch(messages: Array<{ role: string; content: string }>, appContext: string) {
  if (!getEnvBool("OPENAI_ENABLE_WEB_SEARCH", true)) return false;
  const lastUserMessage = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
  return WEB_SEARCH_PATTERN.test(lastUserMessage) || WEB_SEARCH_PATTERN.test(appContext);
}

function buildInstructions(appContext: string) {
  const context = typeof appContext === "string" && appContext.trim() ? `\n\n${appContext.trim()}` : "";
  return `${SYSTEM_PROMPT}
Quando dai consigli tecnici, ragiona come un capocantiere esperto: prima verifica supporto e condizioni, poi proponi ciclo, materiali, tempi e rischi.
Se hai accesso alla ricerca web e la domanda riguarda metodi, prodotti, schede tecniche o informazioni aggiornabili, usa fonti aggiornate e segnala quando stai facendo una stima pratica.
Non inventare dati di schede tecniche: se non sei sicuro, dillo e suggerisci una verifica sul prodotto specifico.${context}`;
}

function extractTextContent(input: unknown) {
  if (typeof input === "string") return input;
  if (Array.isArray(input)) {
    return input
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "text" in item && typeof item.text === "string") return item.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }

  return "";
}

export function extractResponseText(data: OpenAiResponseData) {
  const directText = extractTextContent(data?.output_text);
  if (directText) return directText;

  const output = Array.isArray(data?.output) ? data.output : [];
  const parts: string[] = [];

  for (const item of output) {
    // A message item carries its text in the content array, read once by the loop below;
    // reading it here as well duplicated every cloud answer.
    const itemText = extractTextContent(item?.text ?? item?.output_text ?? (typeof item?.content === "string" ? item.content : undefined));
    if (itemText) parts.push(itemText);

    const content = Array.isArray(item?.content) ? item.content : [];
    for (const contentItem of content) {
      if (typeof contentItem?.text === "string") parts.push(contentItem.text);
      if (typeof contentItem?.output_text === "string") parts.push(contentItem.output_text);
      if (typeof contentItem?.content === "string") parts.push(contentItem.content);
      if (typeof contentItem?.refusal === "string") parts.push(contentItem.refusal);
    }
  }

  return parts.join("\n").trim();
}

function isReasoningModel(model: string) {
  return /^(gpt-5|o\d|o\d-)/i.test(model);
}

function buildEmptyTextError(data: OpenAiResponseData) {
  const status = data?.status ? `status ${data.status}` : "risposta senza testo";
  const reason = data?.incomplete_details?.reason ? `, motivo ${data.incomplete_details.reason}` : "";
  const usage = data?.usage?.output_tokens
    ? `, output token ${data.usage.output_tokens}${data.usage?.output_tokens_details?.reasoning_tokens ? ` di cui ${data.usage.output_tokens_details.reasoning_tokens} di ragionamento` : ""}`
    : "";

  return `OpenAI ha risposto ma non ha prodotto testo visibile (${status}${reason}${usage}).`;
}

async function dataUrlToFile(dataUrl: string, fileName: string) {
  const match = dataUrl.match(/^data:(.*?);base64,(.*)$/);
  // Only inline base64 images are accepted: fetching a client-supplied URL would let the
  // server read arbitrary addresses (SSRF).
  if (!match || !/^image\//.test(match[1])) {
    throw new Error("Foto non valida: invia l'immagine come data URL base64.");
  }

  const [, mimeType, base64] = match;
  const bytes = Buffer.from(base64, "base64");
  return new File([bytes], fileName, { type: mimeType || "image/jpeg" });
}

async function parseOpenAiError(response: Response) {
  const raw = await response.text();
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; code?: string; type?: string } };
    const message = parsed.error?.message || raw;
    const code = parsed.error?.code ? ` (${parsed.error.code})` : "";
    return `${message}${code}`;
  } catch {
    return raw || `Errore OpenAI ${response.status}`;
  }
}

async function callOpenAiText(messages: Array<{ role: string; content: string }>, appContext: string) {
  const apiKey = getEnv("OPENAI_API_KEY");
  const model = getEnv("OPENAI_TEXT_MODEL", "gpt-5-mini");
  const maxOutputTokens = getEnvNumber("OPENAI_TEXT_MAX_OUTPUT_TOKENS", 2200);
  const reasoningEffort = getEnv("OPENAI_TEXT_REASONING_EFFORT", "minimal");
  const useWebSearch = shouldUseWebSearch(messages, appContext);

  const buildBody = (withWebSearch: boolean) => ({
    model,
    instructions: buildInstructions(appContext),
    input: messages.map((message) => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content,
    })),
    max_output_tokens: maxOutputTokens,
    ...(isReasoningModel(model) ? { reasoning: { effort: reasoningEffort } } : {}),
    ...(withWebSearch
      ? {
          max_tool_calls: 2,
          tools: [
            {
              type: "web_search",
              user_location: {
                type: "approximate",
                country: "IT",
                timezone: "Europe/Rome",
              },
            },
          ],
        }
      : {}),
  });

  let response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(buildBody(useWebSearch)),
  });

  if (!response.ok) {
    const firstError = await parseOpenAiError(response);
    if (useWebSearch) {
      response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildBody(false)),
      });

      if (!response.ok) {
        return { error: `${firstError}\nFallback senza ricerca web: ${await parseOpenAiError(response)}`, status: response.status };
      }
    } else {
      return { error: firstError, status: response.status };
    }
  }

  const data = await response.json();
  let content = extractResponseText(data);

  if (!content && useWebSearch) {
    response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildBody(false)),
    });

    if (!response.ok) {
      return { error: `${buildEmptyTextError(data)}\nFallback senza ricerca web: ${await parseOpenAiError(response)}`, status: response.status };
    }

    const fallbackData = await response.json();
    content = extractResponseText(fallbackData);
    if (!content) {
      return { error: `${buildEmptyTextError(data)}\nFallback senza ricerca web: ${buildEmptyTextError(fallbackData)}`, status: 502 };
    }
  }

  if (!content) {
    return { error: buildEmptyTextError(data), status: 502 };
  }

  return { content };
}

async function callOpenAiImage(prompt: string, sourceImage: string | null) {
  const apiKey = getEnv("OPENAI_API_KEY");
  const size = getEnv("OPENAI_IMAGE_SIZE", "1024x1024");
  const quality = getEnv("OPENAI_IMAGE_QUALITY", "low").trim().toLowerCase();
  const models = imageModelsToTry(getEnv("OPENAI_IMAGE_MODEL", CURRENT_IMAGE_MODELS[0]));
  const format = getEnv("OPENAI_IMAGE_FORMAT", "png");
  const finalPrompt = [
    "Crea un'anteprima fotorealistica per un lavoro da decoratore/imbianchino.",
    "Se ricevi una foto sorgente, trattala come vincolo forte: conserva composizione, prospettiva, geometria, luce, ombre, materiali non richiesti e tutti gli oggetti presenti.",
    "Modifica esclusivamente le superfici richieste dall'utente, soprattutto pareti, facciate, bordi o cornici indicati.",
    "Non cambiare pavimenti, serramenti, mobili, tetto, vegetazione, persone, impianti, texture non richieste o proporzioni architettoniche.",
    "Il risultato deve sembrare una simulazione colore professionale sulla foto originale, non un nuovo ambiente inventato.",
    "Non aggiungere testo, loghi o scritte nell'immagine.",
    prompt,
  ].join("\n");

  const errors: string[] = [];
  let lastError = "";

  for (const model of models) {
    if (lastError) errors.push(lastError);
    lastError = "";
    try {
      if (!sourceImage) {
        const response = await fetch("https://api.openai.com/v1/images/generations", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            prompt: finalPrompt,
            size,
            quality,
            output_format: format,
          }),
        });

        if (!response.ok) {
          lastError = `${model}: ${await parseOpenAiError(response)}`;
          continue;
        }

        const data = await response.json();
        const base64 = data.data?.[0]?.b64_json;
        const url = data.data?.[0]?.url;
        if (!base64 && !url) {
          lastError = `${model}: nessuna immagine generata`;
          continue;
        }

        return { url: base64 ? `data:image/${format};base64,${base64}` : url };
      }

      const file = await dataUrlToFile(sourceImage, "source-image.jpg");
      const formData = new FormData();
      formData.append("model", model);
      formData.append("prompt", finalPrompt);
      formData.append("size", size);
      formData.append("quality", quality);
      formData.append("output_format", format);
      formData.append("image", file);

      const response = await fetch("https://api.openai.com/v1/images/edits", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: formData,
      });

      if (!response.ok) {
        lastError = `${model}: ${await parseOpenAiError(response)}`;
        continue;
      }

      const data = await response.json();
      const base64 = data.data?.[0]?.b64_json;
      const url = data.data?.[0]?.url;
      if (!base64 && !url) {
        lastError = `${model}: nessuna immagine generata`;
        continue;
      }

      return { url: base64 ? `data:image/${format};base64,${base64}` : url };
    } catch (error) {
      lastError =
        error instanceof Error
          ? `${model}: ${error.message}`
          : `${model}: errore durante la generazione immagine`;
    }
  }

  if (lastError) errors.push(lastError);
  return {
    error:
      `${errors.join(" | ") || "Nessun modello immagine disponibile."} ` +
      "Se ricevi 504, la generazione supera il tempo massimo della funzione Vercel: usa qualita' low.",
    status: 500,
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET" && req.method !== "POST") return sendJson(res, { error: "Method not allowed" }, 405);

  const authorization = await authorizeRequest(req);
  if ("error" in authorization) {
    return sendJson(res, { error: authorization.error }, authorization.status);
  }

  if (req.method === "GET") {
    return sendJson(res, {
      ok: true,
      userId: authorization.userId,
    });
  }

  if (!getEnv("OPENAI_API_KEY")) {
    return sendJson(res, { error: "OPENAI_API_KEY non configurata" }, 500);
  }

  let parsedBody: unknown;
  try {
    parsedBody = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body ?? {};
  } catch {
    return sendJson(res, { error: "Richiesta non valida: JSON malformato." }, 400);
  }

  try {
    const body = parsedBody as {
      messages?: Array<{ role: string; content: string }>;
      sourceImage?: string | null;
      appContext?: string;
    };
    const { messages = [], sourceImage = null, appContext = "" } = body;
    const safeMessages = Array.isArray(messages)
      ? messages
          .filter((message) => message && typeof message.content === "string" && typeof message.role === "string")
          .slice(-8)
          .map((message) => ({ role: message.role, content: message.content }))
      : [];

    const lastUserMessage = [...safeMessages].reverse().find((message) => message.role === "user")?.content ?? "";
    if (!lastUserMessage.trim()) {
      return sendJson(res, { error: "Messaggio mancante" }, 400);
    }

    if (looksLikeImageRequest(lastUserMessage)) {
      const imageResult = await callOpenAiImage(lastUserMessage, sourceImage);
      if ("error" in imageResult) {
        return sendJson(res, { error: imageResult.error }, imageResult.status || 500);
      }

      return sendJson(res, {
        content: "Ecco l'anteprima.",
        image: {
          url: imageResult.url,
          prompt: lastUserMessage,
          colore: null,
          zona: null,
        },
        savedToHistory: false,
      });
    }

    const textResult = await callOpenAiText(safeMessages, String(appContext || ""));
    if ("error" in textResult) {
      return sendJson(res, { error: textResult.error }, textResult.status || 500);
    }

    return sendJson(res, {
      content: textResult.content,
      image: null,
      savedToHistory: false,
    });
  } catch (error) {
    return sendJson(
      res,
      { error: error instanceof Error ? error.message : "Errore interno" },
      500,
    );
  }
}
