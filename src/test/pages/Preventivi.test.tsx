import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Preventivi from "@/pages/Preventivi";
import { readLocalTable } from "@/lib/local-db";
import type { PreventivoRecord } from "@/lib/app-data";
import { iconButtons, renderPage } from "../helpers/render-page";

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

async function openPage() {
  renderPage(<Preventivi />);
  expect(await screen.findByText("Nessun preventivo ancora")).toBeInTheDocument();
}

async function openNew() {
  fireEvent.click(screen.getByRole("button", { name: /Nuovo preventivo/ }));
  return screen.findByRole("dialog");
}

function fill(dialog: HTMLElement, cliente: string, opts: { bianco?: string; quarzo?: string; bordi?: string } = {}) {
  fireEvent.change(within(dialog).getAllByRole("textbox")[0], { target: { value: cliente } });
  const mq = within(dialog).getAllByPlaceholderText("m²");
  if (opts.bianco) fireEvent.change(mq[0], { target: { value: opts.bianco } });
  if (opts.quarzo) fireEvent.change(mq[5], { target: { value: opts.quarzo } });
  if (opts.bordi) fireEvent.change(within(dialog).getByPlaceholderText("pz"), { target: { value: opts.bordi } });
}

describe("Preventivi (modalita' locale)", () => {
  it("calcola il totale dal listino: interna, esterna, bordi ed extra", async () => {
    await openPage();
    const dialog = await openNew();
    fill(dialog, "Cliente Fittizio", { bianco: "10", quarzo: "20", bordi: "2" });
    // 10*7 + 20*15 + 2*35 = 440
    expect(within(dialog).getByText("€440.00")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: /Aggiungi/ }));
    fireEvent.change(within(dialog).getByPlaceholderText("Descrizione"), { target: { value: "Ponteggio" } });
    fireEvent.change(within(dialog).getByPlaceholderText("Qtà"), { target: { value: "2" } });
    fireEvent.change(within(dialog).getByPlaceholderText("€"), { target: { value: "50.5" } });
    expect(within(dialog).getByText("€541.00")).toBeInTheDocument();
    fireEvent.click(iconButtons("trash2", dialog)[0] ?? iconButtons("trash-2", dialog)[0]);
    expect(within(dialog).getByText("€440.00")).toBeInTheDocument();
  });

  it("richiede cliente e almeno una voce", async () => {
    await openPage();
    const dialog = await openNew();
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva preventivo" }));
    fill(dialog, "Solo cliente");
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva preventivo" }));
    expect(readLocalTable("preventivi")).toEqual([]);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("salva, mostra in elenco con riepilogo e apre il dettaglio", async () => {
    await openPage();
    const dialog = await openNew();
    fill(dialog, "Cliente Fittizio", { bianco: "10", bordi: "1" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva preventivo" }));
    expect(await screen.findByText("Cliente Fittizio")).toBeInTheDocument();
    expect(screen.getByText("€105.00")).toBeInTheDocument();
    expect(screen.getByText("€105")).toBeInTheDocument();
    const [row] = readLocalTable<PreventivoRecord & { id: string }>("preventivi");
    expect(row.totale).toBe(105);
    expect(row.voci).toEqual([
      { tipo: "interna", key: "bianco", label: "Interna · Bianco", unita: "m2", quantita: 10, prezzo: 7, totale: 70 },
      { tipo: "bordi", label: "Bordi porte/finestre", unita: "pezzo", quantita: 1, prezzo: 35, totale: 35 },
    ]);

    fireEvent.click(screen.getByText("Cliente Fittizio"));
    const view = await screen.findByRole("dialog");
    expect(within(view).getByText("Interna · Bianco")).toBeInTheDocument();
    expect(within(view).getByText("10 m² × €7")).toBeInTheDocument();
    expect(within(view).getByRole("button", { name: "Stampa" })).toBeInTheDocument();
  });

  it("modifica un preventivo ricaricando le quantita' e lo elimina dopo conferma", async () => {
    await openPage();
    const dialog = await openNew();
    fill(dialog, "Cliente Modifica", { bianco: "10" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva preventivo" }));
    await screen.findByText("Cliente Modifica");

    fireEvent.click(iconButtons("pencil")[0]);
    const edit = await screen.findByRole("dialog");
    expect(within(edit).getByText("Modifica preventivo")).toBeInTheDocument();
    expect(within(edit).getAllByPlaceholderText("m²")[0]).toHaveValue(10);
    fireEvent.change(within(edit).getAllByPlaceholderText("m²")[0], { target: { value: "20" } });
    fireEvent.click(within(edit).getByRole("button", { name: "Salva modifiche" }));
    await waitFor(() => expect(readLocalTable<PreventivoRecord>("preventivi")[0].totale).toBe(140));
    expect(readLocalTable("preventivi")).toHaveLength(1);

    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(iconButtons("trash2")[0] ?? iconButtons("trash-2")[0]);
    expect(readLocalTable("preventivi")).toHaveLength(1);
    fireEvent.click(iconButtons("trash2")[0] ?? iconButtons("trash-2")[0]);
    expect(await screen.findByText("Nessun preventivo ancora")).toBeInTheDocument();
  });

  // BUG: src/pages/Preventivi.tsx:100 accetta prezzi negativi nelle voci extra (min="0" e' solo un suggerimento del browser):
  // il totale del preventivo puo' diventare negativo.
  it.fails("BUG: una voce extra con prezzo negativo non riduce il totale sotto zero", async () => {
    await openPage();
    const dialog = await openNew();
    fill(dialog, "Cliente Negativo");
    fireEvent.click(within(dialog).getByRole("button", { name: /Aggiungi/ }));
    fireEvent.change(within(dialog).getByPlaceholderText("Descrizione"), { target: { value: "Sconto" } });
    fireEvent.change(within(dialog).getByPlaceholderText("€"), { target: { value: "-100" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva preventivo" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const saved = readLocalTable<PreventivoRecord>("preventivi");
    expect(saved.every((p) => p.totale >= 0)).toBe(true);
    expect(saved).toHaveLength(0);
  });
});
