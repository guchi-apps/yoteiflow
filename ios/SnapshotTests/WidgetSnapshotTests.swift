import SwiftUI
import WidgetKit
import XCTest

/// YoteiFlow自身のウィジェット（`ios/YoteiFlowWidget`）を見本データで画像へ書き出す（#1877）。
/// 書き出すのはライブアクティビティのロック画面だけ。コントロール（`RecordingControl`）と
/// Dynamic Islandはシステムが描くため書き出さない
final class WidgetSnapshotTests: XCTestCase {
    @MainActor
    func testWriteWidgetSnapshots() throws {
        guard var writer = try WidgetSnapshotWriter.fromEnvironment() else {
            throw XCTSkip("SNAPSHOT_OUT が無いため書き出しません")
        }

        // ライブアクティビティはロック画面の表示だけを書き出す
        try writer.write(path: "ios/YoteiFlowWidget/RecordingLiveActivity.swift", widget: "RecordingLiveActivity", surface: .liveActivity) {
            RecordingLockScreenView(state: .sample)
        }

        try writer.finish()
    }
}
