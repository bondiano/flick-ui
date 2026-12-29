import XCTest

@MainActor
final class Acceptance: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "dev.flick.demo")

    func launch(_ arguments: String...) {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + arguments
        let before = ContinuousClock.now
        app.launch()
        expect("count", "Count: 0")
        print("Flick launch until first visible snapshot: \(before.duration(to: .now))")
    }

    func expect(_ id: String, _ label: String) {
        let element = app.staticTexts[id]
        XCTAssertTrue(element.wait(for: \.label, toEqual: label, timeout: 15), "\(id), expected \(label): \(app)")
    }

    func tap(_ id: String, _ label: String) {
        let button = app.buttons[id]
        XCTAssertTrue(button.waitForExistence(timeout: 10), "\(id) missing: \(app)")
        XCTAssertEqual(button.label, label)
        button.tap()
    }

    func assertReadingOrder(_ expected: [String]) throws {
        // A flat descendant query visits the nested list after all its peers.
        // Follow each accessibility container at its place in the tree.
        var actual: [String] = []
        func visit(_ node: any XCUIElementSnapshot) {
            if expected.contains(node.identifier) {
                actual.append(node.identifier)
                XCTAssertFalse(node.label.isEmpty)
                XCTAssertTrue(app.frame.contains(node.frame), "\(node.identifier) off screen")
            }
            for child in node.children { visit(child) }
        }
        visit(try app.snapshot())
        XCTAssertEqual(actual, expected)
    }

    func testLargeTextAndAccessibility() throws {
        launch("-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL")
        try assertReadingOrder(["count", "increment", "item-1", "item-2", "reorder", "open"])
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .dynamicType, .textClipped])
        tap("reorder", "Reorder")
        try assertReadingOrder(["count", "increment", "item-2", "item-1", "reorder", "open"])
        tap("open", "Details")
        try assertReadingOrder(["count", "status", "load", "cancel", "back"])
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .dynamicType, .textClipped])
    }

    func testEventsAndIdentity() {
        launch()
        let before = ContinuousClock.now
        tap("increment", "Increment")
        expect("count", "Count: 1")
        print("Flick tap until changed snapshot: \(before.duration(to: .now))")
        let one = app.textFields["item-1"]
        let two = app.textFields["item-2"]
        XCTAssertEqual(one.label, "Item 1")
        XCTAssertEqual(one.value as? String, "One")
        XCTAssertEqual(two.value as? String, "Two")
        XCTAssertLessThan(one.frame.minY, two.frame.minY)
        one.tap()
        one.typeText(" XYZ")
        let committed = NSPredicate(format: "value == %@", "One XYZ")
        let edited = XCTNSPredicateExpectation(predicate: committed, object: one)
        XCTAssertEqual(XCTWaiter.wait(for: [edited], timeout: 5), .completed)
        XCTAssertEqual(one.value as? String, "One XYZ")
        tap("reorder", "Reorder")
        XCTAssertEqual(one.value as? String, "One XYZ")
        XCTAssertEqual(two.value as? String, "Two")
        XCTAssertLessThan(two.frame.minY, one.frame.minY)
        tap("open", "Details")
        expect("count", "Count: 1")
        expect("status", "Idle")
        tap("load", "Load")
        expect("status", "Loaded")
        tap("back", "Back")
        XCTAssertTrue(one.waitForExistence(timeout: 5))
        XCTAssertEqual(one.value as? String, "One XYZ")
        tap("increment", "Increment")
        expect("count", "Count: 2")
    }

    func testCancelledLoadAndReentry() {
        launch("--slow-load")
        tap("open", "Details")
        tap("load", "Load")
        expect("status", "Loading")
        tap("cancel", "Cancel")
        expect("status", "Cancelled")
        tap("load", "Load")
        expect("status", "Loading")
        tap("back", "Back")
        tap("open", "Details")
        expect("status", "Idle")
        XCTAssertFalse(app.staticTexts["status"].wait(for: \.label, toEqual: "Loaded", timeout: 5))
        expect("status", "Idle")
    }

    func testError() {
        launch("--fail-load")
        tap("open", "Details")
        tap("load", "Load")
        expect("status", "Failed")
    }
}
