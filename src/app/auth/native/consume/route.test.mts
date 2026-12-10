import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, test } from "node:test";

/**
 * `POST /auth/native/consume`（issue #1950）。コードの消費（`consumeHandoff`）と
 * `signOutThisApp` は本物を通し、DB・復号・Supabase・許可判定・Cookieを差し替える。
 */
const STUBS: Record<string, string> = {
  "next/headers": "export const cookies = async () => globalThis.__consume.cookies;",
  "@/lib/access/client": "export const isUserAllowed = async () => globalThis.__consume.allowed;",
  "@/lib/calendar-view-memory": "export const CALENDAR_VIEW_COOKIE = 'dayspan_calendar_view';",
  "@/lib/crypto/secret-cipher": "export const decryptSecret = (value) => value;",
  "@/lib/native-auth/stores": "export const handoffStore = globalThis.__consume.store;",
  "@/lib/supabase/server": "export const createClient = async () => globalThis.__consume.supabase;",
};
register(
  `data:text/javascript,${encodeURIComponent(`
    const STUBS = ${JSON.stringify(STUBS)};
    export function resolve(specifier, context, nextResolve) {
      if (specifier in STUBS) {
        return { url: "data:text/javascript," + encodeURIComponent(STUBS[specifier]), format: "module", shortCircuit: true };
      }
      if (specifier === "next/server") return nextResolve("next/server.js", context);
      return nextResolve(specifier, context);
    }
  `)}`,
);

const consume = {
  allowed: true,
  row: null as { challengeHash: string; sessionCipher: string; next: string | null } | null,
  claims: 0,
  sessions: [] as unknown[],
  signOuts: [] as unknown[],
  deleted: [] as string[],
  store: {
    claim: async () => {
      consume.claims += 1;
      return consume.row;
    },
  },
  cookies: {
    get: (): { value: string } | undefined => undefined,
    delete: (name: string) => consume.deleted.push(name),
  },
  supabase: {
    auth: {
      setSession: async (session: unknown) => {
        consume.sessions.push(session);
        return { data: { user: { id: "sub-1", email: "a@example.com" } }, error: null };
      },
      signOut: async (options: unknown) => {
        consume.signOuts.push(options);
        return { error: null };
      },
    },
  },
};
(globalThis as unknown as { __consume: typeof consume }).__consume = consume;

const { POST } = await import("@/app/auth/native/consume/route");
const { NextRequest } = await import("next/server");
const { hashToken, s256Challenge } = await import("@/lib/native-auth/tokens");

const VERIFIER = "v".repeat(43);

beforeEach(() => {
  Object.assign(consume, {
    allowed: true,
    row: {
      challengeHash: hashToken(s256Challenge(VERIFIER)),
      sessionCipher: JSON.stringify({ accessToken: "at", refreshToken: "rt" }),
      next: "/tasks",
    },
    claims: 0,
    sessions: [],
    signOuts: [],
    deleted: [],
  });
});

const call = (body: unknown) =>
  POST(
    new NextRequest("http://localhost:3000/auth/native/consume", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

test("許可外のユーザーは、このアプリのセッションだけを破棄して403", async () => {
  consume.allowed = false;
  const response = await call({ code: "code", verifier: VERIFIER });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "not_allowed" });
  assert.deepEqual(consume.signOuts, [{ scope: "local" }]);
  assert.deepEqual(consume.deleted, []);
});

test("許可されたユーザーはセッションを張り、戻り先を返してカレンダーの記憶を捨てる", async () => {
  const response = await call({ code: "code", verifier: VERIFIER });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { next: "/tasks" });
  assert.deepEqual(consume.sessions, [{ access_token: "at", refresh_token: "rt" }]);
  assert.deepEqual(consume.signOuts, []);
  assert.deepEqual(consume.deleted, ["dayspan_calendar_view"]);
});

test("verifierが一致しない・コードが無効なら、セッションを張らずに400", async () => {
  const wrong = await call({ code: "code", verifier: "w".repeat(43) });
  assert.equal(wrong.status, 400);
  consume.row = null;
  const used = await call({ code: "code", verifier: VERIFIER });
  assert.equal(used.status, 400);
  assert.deepEqual(consume.sessions, []);
});

test("本文の形が不正なら、コードを消費せずに400", async () => {
  for (const body of [null, {}, { code: "code" }, { code: "code", verifier: "short" }]) {
    assert.equal((await call(body)).status, 400);
  }
  assert.equal(consume.claims, 0);
});
