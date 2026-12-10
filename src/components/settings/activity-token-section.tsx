"use client";

import { KeyRound } from "lucide-react";
import { useOffline } from "next/offline";
import { useState } from "react";

import { OFFLINE_WRITE_MESSAGE } from "@/components/offline/offline-notice";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { refreshNativeActivityToken } from "@/lib/native-live-activity";

/**
 * iOSアプリの操作用トークン（停止ボタン・コントロール・睡眠連動・共有の取り込み）の作り直し（issue #1949）。
 *
 * 紛失した端末の対処は手元の別の端末・PCから行うため、iOSアプリの外でも出す。
 */
export function ActivityTokenSection() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offline = useOffline();

  const revoke = async () => {
    if (offline) {
      setError(OFFLINE_WRITE_MESSAGE);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/settings/live-activity/native", { method: "DELETE" });
      if (!response.ok) {
        setError("作り直せませんでした。時間をおいてもう一度試してください。");
        return;
      }
      // iOSアプリの中なら、この端末はすぐ新しい鍵を受け取る
      refreshNativeActivityToken();
      setDone(true);
      setConfirming(false);
    } catch {
      setError("作り直せませんでした。通信状況を確認してください。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <span className="type-body-large font-medium">アプリの操作用の鍵</span>
          <p className="type-body-small text-on-surface-variant">
            iPhone・iPadアプリがロック画面の停止ボタン、コントロール、睡眠モード連動、共有からの取り込みに使う鍵です。端末をなくしたときや、第三者に使われたおそれがあるときに作り直してください。
          </p>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={offline}
          onClick={() => {
            setDone(false);
            setError(null);
            setConfirming(true);
          }}
        >
          <KeyRound className="size-4" />
          鍵を作り直す
        </Button>

        {done && (
          <p role="status" className="type-body-small text-on-surface-variant">
            これまでの鍵を無効にしました。お使いの端末は、アプリを一度終了して開き直すと新しい鍵を受け取ります。
          </p>
        )}
      </CardContent>

      <Dialog open={confirming} onOpenChange={(open) => !busy && setConfirming(open)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>鍵を作り直しますか？</DialogTitle>
            <DialogDescription>
              すべての端末の鍵がすぐに使えなくなります。お使いの端末は、アプリを開き直すと元どおり使えます。ログインしたままの端末は、アプリを開くと新しい鍵を受け取ります。
            </DialogDescription>
          </DialogHeader>

          {error && <p className="text-sm text-destructive">{error}</p>}

          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
              やめる
            </Button>
            <Button variant="destructive" disabled={busy || offline} onClick={revoke}>
              作り直す
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
