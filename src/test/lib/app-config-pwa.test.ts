import { afterEach, describe, expect, it, vi } from "vitest";

async function loadConfig(env: Record<string, string>) {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  return import("@/lib/app-config");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("app-config", () => {
  it("di default usa dati e AI locali, senza backend in sviluppo", async () => {
    const c = await loadConfig({ VITE_APP_MODE: "", VITE_AI_MODE: "", VITE_AI_BACKEND_URL: "" });
    expect(c.isLocalDataMode).toBe(true);
    expect(c.appConfig.appMode).toBe("local");
    expect(c.effectiveAiMode).toBe("local");
    expect(c.hasAiBackend).toBe(false);
    expect(c.appConfig.useCloudAi).toBe(false);
    expect(c.appConfig.preferLocalAi).toBe(true);
    expect(c.appConfig.ollamaUrl).toBe("http://127.0.0.1:11434");
    expect(c.appConfig.localOwnerEmail).toBe("locale@paintpro.app");
    expect(c.hasLocalImageApi).toBe(false);
    expect(c.supabaseConfigured).toBe(true);
  });

  it("modalita' cloud: AI ibrida e backend configurato", async () => {
    const c = await loadConfig({ VITE_APP_MODE: " Cloud ", VITE_AI_MODE: "", VITE_AI_BACKEND_URL: "/api/paintpro-ai" });
    expect(c.isLocalDataMode).toBe(false);
    expect(c.effectiveAiMode).toBe("hybrid");
    expect(c.appConfig.useCloudAi).toBe(true);
    expect(c.aiBackendUrl).toBe("/api/paintpro-ai");
  });

  it("rispetta VITE_AI_MODE valido e ignora valori sconosciuti", async () => {
    expect((await loadConfig({ VITE_APP_MODE: "cloud", VITE_AI_MODE: "off" })).effectiveAiMode).toBe("off");
    expect((await loadConfig({ VITE_APP_MODE: "cloud", VITE_AI_MODE: "boh" })).effectiveAiMode).toBe("hybrid");
    const cloudOnly = await loadConfig({ VITE_APP_MODE: "cloud", VITE_AI_MODE: "cloud" });
    expect(cloudOnly.appConfig.preferLocalAi).toBe(false);
  });

  it("legge le variabili opzionali ripulendo gli spazi", async () => {
    const c = await loadConfig({
      VITE_OLLAMA_URL: " http://ollama:1 ",
      VITE_OLLAMA_MODEL: "m",
      VITE_LOCAL_IMAGE_API_URL: "http://img",
      VITE_PERSIST_REMOTE_GENERATED_IMAGES: "TRUE",
      VITE_LOCAL_OWNER_NAME: "Mario Fittizio",
      VITE_LOCAL_OWNER_EMAIL: "mario@example.test",
    });
    expect(c.appConfig.ollamaUrl).toBe("http://ollama:1");
    expect(c.appConfig.ollamaModel).toBe("m");
    expect(c.hasLocalImageApi).toBe(true);
    expect(c.appConfig.persistRemoteGeneratedImages).toBe(true);
    expect(c.appConfig.localOwnerName).toBe("Mario Fittizio");
    expect(c.appConfig.localOwnerEmail).toBe("mario@example.test");
  });
});

describe("pwa", () => {
  it("al load rimuove service worker e cache esistenti", async () => {
    const unregister = vi.fn().mockResolvedValue(true);
    const getRegistrations = vi.fn().mockResolvedValue([{ unregister }, { unregister }]);
    Object.defineProperty(navigator, "serviceWorker", { value: { getRegistrations }, configurable: true });
    const del = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("caches", { keys: vi.fn().mockResolvedValue(["a", "b"]), delete: del });
    const { registerPaintProPwa } = await import("@/lib/pwa");
    const add = vi.spyOn(window, "addEventListener");
    registerPaintProPwa();
    const handler = add.mock.calls.find(([name]) => name === "load")![1] as () => Promise<void>;
    await handler();
    expect(unregister).toHaveBeenCalledTimes(2);
    expect(del).toHaveBeenCalledWith("a");
    expect(del).toHaveBeenCalledWith("b");
    add.mockRestore();
  });

  it("registra l'errore senza interrompere l'app", async () => {
    Object.defineProperty(navigator, "serviceWorker", { value: { getRegistrations: vi.fn().mockRejectedValue(new Error("x")) }, configurable: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { registerPaintProPwa } = await import("@/lib/pwa");
    const add = vi.spyOn(window, "addEventListener");
    registerPaintProPwa();
    const handler = add.mock.calls.find(([name]) => name === "load")![1] as () => Promise<void>;
    await handler();
    expect(error).toHaveBeenCalledWith("PWA cleanup error:", expect.any(Error));
    add.mockRestore();
    error.mockRestore();
  });

  it("non fa nulla se il browser non supporta i service worker", async () => {
    const nav = navigator as unknown as Record<string, unknown>;
    delete nav.serviceWorker;
    const { registerPaintProPwa } = await import("@/lib/pwa");
    const add = vi.spyOn(window, "addEventListener");
    registerPaintProPwa();
    expect(add.mock.calls.some(([name]) => name === "load")).toBe(false);
    add.mockRestore();
  });
});
