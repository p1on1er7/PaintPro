import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; name: string; created_at?: string; updated_at?: string };

const KEY = "paintpro.local-db.v1";

async function loadDb() {
  vi.resetModules();
  return import("@/lib/local-db");
}

beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("local-db", () => {
  it("crea e conserva un utente locale con i valori predefiniti", async () => {
    const db = await loadDb();
    const user = db.ensureLocalUser();
    expect(user).toMatchObject({ email: "locale@paintpro.app", displayName: "Titolare PaintPro", mode: "local" });
    expect(user.id).toBeTruthy();
    expect(db.ensureLocalUser().id).toBe(user.id);
    expect(JSON.parse(window.localStorage.getItem(KEY)!).user.id).toBe(user.id);
  });

  it("restituisce una tabella vuota se non esiste", async () => {
    const db = await loadDb();
    expect(db.readLocalTable("eventi")).toEqual([]);
  });

  it("inserisce una riga con id e date, la nuova riga va in cima", async () => {
    const db = await loadDb();
    const first = db.saveLocalRow<Row>("t", { name: "a" });
    const second = db.saveLocalRow<Row>("t", { name: "b" });
    expect(first.id).toBeTruthy();
    expect(first.created_at).toBeTruthy();
    expect(first.updated_at).toBeTruthy();
    expect(db.readLocalTable<Row>("t").map((r) => r.name)).toEqual(["b", "a"]);
    expect(second.id).not.toBe(first.id);
  });

  it("aggiorna una riga esistente conservando created_at", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
    const db = await loadDb();
    const row = db.saveLocalRow<Row>("t", { name: "a" });
    vi.setSystemTime(new Date("2026-01-02T10:00:00Z"));
    const updated = db.saveLocalRow<Row>("t", { id: row.id, name: "a2" });
    vi.useRealTimers();
    expect(updated.created_at).toBe("2026-01-01T10:00:00.000Z");
    expect(updated.updated_at).toBe("2026-01-02T10:00:00.000Z");
    expect(db.readLocalTable("t")).toHaveLength(1);
  });

  it("elimina una riga e svuota una tabella", async () => {
    const db = await loadDb();
    const a = db.saveLocalRow<{ id: string; n: number }>("t", { n: 1 });
    db.saveLocalRow<{ id: string; n: number }>("t", { n: 2 });
    db.deleteLocalRow("t", a.id);
    expect(db.readLocalTable<{ id: string; n: number }>("t").map((r) => r.n)).toEqual([2]);
    db.clearLocalTable("t");
    expect(db.readLocalTable("t")).toEqual([]);
    db.clearLocalTable("assente");
    expect(db.readLocalTable("assente")).toEqual([]);
  });

  it("ricrea lo stato se i dati salvati sono corrotti", async () => {
    window.localStorage.setItem(KEY, "{non json");
    const db = await loadDb();
    expect(db.ensureLocalUser().id).toBeTruthy();
    expect(() => JSON.parse(window.localStorage.getItem(KEY)!)).not.toThrow();
  });

  it("rigenera l'utente se quello salvato non ha id, mantenendo le tabelle", async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ user: { email: "x" }, tables: { t: [{ id: "1" }] } }));
    const db = await loadDb();
    expect(db.ensureLocalUser().id).toBeTruthy();
    expect(db.readLocalTable("t")).toEqual([{ id: "1" }]);
  });

  it("funziona in memoria se localStorage non e' leggibile", async () => {
    const db = await loadDb();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("bloccato");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("bloccato");
    });
    const user = db.ensureLocalUser();
    db.saveLocalRow<{ id: string; n: number }>("t", { n: 1 });
    expect(db.ensureLocalUser().id).toBe(user.id);
    expect(db.readLocalTable("t")).toHaveLength(1);
  });

  it("usa un id di riserva se crypto.randomUUID non esiste", async () => {
    vi.stubGlobal("crypto", {});
    const db = await loadDb();
    const row = db.saveLocalRow<{ id: string }>("t", {});
    vi.unstubAllGlobals();
    expect(row.id).toMatch(/^pp-\d+-/);
  });
});
