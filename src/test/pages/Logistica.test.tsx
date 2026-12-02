import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Logistica from "@/pages/Logistica";
import { readLocalTable } from "@/lib/local-db";
import { iconButtons, renderPage } from "../helpers/render-page";

type Row = { id: string; name: string; category: string; quantity: number | null; price: number | null; metadata: { brand?: string; code?: string } };

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

async function openPage() {
  renderPage(<Logistica />);
  await waitFor(() => expect(screen.getAllByText("Vuoto. Aggiungi un elemento.")).toHaveLength(4));
}

async function addItem(categoryIndex: number, name: string, extra: Record<string, string> = {}) {
  fireEvent.click(screen.getAllByRole("button", { name: /Aggiungi/ })[categoryIndex]);
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByPlaceholderText("es. Pennello tondo n.10"), { target: { value: name } });
  for (const [placeholder, value] of Object.entries(extra)) {
    fireEvent.change(within(dialog).getByPlaceholderText(placeholder), { target: { value } });
  }
  fireEvent.click(within(dialog).getByRole("button", { name: "Aggiungi" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}

describe("Logistica (modalita' locale)", () => {
  it("mostra le 4 categorie vuote con i contatori a zero", async () => {
    await openPage();
    for (const label of ["Attrezzi e strumenti", "Vernici e materiali", "Lista spesa", "Storico acquisti"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it("non salva un elemento senza nome", async () => {
    await openPage();
    fireEvent.click(screen.getAllByRole("button", { name: /Aggiungi/ })[0]);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Aggiungi" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(readLocalTable("logistica_items")).toEqual([]);
  });

  it("crea un elemento con marca, codice e prezzo e lo salva nel registro locale", async () => {
    await openPage();
    await addItem(1, "Idropittura bianca", { "CEBOS, Sikkens...": "MarcaFinta", "RAL 9010": "RAL 9010", "pz, lt, kg, m²": "lt" });
    expect(await screen.findByText("Idropittura bianca")).toBeInTheDocument();
    expect(screen.getByText("MarcaFinta")).toBeInTheDocument();
    const [row] = readLocalTable<Row>("logistica_items");
    expect(row).toMatchObject({ name: "Idropittura bianca", category: "colori", quantity: 1, price: null, metadata: { brand: "MarcaFinta", code: "RAL 9010" } });
  });

  it("modifica un elemento esistente", async () => {
    await openPage();
    await addItem(0, "Rullo");
    fireEvent.click(iconButtons("pencil")[0]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Modifica elemento")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByPlaceholderText("es. Pennello tondo n.10"), { target: { value: "Rullo 25 cm" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva modifiche" }));
    expect(await screen.findByText("Rullo 25 cm")).toBeInTheDocument();
    expect(readLocalTable<Row>("logistica_items")).toHaveLength(1);
  });

  it("sposta un elemento dalla lista spesa allo storico", async () => {
    await openPage();
    await addItem(2, "Nastro carta");
    fireEvent.click(await screen.findByRole("button", { name: /Acquistato/ }));
    await waitFor(() => expect(readLocalTable<Row>("logistica_items")[0].category).toBe("storico"));
    expect(screen.queryByRole("button", { name: /Acquistato/ })).not.toBeInTheDocument();
  });

  it("elimina solo dopo conferma", async () => {
    await openPage();
    await addItem(0, "Scala");
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(iconButtons("trash2")[0] ?? iconButtons("trash-2")[0]);
    expect(readLocalTable("logistica_items")).toHaveLength(1);
    fireEvent.click(iconButtons("trash2")[0] ?? iconButtons("trash-2")[0]);
    await waitFor(() => expect(screen.queryByText("Scala")).not.toBeInTheDocument());
    expect(readLocalTable("logistica_items")).toEqual([]);
  });

  // BUG: src/pages/Logistica.tsx:98 usa `Number(form.quantity) || 1`: una quantita' 0 (es. materiale finito) diventa 1.
  it.fails("BUG: una quantita' 0 viene salvata come 0", async () => {
    await openPage();
    fireEvent.click(screen.getAllByRole("button", { name: /Aggiungi/ })[1]);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText("es. Pennello tondo n.10"), { target: { value: "Stucco" } });
    fireEvent.change(within(dialog).getByDisplayValue("1"), { target: { value: "0" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Aggiungi" }));
    await waitFor(() => expect(readLocalTable("logistica_items")).toHaveLength(1));
    expect(readLocalTable<Row>("logistica_items")[0].quantity).toBe(0);
  });
});
