import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, test } from "node:test";

/** `getCurrentUser()` の分岐（issue #1950）。リクエストヘッダー・DB・許可判定だけを差し替える。 */
const STUBS: Record<string, string> = {
  "next/headers": "export const headers = async () => globalThis.__current.headers;",
  "@/lib/db": "export const db = globalThis.__current.db;",
  "@/lib/access/client": "export const decideAccess = (subject) => globalThis.__current.decideAccess(subject);",
};
register(
  `data:text/javascript,${encodeURIComponent(`
    const STUBS = ${JSON.stringify(STUBS)};
    export function resolve(specifier, context, nextResolve) {
      if (specifier in STUBS) {
        return { url: "data:text/javascript," + encodeURIComponent(STUBS[specifier]), format: "module", shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }
  `)}`,
);

type Row = { id: string; email: string | null; supabaseUserId: string };

const current = {
  headers: new Headers(),
  row: null as Row | null,
  allowed: true,
  lookups: [] as unknown[],
  subjects: [] as unknown[],
  db: {
    user: {
      findUnique: async ({ where }: { where: unknown }) => {
        current.lookups.push(where);
        return current.row;
      },
    },
  },
  decideAccess: async (subject: unknown) => {
    current.subjects.push(subject);
    return { allowed: current.allowed };
  },
};
(globalThis as unknown as { __current: typeof current }).__current = current;

const { getCurrentUser, requireUserId } = await import("@/lib/auth-user");

const ROW: Row = { id: "user-1", email: "a@example.com", supabaseUserId: "sub-1" };

beforeEach(() => {
  Object.assign(current, {
    headers: new Headers({ "x-dayspan-supabase-user-id": "sub-1" }),
    row: ROW,
    allowed: true,
    lookups: [],
    subjects: [],
  });
});

test("proxyがユーザーIDヘッダーを渡さなければ、DBを引かずにnull", async () => {
  current.headers = new Headers();
  assert.equal(await getCurrentUser(), null);
  assert.equal(current.lookups.length, 0);
});

test("Userの行が無い・メールが無いときはnull", async () => {
  current.row = null;
  assert.equal(await getCurrentUser(), null);
  current.row = { ...ROW, email: null };
  assert.equal(await getCurrentUser(), null);
  assert.equal(current.subjects.length, 0);
});

test("許可を外されたユーザーは、行とヘッダーがあってもnull（#842）", async () => {
  current.allowed = false;
  assert.equal(await getCurrentUser(), null);
  assert.equal(await requireUserId(), null);
});

test("許可されたユーザーは行を返し、確認済みメールとして判定する", async () => {
  assert.deepEqual(await getCurrentUser(), ROW);
  assert.equal(await requireUserId(), "user-1");
  assert.deepEqual(current.lookups[0], { supabaseUserId: "sub-1" });
  assert.deepEqual(current.subjects[0], { sub: "sub-1", email: "a@example.com", emailVerified: true });
});
