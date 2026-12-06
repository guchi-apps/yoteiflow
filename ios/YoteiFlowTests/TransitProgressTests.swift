import XCTest
@testable import YoteiFlow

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

    func testTransferMinutes() {
        let a = ride("A", "B", dep: 0, arr: 1000)
        let b = ride("B", "C", dep: 1420, arr: 2000)
        XCTAssertEqual(TransitProgress.transferMinutes(from: a, to: b), 7)
    }
}
