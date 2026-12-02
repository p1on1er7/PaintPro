import { beforeEach, describe, expect, it, vi } from "vitest";

type AnyRow = { id: string; created_at?: string; updated_at?: string; [key: string]: unknown };

vi.hoisted(() => {
  vi.stubEnv("VITE_APP_MODE", "cloud");
});
vi.mock("@/integrations/supabase/client", async () => (await import("../helpers/supabase-mock")).supabaseClientModule);

import * as data from "@/lib/app-data";
import { readLocalTable, saveLocalRow } from "@/lib/local-db";
import { createSignedUrl, queryCalls, queueResult, resetSupabaseMock, supabaseMock } from "../helpers/supabase-mock";

const cloudUser = { id: "u1", email: "titolare@example.test", user_metadata: { display_name: "Titolare Fittizio" } };

beforeEach(() => {
  resetSupabaseMock();
  window.localStorage.clear();
  supabaseMock.auth.getUser.mockResolvedValue({ data: { user: cloudUser } });
});

const ops = (index = -1) => queryCalls.at(index)!.ops.map(([name, args]) => [name, ...args]);

describe("app-data in modalita' cloud (Supabase simulato)", () => {
  it("getCurrentUser mappa nome visualizzato, email e assenza di utente", async () => {
    expect(await data.getCurrentUser()).toEqual({ id: "u1", email: "titolare@example.test", displayName: "Titolare Fittizio", mode: "cloud" });
    supabaseMock.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "u2", email: "x@example.test", user_metadata: { display_name: "  " } } } });
    expect((await data.getCurrentUser())?.displayName).toBe("x@example.test");
    supabaseMock.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "u3" } } });
    expect((await data.getCurrentUser())?.displayName).toBe("Utente PaintPro");
    supabaseMock.auth.getUser.mockResolvedValueOnce({ data: { user: null } });
    expect(await data.getCurrentUser()).toBeNull();
  });

  it("senza sessione il salvataggio viene rifiutato", async () => {
    supabaseMock.auth.getUser.mockResolvedValue({ data: { user: null } });
    await expect(data.saveEvento({ titolo: "x", descrizione: null, data_inizio: "2026-01-01", data_fine: null, luogo: null, cliente: null, tipo: "lavoro" })).rejects.toThrow("Utente non disponibile");
  });

  it("listEventi ordina per data e propaga gli errori", async () => {
    queueResult("eventi", { data: [{ id: "e1" }] });
    expect(await data.listEventi()).toEqual([{ id: "e1" }]);
    expect(ops()).toEqual([["select", "*"], ["order", "data_inizio", { ascending: true }]]);
    queueResult("eventi", { data: null });
    expect(await data.listEventi()).toEqual([]);
    queueResult("eventi", { error: new Error("rete") });
    await expect(data.listEventi()).rejects.toThrow("rete");
  });

  it.each([
    ["eventi", "saveEvento", "deleteEvento", "listEventi"],
    ["logistica_items", "saveLogisticaItem", "deleteLogisticaItem", "listLogisticaItems"],
    ["preventivi", "savePreventivo", "deletePreventivo", "listPreventivi"],
  ] as const)("%s: insert, update con user_id, delete e gestione errori", async (table, save, remove, list) => {
    const saveFn = data[save] as (payload: Record<string, unknown>, id?: string) => Promise<unknown>;
    const removeFn = data[remove] as (id: string) => Promise<unknown>;
    const listFn = data[list] as () => Promise<unknown[]>;

    queueResult(table, { data: { id: "nuovo" } });
    expect(await saveFn({ campo: 1 })).toEqual({ id: "nuovo" });
    expect(ops()).toEqual([["insert", { campo: 1, user_id: "u1" }], ["select", "*"], ["single"]]);

    expect(await saveFn({ campo: 2 }, "id-1")).toEqual({ campo: 2, user_id: "u1", id: "id-1" });
    expect(ops()).toEqual([["update", { campo: 2, user_id: "u1" }], ["eq", "id", "id-1"]]);

    queueResult(table, { error: new Error("update negato") });
    await expect(saveFn({ campo: 3 }, "id-1")).rejects.toThrow("update negato");
    queueResult(table, { error: new Error("insert negato") });
    await expect(saveFn({ campo: 3 })).rejects.toThrow("insert negato");

    await removeFn("id-1");
    expect(ops()).toEqual([["delete"], ["eq", "id", "id-1"]]);
    queueResult(table, { error: new Error("delete negato") });
    await expect(removeFn("id-1")).rejects.toThrow("delete negato");

    queueResult(table, { error: new Error("lettura negata") });
    await expect(listFn()).rejects.toThrow("lettura negata");
  });

  it("moveLogisticaItem aggiorna solo la categoria", async () => {
    await data.moveLogisticaItem("i1", "storico");
    expect(ops()).toEqual([["update", { category: "storico" }], ["eq", "id", "i1"]]);
    queueResult("logistica_items", { error: new Error("no") });
    await expect(data.moveLogisticaItem("i1", "storico")).rejects.toThrow("no");
  });

  it("listGeneratedImages firma gli URL dello storage privato e lascia gli altri invariati", async () => {
    queueResult("generated_images", {
      data: [
        { id: "1", result_url: "https://progetto.supabase.co/storage/v1/object/public/paintpro/u1/a%20b.png" },
        { id: "2", result_url: "https://altro.test/x.png" },
        { id: "3", result_url: "non-un-url" },
        { id: "4", result_url: "https://progetto.supabase.co/storage/v1/object/public/paintpro/u1/c.png" },
      ],
    });
    createSignedUrl
      .mockResolvedValueOnce({ data: { signedUrl: "https://firmato.test/a" }, error: null })
      .mockResolvedValueOnce({ data: null, error: new Error("negato") });
    const images = await data.listGeneratedImages();
    expect(images.map((i) => i.result_url)).toEqual([
      "https://firmato.test/a",
      "https://altro.test/x.png",
      "non-un-url",
      "https://progetto.supabase.co/storage/v1/object/public/paintpro/u1/c.png",
    ]);
    expect(createSignedUrl).toHaveBeenCalledWith("u1/a b.png", 3600);
    expect(ops(0)).toContainEqual(["limit", 12]);
    queueResult("generated_images", { error: new Error("x") });
    await expect(data.listGeneratedImages()).rejects.toThrow("x");
  });

  it("senza persistenza remota le immagini non vengono scritte su Supabase", async () => {
    const saved = await data.saveGeneratedImage({ source_url: null, result_url: "data:image/png;base64,AA", prompt: "p", color_code: null, zone: null });
    expect(saved.id).toMatch(/^unsaved-/);
    expect(saved.user_id).toBe("u1");
    expect(supabaseMock.from).not.toHaveBeenCalled();

    saveLocalRow<AnyRow>("generated_images", { prompt: "p", result_url: "u", user_id: "u1" });
    const [row] = readLocalTable<{ id: string }>("generated_images");
    await data.deleteGeneratedImage(row.id);
    expect(readLocalTable("generated_images")).toEqual([]);
    expect(supabaseMock.from).not.toHaveBeenCalled();

    saveLocalRow<AnyRow>("generated_images", { prompt: "p", result_url: "u", user_id: "u1" });
    data.cleanupGeneratedImagesCache();
    expect(readLocalTable("generated_images")).toEqual([]);
  });
});

describe("app-data cloud con persistenza remota delle immagini", () => {
  it("inserisce e cancella le immagini su Supabase", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_PERSIST_REMOTE_GENERATED_IMAGES", "true");
    const fresh = await import("@/lib/app-data");
    supabaseMock.auth.getUser.mockResolvedValue({ data: { user: cloudUser } });
    queueResult("generated_images", { data: { id: "img1" } });
    expect(await fresh.saveGeneratedImage({ source_url: null, result_url: "u", prompt: "p", color_code: null, zone: null })).toEqual({ id: "img1" });
    await fresh.deleteGeneratedImage("img1");
    expect(queryCalls.at(-1)!.ops).toEqual([["delete", []], ["eq", ["id", "img1"]]]);
    queueResult("generated_images", { error: new Error("insert") });
    await expect(fresh.saveGeneratedImage({ source_url: null, result_url: "u", prompt: "p", color_code: null, zone: null })).rejects.toThrow("insert");
    queueResult("generated_images", { error: new Error("delete") });
    await expect(fresh.deleteGeneratedImage("img1")).rejects.toThrow("delete");
  });
});
