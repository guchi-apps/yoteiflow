import SwiftUI
import WidgetKit
import XCTest

/// YoteiFlow自身のウィジェット（`ios/YoteiFlowWidget`）を見本データで画像へ書き出す（#1877）。
/// 対応サイズは`TodayWidget`の`.supportedFamilies`と揃える。コントロール（`RecordingControl`）と
/// Dynamic Islandはシステムが描くため書き出さない
final class WidgetSnapshotTests: XCTestCase {
    @MainActor
    func testWriteWidgetSnapshots() throws {
        guard var writer = try WidgetSnapshotWriter.fromEnvironment() else {
            throw XCTSkip("SNAPSHOT_OUT が無いため書き出しません")
        }

        let entry = TodayEntry.sample
        let families: [(WidgetFamily, WidgetSnapshotSurface)] = [
            (.systemSmall, .systemSmall),
            (.systemMedium, .systemMedium),
            (.systemLarge, .systemLarge),
            (.accessoryRectangular, .accessoryRectangular),
            (.accessoryCircular, .accessoryCircular),
            (.accessoryInline, .accessoryInline),
        ]
        for (family, surface) in families {
            try writer.write(path: "ios/YoteiFlowWidget/TodayWidget.swift", widget: "TodayWidget", surface: surface) {
                TodayWidgetView(entry: entry, family: family)
            }
        }

        // ライブアクティビティはロック画面の表示だけを書き出す
        try writer.write(path: "ios/YoteiFlowWidget/RecordingLiveActivity.swift", widget: "RecordingLiveActivity", surface: .liveActivity) {
            RecordingLockScreenView(state: .sample)
        }

        try writer.finish()
    }
}
