import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/paintpro-ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/paintpro-ai")>();
  return { ...actual, compressImageForAi: vi.fn(), sendPaintProChat: vi.fn(actual.sendPaintProChat) };
});

import Scanner from "@/pages/Scanner";
import { compressImageForAi, sendPaintProChat } from "@/lib/paintpro-ai";
import { ensureLocalUser, readLocalTable, saveLocalRow } from "@/lib/local-db";
import { iconButtons, renderPage } from "../helpers/render-page";

const SESSION = "paintpro.scanner-session.v1";
const chatInput = () => screen.getByPlaceholderText(/es\./);

class LoadingImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) { setTimeout(() => this.onload?.(), 0); }
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("rete disattivata nei test")));
});

afterEach(() => vi.unstubAllGlobals());

describe("Scanner & AI (modalita' locale)", () => {
  it("mostra messaggio iniziale, stato della configurazione e pulsanti foto", async () => {
    renderPage(<Scanner />);
    expect(await screen.findByText(/assistente decoratore/)).toBeInTheDocument();
    expect(screen.getByText(/dati local • AI local • backend mancante/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Scegli dalla galleria" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Scatta foto" })).toBeEnabled();
    expect(document.querySelector('input[type=file][capture="environment"]')).not.toBeNull();
  });

  it("i suggerimenti precompilano la richiesta", async () => {
    renderPage(<Scanner />);
    fireEvent.click(screen.getByRole("button", { name: /Consiglio/ }));
    expect((chatInput() as HTMLInputElement).value).toContain("consiglio tecnico da decoratore");
    fireEvent.click(screen.getByRole("button", { name: /Genera immagine/ }));
    expect((chatInput() as HTMLInputElement).value).toContain("generare un'immagine");
  });

  it("invia una domanda con Invio e mostra la risposta locale; la chat resta nella sessione", async () => {
    renderPage(<Scanner />);
    fireEvent.change(chatInput(), { target: { value: "quanta pittura per 30 mq?" } });
    fireEvent.keyDown(chatInput(), { key: "Enter" });
    expect(await screen.findByText("quanta pittura per 30 mq?")).toBeInTheDocument();
    expect(await screen.findByText(/6 litri/)).toBeInTheDocument();
    const session = JSON.parse(window.sessionStorage.getItem(SESSION)!);
    expect(session.messages).toHaveLength(3);
  });

  it("non invia messaggi vuoti", async () => {
    renderPage(<Scanner />);
    fireEvent.keyDown(chatInput(), { key: "Enter" });
    expect(sendPaintProChat).not.toHaveBeenCalled();
  });

  it("ripristina la conversazione salvata nella sessione, togliendo le immagini", async () => {
    window.sessionStorage.setItem(SESSION, JSON.stringify({
      photoName: "parete.jpg",
      photoUrl: null,
      messages: [{ role: "user", content: "domanda precedente", image: { url: "data:image/png;base64,AA" } }],
    }));
    renderPage(<Scanner />);
    expect(await screen.findByText("domanda precedente")).toBeInTheDocument();
    expect(screen.getByText("File locale: parete.jpg")).toBeInTheDocument();
    expect(JSON.parse(window.sessionStorage.getItem(SESSION)!).messages[0].image).toBeNull();
  });

  it("carica una foto, la mostra pronta per l'AI e la rimuove", async () => {
    vi.stubGlobal("Image", LoadingImage);
    vi.mocked(compressImageForAi).mockResolvedValueOnce("data:image/jpeg;base64,/9j/AA");
    renderPage(<Scanner />);
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "facciata.jpg", { type: "image/jpeg" })] } });
    expect(await screen.findByText("File locale: facciata.jpg")).toBeInTheDocument();
    expect(screen.getByText("Pronta per AI")).toBeInTheDocument();
    expect(screen.getByAltText("Foto")).toHaveAttribute("src", "data:image/jpeg;base64,/9j/AA");
    fireEvent.click(screen.getByRole("button", { name: /Rimuovi/ }));
    expect(screen.queryByText("File locale: facciata.jpg")).not.toBeInTheDocument();
  });

  it("se la foto non si puo' preparare non la tiene", async () => {
    vi.mocked(compressImageForAi).mockRejectedValueOnce(new Error("Formato foto non supportato"));
    renderPage(<Scanner />);
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "foto.heic")] } });
    await waitFor(() => expect(compressImageForAi).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Scegli dalla galleria" })).toBeEnabled());
    expect(screen.queryByText(/File locale/)).not.toBeInTheDocument();
  });

  it("salva l'immagine generata nella cronologia, la apre e la elimina", async () => {
    vi.mocked(sendPaintProChat).mockResolvedValueOnce({
      content: "Ecco l'anteprima.",
      image: { url: "https://img.test/anteprima.png", prompt: "simula RAL 7016", colore: "RAL 7016", zona: "facciata" },
      savedToHistory: false,
      source: "cloud-api",
    });
    renderPage(<Scanner />);
    fireEvent.change(chatInput(), { target: { value: "simula RAL 7016" } });
    fireEvent.click(iconButtons("send")[0]);
    expect(await screen.findByText("Anteprime generate (1)")).toBeInTheDocument();
    expect(screen.getByText("facciata • RAL 7016")).toBeInTheDocument();
    expect(readLocalTable("generated_images")).toHaveLength(1);

    fireEvent.click(screen.getByText("Anteprime generate (1)"));
    expect(screen.getAllByAltText("simula RAL 7016")).toHaveLength(2);
    fireEvent.click(iconButtons("trash2")[0] ?? iconButtons("trash-2")[0]);
    await waitFor(() => expect(screen.queryByText(/Anteprime generate/)).not.toBeInTheDocument());
    expect(readLocalTable("generated_images")).toEqual([]);
  });

  it("mostra la cronologia gia' salvata all'apertura", async () => {
    saveLocalRow<{ id: string; [key: string]: unknown }>("generated_images", { user_id: ensureLocalUser().id, result_url: "https://img.test/a.png", prompt: "vecchia", color_code: null, zone: "parete", source_url: null });
    renderPage(<Scanner />);
    expect(await screen.findByText("Anteprime generate (1)")).toBeInTheDocument();
  });

  it("un errore dell'assistente non blocca la chat", async () => {
    vi.mocked(sendPaintProChat).mockRejectedValueOnce(new Error("errore finto"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderPage(<Scanner />);
    fireEvent.change(chatInput(), { target: { value: "ciao" } });
    fireEvent.keyDown(chatInput(), { key: "Enter" });
    await waitFor(() => expect(chatInput()).toBeEnabled());
    expect(screen.getByText("ciao")).toBeInTheDocument();
  });
});
