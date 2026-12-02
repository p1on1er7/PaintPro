import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { format } from "date-fns";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Calendario from "@/pages/Calendario";
import { readLocalTable } from "@/lib/local-db";
import { iconButtons, renderPage } from "../helpers/render-page";

type Row = { id: string; titolo: string; data_inizio: string; data_fine: string | null; cliente: string | null; luogo: string | null };
const today = format(new Date(), "yyyy-MM-dd");

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

async function openPage() {
  renderPage(<Calendario />);
  expect(await screen.findByText("Nessuna attività in questa data")).toBeInTheDocument();
}

async function createEvent(titolo: string, fields: { start?: string; end?: string; cliente?: string } = {}) {
  fireEvent.click(screen.getByRole("button", { name: /Nuovo/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByPlaceholderText("es. Tinteggiatura facciata via Roma"), { target: { value: titolo } });
  const [start, end] = dialog.querySelectorAll("input[type=time]");
  if (fields.start) fireEvent.change(start, { target: { value: fields.start } });
  if (fields.end) fireEvent.change(end, { target: { value: fields.end } });
  if (fields.cliente) fireEvent.change(dialog.querySelectorAll("input:not([type])")[1] ?? dialog.querySelectorAll("input")[3], { target: { value: fields.cliente } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Aggiungi" }));
  return dialog;
}

describe("Calendario (modalita' locale)", () => {
  it("mostra il mese corrente, la griglia e il giorno selezionato", async () => {
    await openPage();
    expect(screen.getAllByRole("button", { name: String(new Date().getDate()) }).length).toBeGreaterThan(0);
  });

  it("naviga tra i mesi", async () => {
    await openPage();
    const heading = screen.getByRole("heading", { level: 2 });
    const current = heading.textContent;
    fireEvent.click(iconButtons("chevron-right")[0]);
    expect(heading.textContent).not.toBe(current);
    fireEvent.click(iconButtons("chevron-left")[0]);
    expect(heading.textContent).toBe(current);
  });

  it("non salva un'attivita' senza titolo", async () => {
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: /Nuovo/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Aggiungi" }));
    expect(readLocalTable("eventi")).toEqual([]);
  });

  it("crea un'attivita' nel giorno selezionato con orario di inizio e fine", async () => {
    await openPage();
    await createEvent("Tinteggiatura soggiorno", { start: "08:30", end: "12:00" });
    expect(await screen.findByText("Tinteggiatura soggiorno")).toBeInTheDocument();
    expect(screen.getByText(/08:30–12:00/)).toBeInTheDocument();
    const [row] = readLocalTable<Row>("eventi");
    expect(format(new Date(row.data_inizio), "yyyy-MM-dd HH:mm")).toBe(`${today} 08:30`);
    expect(format(new Date(row.data_fine!), "HH:mm")).toBe("12:00");
  });

  it("modifica ed elimina un'attivita'", async () => {
    await openPage();
    await createEvent("Sopralluogo");
    await screen.findByText("Sopralluogo");
    fireEvent.click(iconButtons("pencil")[0]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Modifica attività")).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue("09:00")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByDisplayValue("Sopralluogo"), { target: { value: "Sopralluogo cliente" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva modifiche" }));
    expect(await screen.findByText("Sopralluogo cliente")).toBeInTheDocument();
    expect(readLocalTable("eventi")).toHaveLength(1);

    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(iconButtons("trash2")[0] ?? iconButtons("trash-2")[0]);
    expect(readLocalTable("eventi")).toHaveLength(1);
    fireEvent.click(iconButtons("trash2")[0] ?? iconButtons("trash-2")[0]);
    expect(await screen.findByText("Nessuna attività in questa data")).toBeInTheDocument();
    expect(readLocalTable("eventi")).toEqual([]);
  });

  // BUG: src/pages/Calendario.tsx:111-112 non controlla che la fine sia dopo l'inizio:
  // un'attivita' 14:00-10:00 viene salvata con durata negativa.
  it.fails("BUG: rifiuta un'attivita' che finisce prima di iniziare", async () => {
    await openPage();
    await createEvent("Orario invertito", { start: "14:00", end: "10:00" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument(), { timeout: 300 }).catch(() => {});
    expect(readLocalTable("eventi")).toEqual([]);
  });
});
