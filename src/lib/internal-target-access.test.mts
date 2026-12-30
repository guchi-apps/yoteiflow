import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, test } from "node:test";

/** 内部APIの対象ユーザーと端末用の鍵を、DBと利用許可の判定だけ差し替えて確かめる（issue #2083）。 */
const STUBS: Record<string, string> = {
  "@/lib/db": "export const db = globalThis.__stub.db;",
  "@/lib/access/client": "export const decideAccess = (s) => globalThis.__stub.decideAccess(s);",
  "@/lib/crypto/secret-cipher": "export const encryptSecret = (v) => v; export const decryptSecret = (v) => v;",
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

type Row = { id: string; userId: string; tokenHash: string; token: string; createdAt: Date; lastUsedAt: Date | null };

const users = [
  { id: "u-allowed", email: "allowed@example.test", supabaseUserId: "s1" },
  { id: "u-revoked", email: "revoked@example.test", supabaseUserId: "s2" },
];
const widgetRows = new Map<string, Row>();

const stub = {
  decideAccess: async ({ email }: { email: string }) => ({ allowed: email === "allowed@example.test", permissions: [] }),
  db: {
    user: {
      findUnique: async ({ where }: { where: { id?: string; email?: string } }) =>
        users.find((u) => u.id === where.id || u.email === where.email) ?? null,
    },
    widgetToken: {
      findUnique: async ({ where }: { where: { userId?: string; tokenHash?: string } }) =>
        [...widgetRows.values()].find((r) => r.userId === where.userId || r.tokenHash === where.tokenHash) ?? null,
      create: async ({ data }: { data: { userId: string; tokenHash: string; token: string } }) => {
        widgetRows.set(data.userId, { ...data, id: data.userId, createdAt: new Date(), lastUsedAt: null });
      },
      update: async () => {},
      deleteMany: async ({ where }: { where: { userId: string } }) => {
        widgetRows.delete(where.userId);
      },
    },
  },
};
(globalThis as unknown as { __stub: typeof stub }).__stub = stub;

const { resolveInternalUserId } = await import("@/lib/internal-auth");
const { getOrIssueWidgetToken, resolveUserIdByWidgetToken, revokeWidgetToken } = await import(
  "@/services/activity/widget-token"
);

const request = (email: string) =>
  new Request("https://example.test/api/internal/schedule", { headers: { "x-target-email": email } });

beforeEach(() => {
  widgetRows.clear();
  console.error = () => {};
});

test("利用が許可された対象ユーザーだけを内部APIで解決する", async () => {
  assert.equal(await resolveInternalUserId(request("allowed@example.test")), "u-allowed");
  assert.equal(await resolveInternalUserId(request("revoked@example.test")), null);
  assert.equal(await resolveInternalUserId(request("unknown@example.test")), null);
});

test("失効させたウィジェット用の鍵は通らず、次の取得で新しい鍵になる", async () => {
  const first = await getOrIssueWidgetToken("u-allowed");
  assert.equal(await getOrIssueWidgetToken("u-allowed"), first);
  assert.equal(await resolveUserIdByWidgetToken(first), "u-allowed");

  await revokeWidgetToken("u-allowed");
  assert.equal(await resolveUserIdByWidgetToken(first), null);

  const second = await getOrIssueWidgetToken("u-allowed");
  assert.notEqual(second, first);
  assert.equal(await resolveUserIdByWidgetToken(second), "u-allowed");
});
