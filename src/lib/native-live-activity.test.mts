import assert from "node:assert/strict";
import test from "node:test";

import { parseNativeLiveActivityStatus } from "@/lib/native-live-activity";

test("想定外の返事は、許可されていない・表示する（既定）として扱う", () => {
  assert.deepEqual(parseNativeLiveActivityStatus(null), {
    supported: false,
    enabled: true,
    error: null,
  });
  assert.equal(parseNativeLiveActivityStatus({ enabled: "no" }).enabled, true);
});

test("オフにした返事を読む", () => {
  assert.deepEqual(parseNativeLiveActivityStatus({ supported: true, enabled: false }), {
    supported: true,
    enabled: false,
    error: null,
  });
});

test("アプリ側の失敗の文を持ち回す", () => {
  const status = parseNativeLiveActivityStatus({
    supported: true,
    enabled: true,
    error: "解除できませんでした。",
  });
  assert.equal(status.error, "解除できませんでした。");
});

test("ブリッジが無い（ブラウザ・PWA）ときは、表示の突き合わせを頼まず何もしない", async () => {
  const { syncNativeLiveActivity } = await import("@/lib/native-live-activity");
  assert.doesNotThrow(() => syncNativeLiveActivity());
});

test("ブリッジがあれば sync を頼み、失敗しても投げない", async () => {
  const { syncNativeLiveActivity } = await import("@/lib/native-live-activity");
  const sent: unknown[] = [];
  const globals = globalThis as unknown as { window?: unknown };
  globals.window = {
    webkit: {
      messageHandlers: {
        yoteiflowLiveActivity: {
          postMessage: (message: unknown) => {
            sent.push(message);
            return Promise.reject(new Error("failed"));
          },
        },
      },
    },
  };
  try {
    syncNativeLiveActivity();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(sent, [{ action: "sync" }]);
  } finally {
    delete globals.window;
  }
});

test("トークンを作り直したら refreshToken を頼む（issue #1949）", async () => {
  const { refreshNativeActivityToken } = await import("@/lib/native-live-activity");
  const sent: unknown[] = [];
  const globals = globalThis as unknown as { window?: unknown };
  globals.window = {
    webkit: {
      messageHandlers: {
        yoteiflowLiveActivity: {
          postMessage: (message: unknown) => {
            sent.push(message);
            return Promise.resolve({});
          },
        },
      },
    },
  };
  try {
    refreshNativeActivityToken();
    assert.deepEqual(sent, [{ action: "refreshToken" }]);
  } finally {
    delete globals.window;
  }
});
