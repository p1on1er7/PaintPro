import { beforeEach, describe, expect, it, vi } from "vitest";

type AnyRow = { id: string; created_at?: string; updated_at?: string; [key: string]: unknown };

vi.mock("@/integrations/supabase/client", async () => (await import("../helpers/supabase-mock")).supabaseClientModule);

import * as data from "@/lib/app-data";
import { readLocalTable, saveLocalRow } from "@/lib/local-db";
import { supabaseMock } from "../helpers/supabase-mock";

const evento = (titolo: string, data_inizio: string) => ({
  titolo, descrizione: null, data_inizio, data_fine: null, luogo: null, cliente: null, tipo: "lavoro",
});
const item = (name: string, category = "attrezzatura") => ({
  category, name, quantity: 1, unit: "pz", price: 2, notes: null, metadata: { brand: "Marca", code: "C1" },
});
const preventivo = (cliente: string, totale: number) => ({
  cliente, ragione_sociale: null, luogo: null, data_lavoro: null, ora: null, note: null, voci: [], totale,
});

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("app-data in modalita' locale", () => {
  it("getCurrentUser restituisce l'utente locale senza toccare Supabase", async () => {
    const user = await data.getCurrentUser();
    expect(user).toMatchObject({ mode: "local", email: "locale@paintpro.app" });
    expect(supabaseMock.auth.getUser).not.toHaveBeenCalled();
    expect(supabaseMock.from).not.toHaveBeenCalled();
  });

  it("eventi: crea, ordina per data, modifica ed elimina", async () => {
    const b = await data.saveEvento(evento("B", "2026-05-02T08:00:00.000Z"));
    await data.saveEvento(evento("A", "2026-05-01T08:00:00.000Z"));
    expect((await data.listEventi()).map((e) => e.titolo)).toEqual(["A", "B"]);
    await data.saveEvento(evento("B modificato", b.data_inizio), b.id);
    expect((await data.listEventi()).map((e) => e.titolo)).toEqual(["A", "B modificato"]);
    await data.deleteEvento(b.id);
    expect((await data.listEventi()).map((e) => e.titolo)).toEqual(["A"]);
  });

  it("mostra solo i record dell'utente corrente", async () => {
    saveLocalRow<AnyRow>("eventi", { ...evento("Altrui", "2026-01-01T00:00:00Z"), user_id: "altro-utente" });
    saveLocalRow<AnyRow>("logistica_items", { ...item("Altrui"), user_id: "altro-utente" });
    saveLocalRow<AnyRow>("preventivi", { ...preventivo("Altrui", 1), user_id: "altro-utente" });
    saveLocalRow<AnyRow>("generated_images", { prompt: "p", result_url: "u", user_id: "altro-utente" });
    expect(await data.listEventi()).toEqual([]);
    expect(await data.listLogisticaItems()).toEqual([]);
    expect(await data.listPreventivi()).toEqual([]);
    expect(await data.listGeneratedImages()).toEqual([]);
  });

  it("logistica: crea, sposta di categoria, modifica ed elimina", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const older = await data.saveLogisticaItem(item("Rullo"));
    vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
    await data.saveLogisticaItem(item("Pennello"));
    vi.useRealTimers();
    expect((await data.listLogisticaItems()).map((i) => i.name)).toEqual(["Pennello", "Rullo"]);

    await data.moveLogisticaItem(older.id, "storico");
    expect((await data.listLogisticaItems()).find((i) => i.id === older.id)?.category).toBe("storico");
    await data.moveLogisticaItem("inesistente", "storico");

    await data.saveLogisticaItem({ ...item("Rullo grande"), price: 9 }, older.id);
    const updated = (await data.listLogisticaItems()).find((i) => i.id === older.id)!;
    expect(updated).toMatchObject({ name: "Rullo grande", price: 9 });

    await data.deleteLogisticaItem(older.id);
    expect((await data.listLogisticaItems()).map((i) => i.name)).toEqual(["Pennello"]);
  });

  it("preventivi: crea, modifica ed elimina", async () => {
    const p = await data.savePreventivo(preventivo("Cliente Uno", 100));
    await data.savePreventivo(preventivo("Cliente Uno", 150), p.id);
    expect((await data.listPreventivi())[0]).toMatchObject({ id: p.id, totale: 150 });
    await data.deletePreventivo(p.id);
    expect(await data.listPreventivi()).toEqual([]);
  });

  it("immagini generate: salva, evita doppioni, elimina; la pulizia cache non tocca i dati locali", async () => {
    const payload = { source_url: null, result_url: "https://img.test/1.png", prompt: "parete RAL 7016", color_code: "RAL 7016", zone: "parete" };
    const first = await data.saveGeneratedImage(payload);
    const again = await data.saveGeneratedImage(payload);
    expect(again.id).toBe(first.id);
    expect(await data.listGeneratedImages()).toHaveLength(1);
    data.cleanupGeneratedImagesCache();
    expect(readLocalTable("generated_images")).toHaveLength(1);
    await data.deleteGeneratedImage(first.id);
    expect(await data.listGeneratedImages()).toEqual([]);
  });
});
