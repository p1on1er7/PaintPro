// Finto client Supabase per i test: nessuna chiamata di rete reale.
import { vi } from "vitest";

type QueryResult = { data?: unknown; error?: unknown };
type Call = { table: string; ops: Array<[string, unknown[]]> };

const results: Record<string, QueryResult[]> = {};
export const queryCalls: Call[] = [];

export function queueResult(table: string, result: QueryResult) {
  (results[table] ??= []).push(result);
}

function builder(table: string) {
  const entry: Call = { table, ops: [] };
  queryCalls.push(entry);
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "order", "limit", "eq", "insert", "update", "delete", "single"]) {
    chain[method] = (...args: unknown[]) => {
      entry.ops.push([method, args]);
      return chain;
    };
  }
  chain.then = (resolve: (value: QueryResult) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(results[table]?.shift() ?? { data: null, error: null }).then(resolve, reject);
  return chain;
}

export const createSignedUrl = vi.fn();

export const supabaseMock = {
  from: vi.fn(builder),
  auth: {
    getUser: vi.fn(),
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(),
    signInWithPassword: vi.fn(),
    signOut: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
  },
  storage: { from: vi.fn(() => ({ createSignedUrl })) },
};

export const unsubscribe = vi.fn();

export function resetSupabaseMock() {
  for (const key of Object.keys(results)) delete results[key];
  queryCalls.length = 0;
  vi.clearAllMocks();
  supabaseMock.auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe } } });
  supabaseMock.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
  supabaseMock.auth.getUser.mockResolvedValue({ data: { user: null } });
  supabaseMock.auth.signOut.mockResolvedValue({ error: null });
}

export const testSupabaseConnection = vi.fn();

export const supabaseClientModule = {
  supabase: supabaseMock,
  isSupabaseAvailable: true,
  isSupabaseReady: true,
  supabaseInitError: null,
  supabaseProjectHost: "progetto-finto.supabase.co",
  testSupabaseConnection,
};
