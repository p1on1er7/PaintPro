import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("@/integrations/supabase/client", async () => (await import("../helpers/supabase-mock")).supabaseClientModule);

import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import ProtectedRoute from "@/components/ProtectedRoute";
import Auth from "@/pages/Auth";
import { supabaseMock } from "../helpers/supabase-mock";

function Who() {
  const { user, loading, sessionToken } = useAuth();
  return <p>{loading ? "carico" : `${user?.displayName}|${user?.mode}|${sessionToken}`}</p>;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("AuthContext e accesso in modalita' locale", () => {
  it("fornisce subito l'utente locale senza sessione cloud", async () => {
    render(<AuthProvider><Who /></AuthProvider>);
    expect(await screen.findByText("Titolare PaintPro|local|null")).toBeInTheDocument();
    expect(supabaseMock.auth.getSession).not.toHaveBeenCalled();
  });

  it("signOut in locale non chiama Supabase", async () => {
    let signOut: () => Promise<void> = async () => {};
    function Grab() { signOut = useAuth().signOut; return null; }
    render(<AuthProvider><Grab /></AuthProvider>);
    await signOut();
    expect(supabaseMock.auth.signOut).not.toHaveBeenCalled();
  });

  it("ProtectedRoute lascia entrare e /auth rimanda alla home", async () => {
    render(
      <MemoryRouter initialEntries={["/auth"]}>
        <AuthProvider>
          <Routes>
            <Route path="/auth" element={<Auth />} />
            <Route path="/" element={<ProtectedRoute><p>area protetta</p></ProtectedRoute>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("area protetta")).toBeInTheDocument();
  });
});
