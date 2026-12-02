import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { AuthProvider } from "@/contexts/AuthContext";

export function renderPage(page: ReactElement, path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>{page}</AuthProvider>
    </MemoryRouter>,
  );
}

/** Pulsante a sola icona (lucide) senza nome accessibile: lo cerchiamo dalla classe dell'icona. */
export function iconButtons(icon: string, root: ParentNode = document) {
  return Array.from(root.querySelectorAll(`svg.lucide-${icon}`)).map((svg) => svg.closest("button") as HTMLButtonElement);
}
