import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.hoisted(() => {
  vi.stubEnv("VITE_APP_MODE", "cloud");
});
vi.mock("@/integrations/supabase/client", async () => (await import("../helpers/supabase-mock")).supabaseClientModule);

import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import ProtectedRoute from "@/components/ProtectedRoute";
import Auth from "@/pages/Auth";
import ResetPassword from "@/pages/ResetPassword";
import { resetSupabaseMock, supabaseMock, testSupabaseConnection, unsubscribe } from "../helpers/supabase-mock";

const session = { access_token: "token-finto", user: { id: "u1", email: "titolare@example.test", user_metadata: { display_name: "Titolare Fittizio" } } };
let fetchMock: ReturnType<typeof vi.fn>;

function Who() {
  const { user, loading, sessionToken, authIssue } = useAuth();
  if (loading) return <p>carico</p>;
  return <p>{`${user?.displayName ?? "nessuno"}|${sessionToken}|${authIssue}`}</p>;
}

function App({ path = "/" }: { path?: string }) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <Routes>
          <Route path="/auth" element={<Auth />} />
          <Route path="/" element={<ProtectedRoute><p>area protetta</p></ProtectedRoute>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  resetSupabaseMock();
  fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, userId: "u1" }) });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe("AuthContext in modalita' cloud (Supabase simulato)", () => {
  it("senza sessione: nessun utente e ProtectedRoute porta al login", async () => {
    render(<App />);
    expect(await screen.findByRole("button", { name: "Accedi" })).toBeInTheDocument();
    expect(screen.queryByText("area protetta")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("con sessione verifica l'accesso sul server e fornisce utente e token", async () => {
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session }, error: null });
    render(<AuthProvider><Who /></AuthProvider>);
    expect(await screen.findByText("Titolare Fittizio|token-finto|null")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/paintpro-ai", expect.objectContaining({ headers: { Authorization: "Bearer token-finto" } }));
  });

  it("account non autorizzato: mostra l'errore e permette di uscire", async () => {
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session }, error: null });
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "Questo account non e' autorizzato a usare PaintPro AI." }) });
    render(<App />);
    expect(await screen.findByText("Errore avvio autenticazione")).toBeInTheDocument();
    expect(screen.getByText("Questo account non e' autorizzato a usare PaintPro AI.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Esci e torna al login" }));
    await waitFor(() => expect(supabaseMock.auth.signOut).toHaveBeenCalled());
  });

  it("risposta del server non leggibile: messaggio generico", async () => {
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session }, error: null });
    fetchMock.mockResolvedValue({ ok: false, json: async () => { throw new Error("html"); } });
    render(<AuthProvider><Who /></AuthProvider>);
    expect(await screen.findByText(/nessuno\|null\|Accesso a PaintPro non disponibile/)).toBeInTheDocument();
  });

  it("errore nel recupero della sessione: lo mostra invece di restare in caricamento", async () => {
    supabaseMock.auth.getSession.mockRejectedValue(new Error("storage rotto"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<AuthProvider><Who /></AuthProvider>);
    expect(await screen.findByText("nessuno|null|storage rotto")).toBeInTheDocument();
  });

  it("reagisce ai cambi di sessione e si disiscrive allo smontaggio", async () => {
    let listener: (event: string, s: unknown) => void = () => {};
    supabaseMock.auth.onAuthStateChange.mockImplementation((cb) => {
      listener = cb;
      return { data: { subscription: { unsubscribe } } };
    });
    const view = render(<AuthProvider><Who /></AuthProvider>);
    expect(await screen.findByText("nessuno|null|null")).toBeInTheDocument();
    await act(async () => listener("SIGNED_IN", session));
    expect(await screen.findByText("Titolare Fittizio|token-finto|null")).toBeInTheDocument();
    await act(async () => listener("SIGNED_OUT", null));
    expect(await screen.findByText("nessuno|null|null")).toBeInTheDocument();
    view.unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("usa l'email se manca il nome visualizzato", async () => {
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session: { ...session, user: { id: "u2", email: "x@example.test" } } }, error: null });
    render(<AuthProvider><Who /></AuthProvider>);
    expect(await screen.findByText("x@example.test|token-finto|null")).toBeInTheDocument();
  });

  it("signOut chiama Supabase", async () => {
    let signOut: () => Promise<void> = async () => {};
    function Grab() { signOut = useAuth().signOut; return null; }
    render(<AuthProvider><Grab /></AuthProvider>);
    await act(() => signOut());
    expect(supabaseMock.auth.signOut).toHaveBeenCalled();
  });

  it("mostra il caricamento finche' la sessione non e' nota", async () => {
    supabaseMock.auth.getSession.mockReturnValue(new Promise(() => {}));
    render(<App />);
    expect(document.querySelector(".animate-spin")).not.toBeNull();
    expect(screen.queryByText("area protetta")).not.toBeInTheDocument();
  });

  it("Supabase non pronto: errore di configurazione esplicito", async () => {
    vi.resetModules();
    vi.doMock("@/integrations/supabase/client", () => ({ supabase: supabaseMock, isSupabaseReady: false, supabaseInitError: "Chiave service_role nel frontend" }));
    const fresh = await import("@/contexts/AuthContext");
    function FreshWho() {
      const { authIssue, loading } = fresh.useAuth();
      return <p>{loading ? "carico" : authIssue}</p>;
    }
    render(<fresh.AuthProvider><FreshWho /></fresh.AuthProvider>);
    expect(await screen.findByText("Chiave service_role nel frontend")).toBeInTheDocument();
    vi.doUnmock("@/integrations/supabase/client");
  });
});

describe("Pagina di accesso (cloud)", () => {
  async function openLogin() {
    render(<App path="/auth" />);
    return screen.findByRole("button", { name: "Accedi" });
  }

  it("invia email e password a Supabase", async () => {
    supabaseMock.auth.signInWithPassword.mockResolvedValue({ error: null });
    const button = await openLogin();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "titolare@example.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password-finta" } });
    fireEvent.click(button);
    await waitFor(() => expect(supabaseMock.auth.signInWithPassword).toHaveBeenCalledWith({ email: "titolare@example.test", password: "password-finta" }));
  });

  it("credenziali errate: mostra il messaggio", async () => {
    supabaseMock.auth.signInWithPassword.mockResolvedValue({ error: new Error("Invalid login credentials") });
    const button = await openLogin();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@example.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "sbagliata" } });
    fireEvent.click(button);
    expect(await screen.findByText("Invalid login credentials")).toBeInTheDocument();
  });

  it("recupero password: chiede l'email, poi invia il link di ritorno ?reset=1", async () => {
    supabaseMock.auth.resetPasswordForEmail.mockResolvedValue({ error: null });
    await openLogin();
    fireEvent.click(screen.getByRole("button", { name: "Password dimenticata?" }));
    expect(screen.getByText("Inserisci prima l'email del tuo account.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: " titolare@example.test " } });
    fireEvent.click(screen.getByRole("button", { name: "Password dimenticata?" }));
    expect(await screen.findByText(/riceverai un'email/)).toBeInTheDocument();
    expect(supabaseMock.auth.resetPasswordForEmail).toHaveBeenCalledWith("titolare@example.test", { redirectTo: `${window.location.origin}/?reset=1` });
  });

  it("recupero password con errore del servizio", async () => {
    supabaseMock.auth.resetPasswordForEmail.mockResolvedValue({ error: new Error("rate limit") });
    await openLogin();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "titolare@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Password dimenticata?" }));
    expect(await screen.findByText("rate limit")).toBeInTheDocument();
  });

  it("diagnostica della connessione mostra host ed endpoint", async () => {
    testSupabaseConnection.mockResolvedValue({ ok: false, message: "Supabase risponde con stato 401", endpoint: "https://progetto-finto.supabase.co/auth/v1/health" });
    await openLogin();
    fireEvent.click(screen.getByRole("button", { name: "Verifica connessione Supabase" }));
    expect(await screen.findByText(/Host configurato: progetto-finto.supabase.co/)).toBeInTheDocument();
    expect(screen.getByText(/Endpoint testato: https:\/\/progetto-finto/)).toBeInTheDocument();
  });

  it("utente gia' autenticato viene portato alla home", async () => {
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session }, error: null });
    render(<App path="/auth" />);
    expect(await screen.findByText("area protetta")).toBeInTheDocument();
  });
});

describe("Pagina nuova password", () => {
  it("senza link di recupero mostra le istruzioni", async () => {
    render(<ResetPassword />);
    expect(await screen.findByText(/Apri il link di recupero/)).toBeInTheDocument();
  });

  it("con l'evento PASSWORD_RECOVERY mostra il modulo", async () => {
    let listener: (event: string, s: unknown) => void = () => {};
    supabaseMock.auth.onAuthStateChange.mockImplementation((cb) => {
      listener = cb;
      return { data: { subscription: { unsubscribe } } };
    });
    render(<ResetPassword />);
    await act(async () => listener("SIGNED_IN", session));
    expect(screen.queryByLabelText("Nuova password")).not.toBeInTheDocument();
    await act(async () => listener("PASSWORD_RECOVERY", session));
    expect(screen.getByLabelText("Nuova password")).toBeInTheDocument();
  });

  async function openForm() {
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session }, error: null });
    render(<ResetPassword />);
    const field = await screen.findByLabelText("Nuova password");
    return (password: string, confirm: string) => {
      fireEvent.change(field, { target: { value: password } });
      fireEvent.change(screen.getByLabelText("Ripeti la nuova password"), { target: { value: confirm } });
      fireEvent.click(screen.getByRole("button", { name: "Salva password" }));
    };
  }

  it("password diverse: non chiama Supabase", async () => {
    const submit = await openForm();
    submit("Password-Uno-1", "Password-Due-2");
    expect(await screen.findByRole("status")).toHaveTextContent("Le password non coincidono.");
    expect(supabaseMock.auth.updateUser).not.toHaveBeenCalled();
  });

  it("errore di Supabase viene mostrato", async () => {
    supabaseMock.auth.updateUser.mockResolvedValue({ error: new Error("Password troppo debole") });
    const submit = await openForm();
    submit("Password-Uno-1", "Password-Uno-1");
    expect(await screen.findByRole("status")).toHaveTextContent("Password troppo debole");
    expect(supabaseMock.auth.signOut).not.toHaveBeenCalled();
  });

  it("salva, chiude la sessione e conferma", async () => {
    supabaseMock.auth.updateUser.mockResolvedValue({ error: null });
    const submit = await openForm();
    submit("Password-Uno-1", "Password-Uno-1");
    expect(await screen.findByRole("status")).toHaveTextContent("Password aggiornata");
    expect(supabaseMock.auth.updateUser).toHaveBeenCalledWith({ password: "Password-Uno-1" });
    expect(supabaseMock.auth.signOut).toHaveBeenCalled();
    expect(screen.queryByLabelText("Nuova password")).not.toBeInTheDocument();
  });
});
