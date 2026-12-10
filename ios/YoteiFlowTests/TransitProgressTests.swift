import XCTest

final class TransitProgressTests: XCTestCase {
    private func ride(_ from: String, _ to: String, dep: Double, arr: Double) -> TransitProgress.Ride {
        .init(from: from, to: to, line: nil, dep: dep, arr: arr)
    }

    func testBeforeBoardingRidingAndFinished() {
        let a = ride("草津", "京都", dep: 1000, arr: 2000)
        let b = ride("京都", "高槻", dep: 2180, arr: 3000)
        XCTAssertEqual(TransitProgress.resolve(rides: [a, b], now: Date(timeIntervalSince1970: 900)), .beforeBoarding(a))
        XCTAssertEqual(TransitProgress.resolve(rides: [a, b], now: Date(timeIntervalSince1970: 1500)), .riding(a, next: b))
        // 乗換中は次の乗車の発車待ち
        XCTAssertEqual(TransitProgress.resolve(rides: [a, b], now: Date(timeIntervalSince1970: 2100)), .beforeBoarding(b))
        XCTAssertEqual(TransitProgress.resolve(rides: [a, b], now: Date(timeIntervalSince1970: 2500)), .riding(b, next: nil))
        XCTAssertEqual(TransitProgress.resolve(rides: [a, b], now: Date(timeIntervalSince1970: 3500)), .finished)
        XCTAssertNil(TransitProgress.resolve(rides: [], now: Date()))
    }

    private func guide(_ rides: [TransitProgress.Ride], at time: Double) -> TransitProgress.Guide? {
        TransitProgress.guide(rides: rides, now: Date(timeIntervalSince1970: time)) {
            "T\(Int($0.timeIntervalSince1970))"
        }
    }

    func testGuideDropsDepartedInformation() {
        var a = ride("高槻市", "南茨木", dep: 1000, arr: 2000)
        a.line = "阪急京都本線"
        a.platform = "3番線"
        var b = ride("南茨木", "大日", dep: 2200, arr: 3000)
        b.line = "大阪モノレール"
        b.platform = "1番線"

        let before = guide([a, b], at: 900)
        XCTAssertEqual(before?.title, "高槻市 発")
        XCTAssertEqual(before?.detail, "阪急京都本線・3番線")
        XCTAssertEqual(before?.footer, "南茨木で乗換 T2200発 → 大日 T3000着")

        let riding = guide([a, b], at: 1500)
        XCTAssertEqual(riding?.title, "南茨木で乗換")
        XCTAssertEqual(riding?.time, Date(timeIntervalSince1970: 2000))
        XCTAssertEqual(riding?.detail, "T2200発 大阪モノレール・1番線")
        XCTAssertEqual(riding?.shortDetail, "T2200発・1番線")
        XCTAssertEqual(riding?.footer, "大日 T3000着")

        XCTAssertEqual(guide([a, b], at: 2100)?.title, "南茨木 発")
        XCTAssertEqual(guide([a, b], at: 2500), .init(time: Date(timeIntervalSince1970: 3000), title: "大日 着"))
        XCTAssertNil(guide([a, b], at: 3000))
    }

    func testGuideNamesBoardingStationWhenWalking() {
        let a = ride("A", "B", dep: 0, arr: 1000)
        let b = ride("B2", "C", dep: 1200, arr: 2000)
        XCTAssertEqual(guide([a, b], at: 500)?.detail, "T1200発 B2")
    }

    func testNextBoundary() {
        let a = ride("A", "B", dep: 1000, arr: 2000)
        XCTAssertEqual(
            TransitProgress.nextBoundary(rides: [a], after: Date(timeIntervalSince1970: 1000)),
            Date(timeIntervalSince1970: 2000)
        )
        XCTAssertNil(TransitProgress.nextBoundary(rides: [a], after: Date(timeIntervalSince1970: 2000)))
    }
}
