import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, test } from "node:test";

/**
 * 全リクエストが通る認証ゲート `updateSession()` の分岐（issue #1950）。
 * Supabaseと共通アクセス設定の判定だけを差し替え、実際の関数を `NextRequest` で動かす。
 */
const STUBS: Record<string, string> = {
  "@supabase/ssr": "export const createServerClient = (...args) => globalThis.__gate.createServerClient(...args);",
  "@/lib/access/client": "export const isUserAllowed = (user) => globalThis.__gate.isUserAllowed(user);",
};
register(
  `data:text/javascript,${encodeURIComponent(`
    const STUBS = ${JSON.stringify(STUBS)};
    export function resolve(specifier, context, nextResolve) {
      if (specifier in STUBS) {
        return { url: "data:text/javascript," + encodeURIComponent(STUBS[specifier]), format: "module", shortCircuit: true };
      }
      // 素のNodeのESMは拡張子の無い next/server・next/headers を解決できない。
      if (specifier === "next/server" || specifier === "next/headers") return nextResolve(specifier + ".js", context);
      return nextResolve(specifier, context);
    }
  `)}`,
);

type User = { id: string; email: string };
type AuthError = { name: string; status?: number; message: string };
type Cookie = { name: string; value: string; options: Record<string, unknown> };
type ClientOptions = { cookies: { setAll(cookies: Cookie[]): void } };

const gate = {
  user: null as User | null,
  error: null as AuthError | null,
  allowed: true,
  /** セッション更新でSupabaseが発行するCookie。 */
  refreshed: [] as Cookie[],
  clients: 0,
  createServerClient(_url: string, _key: string, options: ClientOptions) {
    gate.clients += 1;
    return {
      auth: {
        getUser: async () => {
          if (gate.refreshed.length) options.cookies.setAll(gate.refreshed);
          return { data: { user: gate.user }, error: gate.error };
        },
      },
    };
  },
  isUserAllowed: async () => gate.allowed,
};
(globalThis as unknown as { __gate: typeof gate }).__gate = gate;

const { updateSession } = await import("@/lib/supabase/middleware");
const { NextRequest } = await import("next/server");

const HEADER = "x-dayspan-supabase-user-id";
const ORIGIN = "https://dayspan.example";
const USER: User = { id: "sub-1", email: "a@example.com" };

beforeEach(() => {
  Object.assign(gate, { user: null, error: null, allowed: true, refreshed: [], clients: 0 });
});

/** クライアントがユーザーIDヘッダーを詐称して送ってきた形のリクエスト。 */
function call(path: string, headers: Record<string, string> = {}) {
  return updateSession(
    new NextRequest(`http://localhost:3000${path}`, {
      headers: { host: "dayspan.example", "x-forwarded-proto": "https", [HEADER]: "spoofed", ...headers },
    }),
  );
}

/** 素通し（next）で、後段へ渡るユーザーIDヘッダーを返す。消されていれば null。 */
function forwardedUserId(response: Response): string | null {
  assert.equal(response.headers.get("x-middleware-next"), "1", "素通しの応答ではない");
  // Next.jsは、この一覧に無いリクエストヘッダーを後段から取り除く。
  const forwarded = response.headers.get("x-middleware-override-headers");
  assert.ok(forwarded, "リクエストヘッダーが上書きされていない");
  if (!forwarded.split(",").includes(HEADER)) return null;
  return response.headers.get(`x-middleware-request-${HEADER}`);
}

const unreachable: AuthError = { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" };

test("トークン認証APIはSupabaseを通さず、詐称されたユーザーIDヘッダーを消して素通しする（#839）", async () => {
  gate.user = USER;
  const paths = [
    "/api/widget/schedule",
    "/api/shortcuts/activity/stop",
    "/api/internal/tasks",
    "/api/app-version",
    "/.well-known/apple-app-site-association",
  ];
  for (const path of paths) {
    assert.equal(forwardedUserId(await call(path)), null, path);
  }
  assert.equal(gate.clients, 0);
});

test("ログイン済みなら、詐称された値ではなく検証済みのユーザーIDを後段へ渡す", async () => {
  gate.user = USER;
  assert.equal(forwardedUserId(await call("/calendar")), "sub-1");
  assert.equal(forwardedUserId(await call("/api/events")), "sub-1");
});

test("未ログインで保護ページを開くと、クエリを保った callbackUrl 付きの /login へ送る", async () => {
  const response = await call("/calendar?date=2026-11-09");
  assert.equal(response.status, 307);
  const location = new URL(response.headers.get("location")!);
  assert.equal(location.origin, ORIGIN);
  assert.equal(location.pathname, "/login");
  assert.equal(location.searchParams.get("callbackUrl"), "/calendar?date=2026-11-09");
});

test("/api/* は未ログインでもリダイレクトせず通し、ユーザーIDヘッダーは消す", async () => {
  const response = await call("/api/events");
  assert.equal(response.headers.get("location"), null);
  assert.equal(forwardedUserId(response), null);
});

test("公開パスは未ログインのまま通す", async () => {
  for (const path of ["/login", "/auth/signin", "/auth/native/consume"]) {
    assert.equal(forwardedUserId(await call(path)), null, path);
  }
});

test("許可を外されたユーザーは未ログインと同じに扱い、/login から戻さない（#842）", async () => {
  gate.user = USER;
  gate.allowed = false;

  const page = await call("/calendar");
  assert.equal(page.status, 307);
  assert.equal(new URL(page.headers.get("location")!).pathname, "/login");

  const login = await call("/login?callbackUrl=%2Fcalendar");
  assert.equal(login.headers.get("location"), null, "/login から戻すと無限リダイレクトになる");
  assert.equal(forwardedUserId(login), null);

  assert.equal(forwardedUserId(await call("/api/events")), null);
});

test("ログイン済みで /login を開くと、callbackUrl・起動画面の順で戻す", async () => {
  gate.user = USER;
  const location = async (path: string, cookie = "") =>
    (await call(path, cookie ? { cookie } : {})).headers.get("location");

  assert.equal(await location("/login?callbackUrl=%2Ftasks"), `${ORIGIN}/tasks`);
  assert.equal(await location("/login", "dayspan_start_path=/work"), `${ORIGIN}/work`);
  assert.equal(await location("/login"), `${ORIGIN}/activity`);
  assert.equal(await location("/login?callbackUrl=%2F%2Fevil.example"), `${ORIGIN}/activity`);
  // 案内の一覧に無い値は、失敗の案内とは扱わない。
  assert.equal(await location("/login?error=unknown"), `${ORIGIN}/activity`);
});

test("/login?error= の案内付きは、ログイン済みでも戻さない（#1113）", async () => {
  gate.user = USER;
  const response = await call("/login?error=session_unlinked");
  assert.equal(response.headers.get("location"), null);
  assert.equal(forwardedUserId(response), "sub-1");
});

test("Supabaseへ到達できないとき、APIは503のJSONを返す", async (t) => {
  t.mock.method(console, "error", () => {});
  gate.error = unreachable;
  const response = await call("/api/events");
  assert.equal(response.status, 503);
  assert.match(response.headers.get("content-type")!, /^application\/json/);
  assert.equal(response.headers.get("retry-after"), "5");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(typeof (await response.json()).error, "string");
});

test("Supabaseへ到達できないとき、ページは /login へ戻さず503のHTMLを返す（429も同じ）", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const error of [unreachable, { name: "AuthApiError", status: 429, message: "rate limit" }]) {
    gate.error = error;
    const response = await call("/calendar");
    assert.equal(response.status, 503, error.name);
    assert.equal(response.headers.get("location"), null);
    assert.match(response.headers.get("content-type")!, /^text\/html/);
  }
});

test("Supabaseへ到達できなくても、公開パスとトークン認証APIは通す", async (t) => {
  t.mock.method(console, "error", () => {});
  gate.error = unreachable;
  assert.equal(forwardedUserId(await call("/login")), null);
  assert.equal(forwardedUserId(await call("/api/widget/schedule")), null);
});

test("セッションが無効なだけのエラーは503にせず、/login へ送る", async () => {
  gate.error = { name: "AuthSessionMissingError", status: 400, message: "Auth session missing!" };
  const response = await call("/calendar");
  assert.equal(response.status, 307);
});

test("更新されたセッションCookieは、素通し・リダイレクト・503のどれにも載せる", async (t) => {
  t.mock.method(console, "error", () => {});
  gate.refreshed = [{ name: "sb-token", value: "new", options: { path: "/" } }];
  const cookieOf = async (path: string) => (await call(path)).cookies.get("sb-token")?.value;

  assert.equal(await cookieOf("/calendar"), "new", "未ログインのリダイレクト");
  gate.user = USER;
  assert.equal(await cookieOf("/calendar"), "new", "素通し");
  assert.equal(await cookieOf("/login"), "new", "/login からのリダイレクト");
  gate.user = null;
  gate.error = unreachable;
  assert.equal(await cookieOf("/calendar"), "new", "503");
});
