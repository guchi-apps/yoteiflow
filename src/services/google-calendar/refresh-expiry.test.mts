import assert from "node:assert/strict";
import { test } from "node:test";

import { formatRefreshExpiry } from "@/lib/google-refresh-expiry";
import { refreshTokenExpiry } from "@/services/google-calendar/oauth";

test("期限付きのトークンは残り秒数から失効予定時刻を求める", () => {
  const now = Date.UTC(2026, 11, 10, 0, 0, 0);
  const expiry = refreshTokenExpiry({ refresh_token_expires_in: 604799 }, now);
  assert.equal(expiry?.toISOString(), "2026-12-16T23:59:59.000Z");
});

test("期限が付いていない・読めない応答は null", () => {
  assert.equal(refreshTokenExpiry({}), null);
  assert.equal(refreshTokenExpiry({ refresh_token_expires_in: 0 }), null);
  assert.equal(refreshTokenExpiry({ refresh_token_expires_in: Number.NaN }), null);
  assert.equal(
    refreshTokenExpiry({ refresh_token_expires_in: "604799" as unknown as number }),
    null,
  );
});

test("失効予定時刻は設定のタイムゾーンで表示する", () => {
  assert.equal(formatRefreshExpiry("2026-12-16T23:59:59.000Z", "Asia/Tokyo"), "12/17 8:59");
  assert.equal(formatRefreshExpiry("not-a-date", "Asia/Tokyo"), null);
});
