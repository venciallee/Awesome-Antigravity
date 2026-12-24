import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// MARK: - Constants & Localization Tables

enum GeminiAXConstants {
  static let bundleIdentifier = "com.google.GeminiMacOS"

  // Exact tested Chinese AX identifiers/labels + best-effort English fallbacks
  static let newConversationLabels = [
    "发起新对话",
    "New chat",
    "Start new chat",
    "New conversation",
  ]

  static let assignModeIdentifier = "chat-input-mode-assign"

  static let folderButtonLabels = [
    "文件夹",
    "Folder",
    "Folders",
  ]

  static let addNewFolderLabels = [
    "添加新文件夹…",
    "添加新文件夹...",
    "Add new folder…",
    "Add new folder...",
    "Add folder…",
    "Add folder...",
  ]

  static let pathTextFieldIdentifier = "PathTextField"
  static let okButtonIdentifier = "OKButton"
  static let cancelButtonIdentifier = "CancelButton"
  static let actionButton1Identifier = "action-button-1"
  static let sendButtonIdentifier = "send_button"
  static let stopButtonIdentifier = "stop_button"

  static let assignInputLabels = [
    "分配任务",
    "Assign task",
    "Assign a task",
  ]

  static let feedbackInputLabels = [
    "接下来做什么？",
    "接下来做什么?",
    "What's next?",
    "What would you like to do next?",
  ]

}

// MARK: - Path & Bidi Normalization

enum PathMatcher {
  // Strips Unicode directional isolates (U+2066..U+2069), bidi marks, and BOM
  static func stripBidiMarks(_ input: String) -> String {
    var scalars = String.UnicodeScalarView()
    scalars.reserveCapacity(input.unicodeScalars.count)
    for scalar in input.unicodeScalars {
      let v = scalar.value
      if (v >= 0x2066 && v <= 0x2069)
        || v == 0x200E
        || v == 0x200F
        || (v >= 0x202A && v <= 0x202E)
        || v == 0x061C
        || v == 0xFEFF
      {
        continue
      }
      scalars.append(scalar)
    }
    return String(scalars)
  }

  static func canonicalizePath(_ raw: String) -> String {
    var s = stripBidiMarks(raw).trimmingCharacters(in: .whitespacesAndNewlines)
    if s.isEmpty { return "" }
    s = (s as NSString).standardizingPath
    while s.count > 1 && s.hasSuffix("/") {
      s.removeLast()
    }
    if s == "/private/tmp" {
      return "/tmp"
    }
    if s.hasPrefix("/private/tmp/") {
      return String(s.dropFirst("/private".count))
    }
    if s == "/private/var" {
      return "/var"
    }
    if s.hasPrefix("/private/var/") {
      return String(s.dropFirst("/private".count))
    }
    return s
  }

  static func displayVariants(for workspacePath: String) -> [String] {
    let resolved = URL(fileURLWithPath: workspacePath).resolvingSymlinksInPath().path
    let canon = canonicalizePath(resolved)
    if canon.isEmpty { return [] }
    var variants: [String] = [canon]
    if canon == "/tmp" || canon.hasPrefix("/tmp/") {
      variants.append("/private" + canon)
    } else if canon == "/var" || canon.hasPrefix("/var/") {
      variants.append("/private" + canon)
    }
    return Array(Set(variants))
  }

  static func pathsEquivalent(_ a: String, _ b: String) -> Bool {
    let ca = canonicalizePath(a)
    let cb = canonicalizePath(b)
    return !ca.isEmpty && ca == cb
  }

  /// "Add folder" is the same consent when Gemini shows its chat page.
  static func isAllowLabel(_ label: String) -> Bool {
    ["允许", "Allow", "添加文件夹", "Add folder"].contains(label)
  }

  // Only allow known folder consent wording. A new locale or any extra
  // request in the same dialog requires a user decision.
  static func verifyExactFolderAccessDialog(
    dialogText: String,
    expectedWorkspacePath: String
  ) -> (matched: Bool, matchedPath: String?, reason: String) {
    // AX may expose the question, disclosure and path as separate nodes.
    // Ignore presentation line breaks only; preserve spaces inside paths.
    let lines = stripBidiMarks(dialogText).split(whereSeparator: { $0.isNewline })
    guard !lines.isEmpty, !expectedWorkspacePath.isEmpty,
          expectedWorkspacePath == stripBidiMarks(expectedWorkspacePath) else {
      return (false, nil, "ambiguous_path")
    }
    let name = (expectedWorkspacePath as NSString).lastPathComponent
    let question = "要允许 Gemini 访问“\(name)”中的文件吗？"
    let details = [
      "如果你选择允许，Gemini 将能够处理与此文件夹相关的任务，包括与第三方共享此文件夹的内容。",
      "如果你选择允许，Gemini 将能够在处理任务时使用此文件夹，包括与第三方共享此文件夹的内容。",
    ]
    let englishQuestion = "Allow Gemini to access files in \(name)?"
    let englishDetail = "By allowing, Gemini will be able to work on tasks with this folder, including sharing the content of this folder with third parties."
    let known = [question, englishQuestion, "Allow Gemini access to this folder?"]
      + details.flatMap { [question + " " + $0, question + $0] }
      + [englishQuestion + " " + englishDetail, englishQuestion + englishDetail]
    let text = lines.joined()
    for path in displayVariants(for: expectedWorkspacePath) {
      if known.contains(where: { text == $0 + path || text == $0 + " " + path }) {
        return (true, path, "exact_match")
      }
    }
    return (false, nil, "unknown_or_mismatched_dialog")
  }
}

// MARK: - Transfer Policy

enum TransferPolicy {
  /// The attached checkout is required. A long chat may no longer expose its
  /// first message, so the sidebar button bound at dispatch also identifies it.
  /// A folder alone is not enough: a fresh composer can keep the last one.
  static func identifiesTask(
    folderMatched: Bool, markerVisible: Bool, boundRoute: String?, visibleRoute: String?
  ) -> Bool {
    guard folderMatched else { return false }
    if markerVisible { return true }
    guard let bound = boundRoute, !bound.isEmpty else { return false }
    return bound == visibleRoute
  }

  /// Folder set-up steps that may run again in the same approved transfer.
  /// Nothing was typed or shared when one of these fails.
  static func isRetryable(_ code: String) -> Bool {
    [
      "FOLDER_BUTTON_NOT_FOUND", "FOLDER_PRESS_FAILED", "ADD_FOLDER_ITEM_NOT_FOUND", "ADD_FOLDER_PRESS_FAILED",
      "OPEN_PANEL_NOT_FOUND", "PANEL_CHANGED", "PATH_TEXT_FIELD_NOT_FOUND", "PATH_SET_FAILED", "PATH_MISMATCH",
      "FOLDER_SELECTION_MISMATCH", "OK_BUTTON_NOT_FOUND", "OK_BUTTON_PRESS_FAILED",
    ].contains(code)
  }
}

/// Gemini comes to the front by itself when it receives a folder. This decides
/// when to bring the user's own app back. A user who opens Gemini on purpose
/// wins after a few tries, and one who was there from the start is left alone.
struct FocusReturnPolicy {
  static let limit = 5
  static let pause: TimeInterval = 0.3

  let gemini: pid_t
  private(set) var userApp: pid_t?
  private(set) var returns = 0
  private var last: TimeInterval = -.infinity

  /// The user kept coming back to Gemini, so leave them there.
  var gaveUp: Bool { returns >= Self.limit }

  init(gemini: pid_t, frontmost: pid_t?) {
    self.gemini = gemini
    note(frontmost)
  }

  /// Remembers the app that the user works in.
  mutating func note(_ frontmost: pid_t?) {
    if let frontmost, frontmost != gemini { userApp = frontmost }
  }

  mutating func appToRestore(frontmost: pid_t?, now: TimeInterval) -> pid_t? {
    note(frontmost)
    guard frontmost == gemini, let userApp, returns < Self.limit, now - last >= Self.pause else { return nil }
    returns += 1
    last = now
    return userApp
  }
}

/// Ends a stuck transfer. While the window is still being prepared it closes
/// the file picker first and reports that nothing was sent. Once the text is
/// being entered the outcome is unknown, so the process ends without a claim.
final class TransferWatchdog: @unchecked Sendable {
  private let lock = NSLock()
  private var deadline: Date?
  private var preparing = true
  private let cleanUp: () -> Void
  private var timer: DispatchSourceTimer?

  init(cleanUp: @escaping () -> Void) {
    self.cleanUp = cleanUp
    let source = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
    source.schedule(deadline: .now() + 1, repeating: 1)
    source.setEventHandler { [weak self] in self?.check() }
    source.resume()
    timer = source
  }

  func arm(_ seconds: TimeInterval = 90) { set(Date().addingTimeInterval(seconds)) }
  func pause() { set(nil) }

  /// Blocks if the timeout is already being reported, so nothing is sent after it.
  func beginSending() {
    lock.lock()
    preparing = false
    lock.unlock()
  }

  private func set(_ value: Date?) {
    lock.lock()
    deadline = value
    lock.unlock()
  }

  private func check() {
    lock.lock()
    guard let limit = deadline, Date() >= limit else {
      lock.unlock()
      return
    }
    guard preparing else {
      lock.unlock()
      kill(getpid(), SIGTERM)
      return
    }
    // Claim first: closing the picker makes the main thread fail as well.
    guard ResultGate.claim() else {
      lock.unlock()
      return
    }
    cleanUp()
    emitJSON(["ok": false, "code": "SETUP_TIMEOUT", "message": "Gemini did not become ready in time. Nothing was sent."])
    exit(1)
  }
}

// MARK: - Structured Error & JSON Output

struct HelperError: Error {
  let code: String
  let message: String
  let extra: [String: Any]

  init(_ code: String, _ message: String, extra: [String: Any] = [:]) {
    self.code = code
    self.message = message
    self.extra = extra
  }
}

/// The caller reads exactly one JSON result per process.
enum ResultGate {
  private static let lock = NSLock()
  nonisolated(unsafe) private static var claimed = false

  static func claim() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if claimed { return false }
    claimed = true
    return true
  }
}

/// Writes the result and ends the process. If the watchdog is already
/// reporting a timeout, wait for it to end the process instead.
func finish(_ payload: [String: Any], status: Int32) -> Never {
  while !ResultGate.claim() { Thread.sleep(forTimeInterval: 1) }
  emitJSON(payload)
  exit(status)
}

func emitJSON(_ payload: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
    let text = String(data: data, encoding: .utf8)
  {
    print(text)
  } else {
    print("{\"ok\":false,\"code\":\"JSON_ENCODE_ERROR\",\"message\":\"Failed to encode JSON\"}")
  }
}

// MARK: - Low-level AX Utilities

enum AX {
  static func copyAttribute(_ element: AXUIElement, _ attr: String) -> CFTypeRef? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    guard err == .success else { return nil }
    return value
  }

  static func stringAttr(_ element: AXUIElement, _ attr: String) -> String? {
    guard let ref = copyAttribute(element, attr) else { return nil }
    if let s = ref as? String {
      return s
    }
    if let url = ref as? URL {
      return url.path
    }
    return nil
  }

  static func urlAttr(_ element: AXUIElement, _ attr: String) -> URL? {
    guard let ref = copyAttribute(element, attr) else { return nil }
    if let url = ref as? URL {
      return url
    }
    if let s = ref as? String, let url = URL(string: s) {
      return url
    }
    return nil
  }

  static func boolAttr(_ element: AXUIElement, _ attr: String) -> Bool? {
    guard let ref = copyAttribute(element, attr) else { return nil }
    if let b = ref as? Bool { return b }
    if let n = ref as? NSNumber { return n.boolValue }
    return nil
  }

  static func children(_ element: AXUIElement) -> [AXUIElement] {
    var result: [AXUIElement] = []
    for attr in [kAXChildrenAttribute, kAXVisibleChildrenAttribute] {
      if let list = copyAttribute(element, attr) as? [AXUIElement], !list.isEmpty {
        result = list
        break
      }
    }
    // Also include AXSheets if present on a window
    if let sheets = copyAttribute(element, "AXSheets") as? [AXUIElement] {
      for sheet in sheets where !result.contains(where: { CFEqual($0, sheet) }) {
        result.append(sheet)
      }
    }
    return result
  }

  static func role(_ element: AXUIElement) -> String {
    stringAttr(element, kAXRoleAttribute) ?? ""
  }

  static func subrole(_ element: AXUIElement) -> String {
    stringAttr(element, kAXSubroleAttribute) ?? ""
  }

  static func identifier(_ element: AXUIElement) -> String {
    stringAttr(element, "AXIdentifier") ?? ""
  }

  static func title(_ element: AXUIElement) -> String {
    PathMatcher.stripBidiMarks(stringAttr(element, kAXTitleAttribute) ?? "")
  }

  static func desc(_ element: AXUIElement) -> String {
    PathMatcher.stripBidiMarks(stringAttr(element, kAXDescriptionAttribute) ?? "")
  }

  static func help(_ element: AXUIElement) -> String {
    PathMatcher.stripBidiMarks(stringAttr(element, kAXHelpAttribute) ?? "")
  }

  static func placeholder(_ element: AXUIElement) -> String {
    PathMatcher.stripBidiMarks(stringAttr(element, "AXPlaceholderValue") ?? "")
  }

  static func valueString(_ element: AXUIElement) -> String {
    PathMatcher.stripBidiMarks(stringAttr(element, kAXValueAttribute) ?? "")
  }

  static func allLabels(_ element: AXUIElement) -> [String] {
    [title(element), desc(element), placeholder(element), help(element), valueString(element)]
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
  }

  static func press(_ element: AXUIElement) -> Bool {
    if AXUIElementPerformAction(element, kAXPressAction as CFString) == .success {
      return true
    }
    if AXUIElementPerformAction(element, kAXConfirmAction as CFString) == .success {
      return true
    }
    return false
  }

  static func setStringValue(_ element: AXUIElement, _ value: String) -> Bool {
    let focusedErr = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    _ = focusedErr
    let err = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFTypeRef)
    return err == .success
  }

  static func traverse(
    root: AXUIElement,
    maxDepth: Int = 28,
    maxNodes: Int = 6000,
    fromEnd: Bool = false,
    visitor: (AXUIElement, Int) -> Bool
  ) {
    var stack: [(AXUIElement, Int)] = [(root, 0)]
    var visited = 0
    while let (node, depth) = stack.popLast() {
      visited += 1
      if visited > maxNodes { break }
      if visitor(node, depth) {
        return
      }
      if depth >= maxDepth { continue }
      // Avoid traversing unrelated conversation titles in the Gemini sidebar.
      if isSidebar(node) { continue }
      let kids = children(node)
      for kid in fromEnd ? kids : kids.reversed() {
        stack.append((kid, depth + 1))
      }
    }
  }

  static func isSidebar(_ node: AXUIElement) -> Bool {
    role(node) == "AXList" && ["边栏", "Sidebar"].contains(desc(node))
  }

  static func findFirst(
    in root: AXUIElement,
    maxDepth: Int = 28,
    predicate: (AXUIElement) -> Bool
  ) -> AXUIElement? {
    var found: AXUIElement?
    traverse(root: root, maxDepth: maxDepth) { node, _ in
      if predicate(node) {
        found = node
        return true
      }
      return false
    }
    return found
  }

  static func findAll(
    in root: AXUIElement,
    maxDepth: Int = 28,
    predicate: (AXUIElement) -> Bool
  ) -> [AXUIElement] {
    var matches: [AXUIElement] = []
    traverse(root: root, maxDepth: maxDepth) { node, _ in
      if predicate(node) {
        matches.append(node)
      }
      return false
    }
    return matches
  }

  /// `fromEnd` keeps the newest text when a long conversation exceeds the limit.
  static func collectText(in root: AXUIElement, maxChars: Int = 32000, fromEnd: Bool = false) -> String {
    var parts: [String] = []
    var total = 0
    traverse(root: root, maxDepth: 28, maxNodes: 8000, fromEnd: fromEnd) { node, _ in
      if total >= maxChars { return true }
      let r = role(node)
      if [kAXStaticTextRole as String, "AXText", "AXHeading", "AXBusyIndicator", "AXUnknown",
          kAXTextAreaRole as String, kAXTextFieldRole as String].contains(r) {
        let candidates = [desc(node), valueString(node), title(node)].filter { $0 != "0" }
        if let receipt = candidates.first(where: { $0.contains("GEMINI_TASK_RECEIPT:") }) {
          parts.append(receipt)
          total += receipt.count
          return false
        }
        for c in candidates {
          let trimmed = c.trimmingCharacters(in: .whitespacesAndNewlines)
          if !trimmed.isEmpty {
            parts.append(trimmed)
            total += trimmed.count + 1
            break
          }
        }
      }
      return false
    }
    return (fromEnd ? parts.reversed() : parts).joined(separator: "\n")
  }

  static func waitUntil<T>(
    timeoutSeconds: TimeInterval,
    intervalSeconds: TimeInterval = 0.15,
    probe: () -> T?
  ) -> T? {
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while true {
      if let value = probe() {
        return value
      }
      if Date() >= deadline {
        return nil
      }
      Thread.sleep(forTimeInterval: intervalSeconds)
    }
  }

  /// macOS routes file-panel shortcuts through the foreground session.
  /// Only fixed navigation keys are allowed. Never type a path or prompt here.
  static func panelKey(pid: pid_t, keyCode: CGKeyCode, control: AXUIElement) throws {
    let flags: CGEventFlags = keyCode == 5 ? [.maskCommand, .maskShift] : []
    // AppKit caches activation changes until the main run loop processes them.
    // Recheck both the live AX application and the same panel before each key.
    func frontmost() -> Bool {
      guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
            let focused = copyAttribute(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute) else { return false }
      var owner: pid_t = 0
      return AXUIElementGetPid(focused as! AXUIElement, &owner) == .success && owner == pid
    }
    let deadline = Date().addingTimeInterval(2)
    repeat {
      RunLoop.main.run(until: Date().addingTimeInterval(0.05))
      if frontmost() { break }
    } while Date() < deadline
    guard frontmost() else {
      throw HelperError("PANEL_CHANGED", "The frontmost application or focused application does not match Gemini. No key sent.")
    }
    guard boolAttr(control, kAXEnabledAttribute) != false,
          (keyCode == 5 && identifier(control) == "OKButton") ||
          (keyCode == 36 && identifier(control) == "PathTextField" &&
           boolAttr(control, kAXFocusedAttribute) == true) else {
      throw HelperError("PANEL_CHANGED", "The Gemini file panel is no longer active.")
    }
    guard let src = CGEventSource(stateID: .privateState),
      let down = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: true),
      let up = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: false)
    else {
      throw HelperError("CGEVENT_CREATE_FAILED", "Failed to create CGEvent for targeted keystroke.")
    }
    down.flags = flags
    up.flags = flags
    down.post(tap: .cgSessionEventTap)
    Thread.sleep(forTimeInterval: 0.05)
    up.post(tap: .cgSessionEventTap)
  }
}

// MARK: - Gemini App Controller

final class GeminiAXController {
  let app: NSRunningApplication
  let pid: pid_t
  let appElement: AXUIElement
  private var focusPolicy: FocusReturnPolicy
  /// True while Gemini is in front because of this run.
  private var broughtForward = false
  /// False once the user opened something else where the folder would have gone.
  private var folderTargetIsNew = true
  private(set) lazy var watchdog = TransferWatchdog { [weak self] in self?.closePicker(waitSeconds: 0) }

  init() throws {
    guard AXIsProcessTrusted() else {
      throw HelperError(
        "AX_PERMISSION_DENIED",
        "macOS Accessibility permission is not granted for the launching host app. Open System Settings > Privacy & Security > Accessibility (macOS 26/27 Chinese: 系统设置 > 隐私与安全 > 设备控制和数据访问; earlier: 辅助功能), enable the host app, and restart it."
      )
    }

    let running = NSRunningApplication.runningApplications(
      withBundleIdentifier: GeminiAXConstants.bundleIdentifier
    )
    guard let target = running.first else {
      throw HelperError(
        "GEMINI_APP_NOT_RUNNING",
        "Gemini Mac app (\(GeminiAXConstants.bundleIdentifier)) is not running."
      )
    }

    self.app = target
    self.pid = target.processIdentifier
    self.appElement = AXUIElementCreateApplication(target.processIdentifier)
    self.focusPolicy = FocusReturnPolicy(gemini: target.processIdentifier, frontmost: nil)
    focusPolicy.note(frontApp())
  }

  func windows() -> [AXUIElement] {
    var roots = (AX.copyAttribute(appElement, kAXWindowsAttribute) as? [AXUIElement]) ?? []
    if let ref = AX.copyAttribute(appElement, kAXFocusedWindowAttribute) {
      let focused = ref as! AXUIElement
      roots.removeAll { CFEqual($0, focused) }
      roots.insert(focused, at: 0)
    }
    return roots
  }

  func mainWindow() throws -> AXUIElement {
    if let focused = AX.copyAttribute(appElement, kAXFocusedWindowAttribute) {
      let win = focused as! AXUIElement
      return win
    }
    if let main = AX.copyAttribute(appElement, kAXMainWindowAttribute) {
      let win = main as! AXUIElement
      return win
    }
    if let first = windows().first {
      return first
    }
    throw HelperError("GEMINI_WINDOW_NOT_FOUND", "No accessible window found for Gemini Mac app.")
  }

  /// The app in front. Leaves out helper processes such as the approval dialog.
  private func frontApp() -> pid_t? {
    // AppKit updates this value only while the main run loop runs.
    RunLoop.main.run(until: Date().addingTimeInterval(0.01))
    guard let front = NSWorkspace.shared.frontmostApplication,
          front.processIdentifier == pid || front.activationPolicy == .regular else { return nil }
    return front.processIdentifier
  }

  private func bringBack(_ target: pid_t, forced: Bool) {
    guard let userApp = NSRunningApplication(processIdentifier: target), !userApp.isTerminated else { return }
    // macOS can ignore the first form when it comes from a background process.
    if !forced, userApp.activate(options: []) { return }
    _ = AXUIElementSetAttributeValue(
      AXUIElementCreateApplication(target), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
  }

  private func keepUserInFront() {
    guard let target = focusPolicy.appToRestore(
      frontmost: frontApp(), now: ProcessInfo.processInfo.systemUptime) else { return }
    bringBack(target, forced: focusPolicy.returns > 1)
  }

  /// Undoes this run's own switch to Gemini, not one that the user made.
  func returnFocus() {
    guard broughtForward else { return }
    broughtForward = false
    guard let target = focusPolicy.userApp, frontApp() == pid else { return }
    bringBack(target, forced: true)
  }

  /// The window to work in. Gemini stays in the background unless it has no
  /// open window or that window is in the Dock.
  func workingWindow() throws -> AXUIElement {
    if let win = try? mainWindow(), AX.boolAttr(win, kAXMinimizedAttribute) != true { return win }
    return try activateWindow()
  }

  func activateApplication() {
    let front = frontApp()
    focusPolicy.note(front)
    if front != pid { broughtForward = true }
    _ = AXUIElementSetAttributeValue(appElement, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    if #available(macOS 14.0, *) {
      _ = app.activate()
    } else {
      _ = app.activate(options: [.activateIgnoringOtherApps])
    }
  }

  func activateWindow() throws -> AXUIElement {
    activateApplication()
    let win = try mainWindow()
    if AX.boolAttr(win, kAXMinimizedAttribute) == true {
      _ = AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
    }
    _ = AX.waitUntil(timeoutSeconds: 0.6, intervalSeconds: 0.05, probe: { () -> Bool? in
      RunLoop.main.run(until: Date().addingTimeInterval(0.05))
      return (self.app.isActive
        || NSWorkspace.shared.frontmostApplication?.processIdentifier == self.pid) ? true : nil
    })
    let activeWin = (try? mainWindow()) ?? win
    _ = AXUIElementPerformAction(activeWin, kAXRaiseAction as CFString)
    return activeWin
  }

  func findByIdentifier(_ id: String, in root: AXUIElement? = nil) -> AXUIElement? {
    let roots = root.map { [$0] } ?? windows()
    for r in roots {
      if let hit = AX.findFirst(in: r, predicate: { AX.identifier($0) == id }) {
        return hit
      }
    }
    return nil
  }

  func findByLabels(
    _ labels: [String],
    roles: Set<String>? = nil,
    in root: AXUIElement? = nil
  ) -> AXUIElement? {
    let lowered = Set(labels.map { $0.lowercased() })
    let roots = root.map { [$0] } ?? windows()
    for r in roots {
      if let hit = AX.findFirst(in: r, predicate: { node in
        if let roles = roles, !roles.contains(AX.role(node)) {
          return false
        }
        for label in AX.allLabels(node) {
          if lowered.contains(label.lowercased()) {
            return true
          }
        }
        return false
      }) {
        return hit
      }
    }
    return nil
  }

  // MARK: - Open Panel Folder Selection (Cmd+Shift+G -> PathTextField -> Return -> Verify where/URL -> OKButton)

  func selectFolderInOpenPanel(workspacePath: String) throws {
    let canonicalTarget = PathMatcher.canonicalizePath(
      URL(fileURLWithPath: workspacePath).resolvingSymlinksInPath().path
    )
    let targetName = (canonicalTarget as NSString).lastPathComponent

    // 1. Wait for NSOpenPanel (window or sheet containing OKButton)
    guard let openPanel = AX.waitUntil(timeoutSeconds: 6.0, probe: { () -> AXUIElement? in
      for w in self.windows() {
        if AX.findFirst(in: w, predicate: { AX.identifier($0) == GeminiAXConstants.okButtonIdentifier }) != nil {
          return w
        }
      }
      return nil
    }) else {
      throw HelperError("OPEN_PANEL_NOT_FOUND", "Timed out waiting for NSOpenPanel after clicking Add new folder.")
    }

    var panelCommitted = false
    defer {
      if !panelCommitted {
        cancelOpenPanel(openPanel)
      }
    }

    guard let initialOkButton = findByIdentifier(GeminiAXConstants.okButtonIdentifier, in: openPanel) else {
      throw HelperError("PANEL_CHANGED", "File picker closed before activation.")
    }

    // Opening a system sheet/panel can transfer activation to the panel service.
    // Activate Gemini and raise this exact picker window (not the main chat window),
    // then wait for focus to settle and verify its identity before navigation.
    func matchesOpenPanel(_ window: AXUIElement) -> Bool {
      guard let button = findByIdentifier(GeminiAXConstants.okButtonIdentifier, in: window) else {
        return false
      }
      return CFEqual(button, initialOkButton) || CFEqual(openPanel, window)
    }

    activateApplication()
    _ = AXUIElementPerformAction(openPanel, kAXRaiseAction as CFString)

    let activePanel = AX.waitUntil(timeoutSeconds: 2.5, intervalSeconds: 0.1, probe: { () -> AXUIElement? in
      RunLoop.main.run(until: Date().addingTimeInterval(0.05))
      let isFrontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier == self.pid
      if !isFrontmost {
        self.activateApplication()
      }
      if let focusedRef = AX.copyAttribute(self.appElement, kAXFocusedWindowAttribute) {
        let focused = focusedRef as! AXUIElement
        if matchesOpenPanel(focused) {
          return isFrontmost ? focused : nil
        }
      }
      _ = AXUIElementPerformAction(openPanel, kAXRaiseAction as CFString)
      if isFrontmost,
         let win = try? self.mainWindow(),
         matchesOpenPanel(win) {
        return win
      }
      return nil
    })

    guard activePanel != nil else {
      let focusedWindow = AX.copyAttribute(appElement, kAXFocusedWindowAttribute).map { $0 as! AXUIElement }
      let sameWindow = focusedWindow.map { CFEqual(openPanel, $0) } ?? false
      let pickerPresent = findByIdentifier(GeminiAXConstants.okButtonIdentifier, in: openPanel).map {
        CFEqual($0, initialOkButton)
      } ?? false
      throw HelperError(
        "PANEL_CHANGED",
        "File picker changed while activating Gemini.",
        extra: [
          "active": app.isActive,
          "frontmost": NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
          "axFrontmost": AX.boolAttr(appElement, kAXFrontmostAttribute) == true,
          "sameWindow": sameWindow,
          "pickerPresent": pickerPresent,
          "windowCount": windows().count,
        ]
      )
    }

    // 2. Open Go-to-Folder sheet via Cmd+Shift+G with the Gemini picker in front if PathTextField isn't open
    var pathField = AX.findFirst(in: openPanel, predicate: {
      AX.identifier($0) == GeminiAXConstants.pathTextFieldIdentifier
    })
    if pathField == nil {
      // Open Go to Folder only after checking Gemini's file picker.
      guard AX.identifier(openPanel) != "GoToWindow" else {
        throw HelperError("PANEL_CHANGED", "Unexpected path sheet.")
      }
      Thread.sleep(forTimeInterval: 0.35)
      guard let ok = findByIdentifier("OKButton", in: openPanel) else {
        throw HelperError("PANEL_CHANGED", "File picker closed.")
      }
      try AX.panelKey(pid: pid, keyCode: 5, control: ok)
      pathField = AX.waitUntil(timeoutSeconds: 4.0, probe: { () -> AXUIElement? in
        if let focused = AX.copyAttribute(self.appElement, kAXFocusedUIElementAttribute) {
          let field = focused as! AXUIElement
          if AX.identifier(field) == GeminiAXConstants.pathTextFieldIdentifier { return field }
        }
        for w in self.windows() {
          if let hit = AX.findFirst(in: w, predicate: {
            AX.identifier($0) == GeminiAXConstants.pathTextFieldIdentifier
          }) {
            return hit
          }
        }
        return nil
      })
    }

    guard let field = pathField else {
      var owner: pid_t = 0
      if let ok = findByIdentifier("OKButton", in: openPanel) { AXUIElementGetPid(ok, &owner) }
      throw HelperError("PATH_TEXT_FIELD_NOT_FOUND", "Go to Folder did not open (separate picker: \(owner != pid), active: \(app.isActive)).")
    }

    // 3. Set absolute path directly via AXValue (no global typing)
    guard AX.setStringValue(field, canonicalTarget) else {
      throw HelperError("PATH_SET_FAILED", "Failed to set PathTextField AXValue.")
    }

    func findGoToWindow() -> AXUIElement? {
      if let focused = AX.copyAttribute(self.appElement, kAXFocusedWindowAttribute) {
        let w = focused as! AXUIElement
        if AX.identifier(w) == "GoToWindow" { return w }
      }
      return self.windows().first { AX.identifier($0) == "GoToWindow" }
    }

    func sheetClosed() -> Bool? {
      self.findByIdentifier(GeminiAXConstants.pathTextFieldIdentifier) == nil ? true : nil
    }

    // Some picker versions expose AXConfirm but leave the suggestion selected.
    // Wait for Go-to-Folder autocomplete and only open the selected suggestion
    // whose absolute path matches this task.
    let suggestionReady = AX.waitUntil(timeoutSeconds: 2.5, intervalSeconds: 0.1, probe: { () -> Bool? in
      guard AX.valueString(field) == canonicalTarget,
            AX.identifier(field) == GeminiAXConstants.pathTextFieldIdentifier,
            AX.boolAttr(field, kAXFocusedAttribute) == true,
            let sheet = findGoToWindow(),
            let row = AX.findFirst(in: sheet, predicate: {
              AX.role($0) == "AXRow" && AX.boolAttr($0, kAXSelectedAttribute) == true
            }),
            let list = AX.findFirst(in: row, predicate: {
              AX.identifier($0).hasPrefix("/") &&
                PathMatcher.pathsEquivalent(AX.identifier($0), canonicalTarget)
            }), AX.role(list) == "AXList" else {
        return nil
      }
      return true
    })

    // Never send Return to a different field or an unverified suggestion.
    guard AX.valueString(field) == canonicalTarget,
          AX.identifier(field) == GeminiAXConstants.pathTextFieldIdentifier,
          AX.boolAttr(field, kAXFocusedAttribute) == true else {
      throw HelperError("PATH_MISMATCH", "Path field changed before confirmation.")
    }
    guard suggestionReady == true else {
      throw HelperError("PANEL_CHANGED", "The selected suggestion does not match the reviewed directory.")
    }
    try AX.panelKey(pid: pid, keyCode: 36, control: field)
    guard AX.waitUntil(timeoutSeconds: 3, probe: sheetClosed) == true else {
      throw HelperError("PANEL_CHANGED", "Could not open the exact folder suggestion. Nothing shared.")
    }

    // 5. Verify `where` popup AND selected URL in NSOpenPanel before clicking OKButton
    var verified = verifyOpenPanelSelection(
      openPanel: openPanel,
      canonicalTarget: canonicalTarget,
      targetName: targetName
    )
    if !verified.ok {
      _ = AX.waitUntil(timeoutSeconds: 2.5, intervalSeconds: 0.1, probe: { () -> Bool? in
        let check = self.verifyOpenPanelSelection(
          openPanel: openPanel,
          canonicalTarget: canonicalTarget,
          targetName: targetName
        )
        verified = check
        return check.ok ? true : nil
      })
    }
    guard verified.ok else {
      throw HelperError(
        "FOLDER_SELECTION_MISMATCH",
        "Refusing to click OKButton: open panel selection did not match target workspace (\(verified.reason)).",
        extra: [
          "expectedPath": canonicalTarget,
          "observedWhere": verified.whereValue ?? "",
          "observedUrl": verified.selectedUrl ?? "",
        ]
      )
    }

    // 6. Click OKButton
    guard let okBtn = AX.findFirst(in: openPanel, predicate: {
      AX.identifier($0) == GeminiAXConstants.okButtonIdentifier
    }) else {
      throw HelperError("OK_BUTTON_NOT_FOUND", "Could not locate OKButton in NSOpenPanel.")
    }

    guard AX.press(okBtn) else {
      throw HelperError("OK_BUTTON_PRESS_FAILED", "Failed to press OKButton in NSOpenPanel.")
    }
    panelCommitted = true

    // Wait for open panel to dismiss
    _ = AX.waitUntil(timeoutSeconds: 4.0, probe: { () -> Bool? in
      let stillPresent = self.windows().contains { w in
        AX.findFirst(in: w, predicate: { AX.identifier($0) == GeminiAXConstants.okButtonIdentifier }) != nil
      }
      return stillPresent ? nil : true
    })
  }

  /// Closes a picker that appeared after this run stopped waiting for it. The
  /// run only opens one after checking that Gemini showed no other picker.
  private func closePicker(waitSeconds: TimeInterval) {
    let late = AX.waitUntil(timeoutSeconds: waitSeconds, probe: { () -> AXUIElement? in
      self.windows().first { self.findByIdentifier(GeminiAXConstants.okButtonIdentifier, in: $0) != nil }
    })
    if let panel = late { cancelOpenPanel(panel) }
  }

  private func cancelOpenPanel(_ openPanel: AXUIElement) {
    // If a Go-to-Folder sheet is open on top of the picker, dismiss it via AX first.
    for w in windows() where AX.identifier(w) == "GoToWindow" {
      if let cancel = AX.copyAttribute(w, kAXCancelButtonAttribute) {
        _ = AX.press(cancel as! AXUIElement)
      } else {
        _ = AXUIElementPerformAction(w, kAXCancelAction as CFString)
      }
      Thread.sleep(forTimeInterval: 0.1)
    }
    if let cancelBtn = AX.findFirst(in: openPanel, predicate: {
      AX.identifier($0) == GeminiAXConstants.cancelButtonIdentifier
    }) {
      _ = AX.press(cancelBtn)
      _ = AX.waitUntil(timeoutSeconds: 2.0, probe: { () -> Bool? in
        let stillPresent = self.windows().contains { w in
          AX.findFirst(in: w, predicate: { AX.identifier($0) == GeminiAXConstants.okButtonIdentifier }) != nil
        }
        return stillPresent ? nil : true
      })
    }
  }

  private func verifyOpenPanelSelection(
    openPanel: AXUIElement,
    canonicalTarget: String,
    targetName: String
  ) -> (ok: Bool, whereValue: String?, selectedUrl: String?, reason: String) {
    let location = findByIdentifier("where popup", in: openPanel)
    let name = location.map { AX.valueString($0) }
    let selected = AX.findAll(in: openPanel, predicate: { node in
      AX.boolAttr(node, kAXSelectedAttribute) == true
    }).compactMap { AX.urlAttr($0, kAXURLAttribute) }.filter { $0.isFileURL }
    let urls = Set(selected.map { PathMatcher.canonicalizePath($0.path) })
    let ok = name == targetName && urls == [canonicalTarget]
    return (ok, name, urls.first, ok ? "verified" : "location or selected URL mismatch")
  }

  // MARK: - Approval Dialog Inspection (Exact Folder Match Auto-Allow Only)

  func inspectAndHandleApprovalDialog(
    workspacePath: String,
    autoAllowFolder: Bool
  ) -> (found: Bool, autoApproved: Bool, approvedPath: String?, dialogText: String, reason: String) {
    for w in windows() {
      // Check sheets first, then dialog windows containing action-button-1
      let sheets = (AX.copyAttribute(w, "AXSheets") as? [AXUIElement]) ?? []
      let containers = sheets + [w]
      for container in containers {
        guard let allowBtn = AX.findFirst(in: container, predicate: {
          AX.identifier($0) == GeminiAXConstants.actionButton1Identifier
        }) else {
          continue
        }

        // Narrow text collection to the closest dialog/sheet container holding action-button-1
        let dialogRoot = findDialogContainer(for: allowBtn, fallback: container)
        let dialogText = AX.collectText(in: dialogRoot, maxChars: 8000)
        let match = PathMatcher.verifyExactFolderAccessDialog(
          dialogText: dialogText,
          expectedWorkspacePath: workspacePath
        )

        if autoAllowFolder && match.matched,
           ["action-button-2", "action-button-3"].contains(where: { id in
             findByIdentifier(id, in: dialogRoot).map { cancel in
               AX.allLabels(cancel).contains { ["取消", "Cancel"].contains($0) }
             } == true
           }),
           AX.allLabels(allowBtn).contains(where: PathMatcher.isAllowLabel),
           findByIdentifier("sidebar_toggle", in: dialogRoot) == nil {
          guard pressAllow(allowBtn, in: dialogRoot, text: dialogText, workspacePath: workspacePath) else {
            return (true, false, nil, dialogText, "folder_prompt_changed_or_press_failed")
          }
          return (true, true, match.matchedPath, dialogText, "auto_approved_exact_folder")
        }

        // Any non-folder dialog or mismatched path MUST pause for user approval
        return (true, false, nil, dialogText, match.reason)
      }
    }
    return (false, false, nil, "", "no_dialog")
  }

  /// Presses Allow in the prompt that was just matched, first in the background.
  /// Gemini ignores some presses there. Only if this same prompt is still open,
  /// show Gemini for a moment and press again.
  private func pressAllow(
    _ button: AXUIElement, in dialog: AXUIElement, text: String, workspacePath: String
  ) -> Bool {
    func owns(_ window: AXUIElement) -> Bool {
      findByIdentifier(GeminiAXConstants.actionButton1Identifier, in: window).map { CFEqual($0, button) } == true
    }
    func isOpen() -> Bool { windows().contains(where: owns) }
    func isUnchanged() -> Bool {
      isOpen()
        && URL(fileURLWithPath: workspacePath).resolvingSymlinksInPath().path == workspacePath
        && AX.collectText(in: dialog, maxChars: 8000) == text
        && AX.allLabels(button).contains(where: PathMatcher.isAllowLabel)
        && AX.boolAttr(button, kAXEnabledAttribute) == true
    }
    func pressAndClose() -> Bool {
      _ = AXUIElementPerformAction(button, kAXPressAction as CFString)
      return AX.waitUntil(timeoutSeconds: 1.5, probe: { isOpen() ? nil : true }) == true
    }
    guard isUnchanged() else { return false }
    if pressAndClose() { return true }

    activateApplication()
    defer { returnFocus() }
    let ready = AX.waitUntil(timeoutSeconds: 1.5, probe: { () -> Bool? in
      RunLoop.main.run(until: Date().addingTimeInterval(0.05))
      guard self.app.isActive, self.frontApp() == self.pid,
            let focused = AX.copyAttribute(self.appElement, kAXFocusedWindowAttribute),
            CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
      return owns(focused as! AXUIElement) ? true : nil
    })
    // The user may have answered it meanwhile. The caller checks the result.
    guard ready == true, isUnchanged() else { return false }
    return pressAndClose()
  }

  private func findDialogContainer(for button: AXUIElement, fallback: AXUIElement) -> AXUIElement {
    var current: AXUIElement? = button
    for _ in 0..<8 {
      guard let node = current else { break }
      let r = AX.role(node)
      let sr = AX.subrole(node)
      if r == kAXSheetRole as String
        || r == kAXPopoverRole as String
        || sr == kAXDialogSubrole as String
        || sr == kAXSystemDialogSubrole as String
      {
        return node
      }
      if let parent = AX.copyAttribute(node, kAXParentAttribute) {
        current = (parent as! AXUIElement)
      } else {
        break
      }
    }
    return fallback
  }

  // MARK: - Folder & Conversation Safety Checks

  /// Verifies that the workspace directory is attached in the current conversation.
  /// When `requireUnique` is true (before initial dispatch), ensures no extra folders are attached.
  func verifyAttachedWorkspace(
    in win: AXUIElement,
    workspacePath: String,
    requireUnique: Bool
  ) -> (ok: Bool, matchedCount: Int, observed: [String]) {
    let canonical = PathMatcher.canonicalizePath(
      URL(fileURLWithPath: workspacePath).resolvingSymlinksInPath().path
    )
    let targetName = (canonical as NSString).lastPathComponent
    let variants = PathMatcher.displayVariants(for: canonical)

    let buttons = AX.findAll(in: win, predicate: { AX.role($0) == kAXButtonRole as String })
    let matches = buttons.filter { button in
      [AX.title(button), AX.desc(button)].contains { $0 == targetName || variants.contains($0) }
    }
    let removeCount = buttons.filter { button in
      [AX.title(button), AX.desc(button)].contains { ["移除", "Remove"].contains($0) }
    }.count
    let ok = matches.count == 1 && (!requireUnique || removeCount <= 1)
    return (ok, matches.count, [])
  }

  func findInputBox(labels: [String], in win: AXUIElement) -> AXUIElement? {
    let textRoles: Set<String> = [kAXTextAreaRole as String, kAXTextFieldRole as String]
    if let exact = findByLabels(labels, roles: textRoles, in: win) {
      return exact
    }
    // Fallback: substring match on placeholder/description for localized variants
    let lowered = labels.map { $0.lowercased() }
    return AX.findFirst(in: win, predicate: { node in
      guard textRoles.contains(AX.role(node)) else { return false }
      let attrs = [AX.placeholder(node), AX.desc(node), AX.title(node)].map { $0.lowercased() }
      return attrs.contains { attr in
        lowered.contains { attr.contains($0) }
      }
    })
  }

  // MARK: - Subcommands

  func preflight() throws -> [String: Any] {
    let win = try mainWindow()
    let hasStop = findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) != nil
    let hasSend = findByIdentifier(GeminiAXConstants.sendButtonIdentifier, in: win) != nil
    return [
      "ok": true,
      "trusted": true,
      "appRunning": true,
      "bundleIdentifier": GeminiAXConstants.bundleIdentifier,
      "pid": pid,
      "frontmost": NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
      "active": app.isActive,
      "axFrontmost": AX.boolAttr(appElement, kAXFrontmostAttribute) == true,
      "filePicker": findByIdentifier("OKButton", in: win) != nil,
      "stopButtonVisible": hasStop,
      "sendButtonVisible": hasSend,
    ]
  }

  // Rule One: the MCP caller cannot attest to the account, data policy or
  // the actual user's intent. No tool parameter can answer this question.
  // The only exception is a decision that the user already made here for this
  // task or project. The task store checks it and passes `approved`.
  func reviewTransfer(_ request: TransferReview, approved: Bool) throws {
    let choice = approved ? "allowed" : try askReviewer(request)
    guard ["allowed", "always"].contains(choice) else {
      throw HelperError("USER_DECLINED", "Transfer not approved. Do not retry without a new user request.")
    }
    FileHandle.standardError.write(Data((choice == "always" ? "REVIEW_ALLOWED_ALWAYS\n" : "REVIEW_ALLOWED\n").utf8))
    watchdog.arm()
  }

  private func askReviewer(_ request: TransferReview) throws -> String {
    // Keep the modal's AppKit activation state out of the AX driver process.
    // Pass the same in-memory prompt to the reviewer and the task.
    let reviewer = Process()
    reviewer.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    reviewer.arguments = ["review-only"]
    let input = Pipe()
    let decision = Pipe()
    reviewer.standardInput = input
    reviewer.standardOutput = decision
    let bytes = try JSONEncoder().encode(request)
    try reviewer.run()
    try input.fileHandleForWriting.write(contentsOf: bytes)
    try input.fileHandleForWriting.close()
    reviewer.waitUntilExit()
    guard reviewer.terminationReason == .exit, reviewer.terminationStatus == 0 else { return "" }
    return String(decoding: decision.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
  }

  /// Gemini comes to the front for a moment when it receives a folder. Do not
  /// let that happen in the middle of a word.
  private func waitForTypingPause() {
    _ = AX.waitUntil(timeoutSeconds: 20, intervalSeconds: 0.25, probe: { () -> Bool? in
      CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown) > 1.5 ? true : nil
    })
  }

  /// Shows a dialog for as long as the process that asked is alive.
  private static func ask(_ content: ReviewContent) -> ReviewPanel.Choice {
    NSApplication.shared.setActivationPolicy(.accessory)
    let parent = getppid()
    return ReviewPanel(content).ask(whileNeeded: { parent != 1 && getppid() == parent })
  }

  static func reviewRepository(source: String, client: String) -> String {
    switch ask(.inspection(source: source, client: client)) {
    case .once: return "once"
    case .always: return "always"
    case .deny: return "deny"
    }
  }

  static func reviewSnapshot(source: String, sha: String, jwt: String, credentials: String, files: String) -> Bool {
    ask(.credentials(source: source, sha: sha, jwt: jwt, others: credentials, files: files)) == .once
  }

  static func reviewArchive(taskID: String, reason: String) -> Bool {
    ask(.archive(taskID: taskID, reason: reason)) == .once
  }

  static func showReview(_ request: TransferReview) throws {
    let answer = ask(.transfer(request))
    guard answer != .deny else { throw HelperError("USER_DECLINED", "Transfer declined.") }
    let always = request.offerProject && answer == .always
    FileHandle.standardOutput.write(Data((always ? "always" : "allowed").utf8))
  }

  func matchesTask(_ window: AXUIElement, id: String, path: String, route: String? = nil) -> Bool {
    guard verifyAttachedWorkspace(in: window, workspacePath: path, requireUnique: true).ok else { return false }
    // Reading the sidebar is cheaper than reading a long conversation.
    if let bound = route, TransferPolicy.identifiesTask(
      folderMatched: true, markerVisible: false, boundRoute: bound, visibleRoute: visibleRoute(window)) { return true }
    return TransferPolicy.identifiesTask(
      folderMatched: true, markerVisible: AX.collectText(in: window, maxChars: 128000).contains("[GEMINI-TASK:\(id)]"),
      boundRoute: nil, visibleRoute: nil)
  }

  /// A dialog can take focus from the conversation it belongs to, so look at
  /// every Gemini window and not only at the focused one.
  func taskWindow(id: String, path: String, route: String?) -> AXUIElement? {
    windows().first { matchesTask($0, id: id, path: path, route: route) }
  }

  // Never select a chat by its generated title. Resolve the visible verified
  // chat once, then remember only its opaque sidebar button identifier.
  func sidebarButtons(_ window: AXUIElement) -> [AXUIElement] {
    var sidebarRoot: AXUIElement?
    var findStack = [window]
    var findBudget = 800
    while let node = findStack.popLast(), findBudget > 0 {
      findBudget -= 1
      if AX.isSidebar(node) {
        sidebarRoot = node
        break
      }
      findStack.append(contentsOf: AX.children(node).reversed())
    }

    var buttons: [AXUIElement] = []
    var stack = [sidebarRoot ?? window]
    var budget = sidebarRoot != nil ? 2400 : 3000
    while let node = stack.popLast(), budget > 0 {
      budget -= 1
      if AX.role(node) == "AXButton" && AX.identifier(node).hasPrefix("sidebar.conversation.c_") {
        buttons.append(node)
      } else {
        stack.append(contentsOf: AX.children(node).reversed())
      }
    }
    return buttons
  }

  func visibleRoute(_ window: AXUIElement) -> String? {
    let title = AX.title(window)
    guard !title.isEmpty else { return nil }
    let matches = sidebarButtons(window).filter { button in
      [AX.desc(button), AX.title(button), AX.valueString(button)].contains { text in
        guard !text.isEmpty else { return false }
        let name = text.hasPrefix("“") ? String(text.dropFirst().prefix { $0 != "”" }) : text
        return !name.isEmpty && (title == name || title == "Gemini - " + name)
      }
    }
    return matches.count == 1 ? AX.identifier(matches[0]) : nil
  }

  func ensureClear(_ window: AXUIElement) throws {
    guard findByIdentifier("action-button-1") == nil,
          findByIdentifier("OKButton") == nil,
          findByIdentifier("send_button", in: window) == nil else {
      throw HelperError("UI_BUSY", "A dialog or draft is visible. Leave it undisturbed.")
    }
    let labels = GeminiAXConstants.feedbackInputLabels + GeminiAXConstants.assignInputLabels + ["问问 Gemini","Ask Gemini"]
    if let box = findInputBox(labels: labels, in: window), !AX.valueString(box).isEmpty {
      throw HelperError("INPUT_NOT_EMPTY", "A draft is present. Do not switch conversations.")
    }
  }

  /// Gemini closes its own panels with a short animation. Give a leftover
  /// dialog or draft a moment to go away before reporting it.
  func waitUntilClear(_ window: AXUIElement, seconds: TimeInterval = 12) throws {
    let clear = AX.waitUntil(timeoutSeconds: seconds, intervalSeconds: 0.4, probe: { () -> Bool? in
      RunLoop.main.run(until: Date().addingTimeInterval(0.05))
      return (try? self.ensureClear(window)) != nil ? true : nil
    })
    if clear != true { try ensureClear(window) }
  }

  func taskRoute(_ window: AXUIElement, id: String, path: String) -> String {
    guard let key = visibleRoute(window),
          let current = try? mainWindow(),
          CFEqual(current, window),
          matchesTask(current, id: id, path: path) else { return "" }
    return key
  }

  struct PeerCandidate {
    let taskId: String
    let workspacePath: String
    let active: Bool
    let route: String?
  }

  func parsePeers(_ options: [String:String], excluding taskId: String) -> [PeerCandidate] {
    if let raw = options["peers-json"],
       let data = raw.data(using: .utf8),
       let items = try? JSONSerialization.jsonObject(with: data) as? [[String:Any]] {
      return items.compactMap { item in
        guard let id = item["taskId"] as? String, !id.isEmpty, id != taskId,
              let ws = item["workspacePath"] as? String, !ws.isEmpty else { return nil }
        return PeerCandidate(taskId: id, workspacePath: ws, active: item["active"] as? Bool ?? false,
                             route: item["route"] as? String)
      }
    }
    if let peer = options["peer-id"], !peer.isEmpty, peer != taskId,
       let other = options["peer-workspace"], !other.isEmpty {
      return [PeerCandidate(taskId: peer, workspacePath: other, active: options["managed-peer"] == "true", route: nil)]
    }
    return []
  }

  func matchingPeer(_ window: AXUIElement, excluding taskId: String, options: [String:String]) -> PeerCandidate? {
    let candidates = parsePeers(options, excluding: taskId)
    guard !candidates.isEmpty else { return nil }
    let buttons = AX.findAll(in: window, predicate: { AX.role($0) == kAXButtonRole as String })
    let buttonLabels = buttons.map { [AX.title($0), AX.desc($0)] }
    let removeCount = buttonLabels.filter { labels in
      labels.contains { ["移除", "Remove"].contains($0) }
    }.count
    guard removeCount <= 1 else { return nil }
    var cachedTranscript: String?
    let shownRoute = visibleRoute(window)
    for candidate in candidates {
      let canonical = PathMatcher.canonicalizePath(
        URL(fileURLWithPath: candidate.workspacePath).resolvingSymlinksInPath().path
      )
      let targetName = (canonical as NSString).lastPathComponent
      let variants = PathMatcher.displayVariants(for: canonical)
      let matches = buttonLabels.filter { labels in
        labels.contains { $0 == targetName || variants.contains($0) }
      }
      guard matches.count == 1 else { continue }
      if TransferPolicy.identifiesTask(folderMatched: true, markerVisible: false,
                                       boundRoute: candidate.route, visibleRoute: shownRoute) { return candidate }
      if cachedTranscript == nil {
        cachedTranscript = AX.collectText(in: window, maxChars: 128000)
      }
      if cachedTranscript!.contains("[GEMINI-TASK:\(candidate.taskId)]") {
        return candidate
      }
    }
    return nil
  }

  func focus(taskId: String, workspace: String, options: [String:String], reviewed: Bool = false) throws -> [String:Any] {
    let window = try mainWindow()
    if matchesTask(window, id: taskId, path: workspace, route: options["route"]) { return ["ok":true] }
    if reviewed { try waitUntilClear(window) } else { try ensureClear(window) }
    guard let key = options["route"], key.hasPrefix("sidebar.conversation.c_") else {
      throw HelperError("FOCUS_REQUIRED","No verified route for the original conversation.")
    }
    let matchedPeer = matchingPeer(window, excluding: taskId, options: options)
    let leavingPeer = matchedPeer != nil
    let peerKey = leavingPeer ? (visibleRoute(window) ?? "") : ""
    let peerTaskId = matchedPeer?.taskId ?? ""
    func managed() -> Bool {
      guard let matched = matchedPeer else { return false }
      return matchesTask(window, id: matched.taskId, path: matched.workspacePath, route: matched.route)
    }
    // Leave an idle, unrelated chat only for a reviewed message, or while the
    // user works in another app. Never switch away from a draft or busy chat.
    let userIsReading = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    let labels = GeminiAXConstants.feedbackInputLabels + GeminiAXConstants.assignInputLabels + ["问问 Gemini","Ask Gemini"]
    func safeIdle() -> Bool {
      guard findByIdentifier("stop_button",in:window) == nil else { return false }
      if reviewed || !userIsReading {
        return findInputBox(labels:labels,in:window).map { AX.valueString($0).isEmpty } == true
      }
      // A fresh Task composer must have no conversation, draft or attachment.
      let freshTitles: Set<String> = ["Gemini", "Gemini - 新对话", "Gemini - New chat", "Gemini - New conversation"]
      guard freshTitles.contains(AX.title(window)), visibleRoute(window) == nil,
            let input = findByLabels(GeminiAXConstants.assignInputLabels,
              roles:[kAXTextAreaRole as String,kAXTextFieldRole as String],in:window),
            AX.valueString(input).isEmpty else { return false }
      return findByLabels(["移除","Remove"],roles:[kAXButtonRole as String],in:window) == nil
    }
    guard leavingPeer || safeIdle() else {
      throw HelperError("FOCUS_REQUIRED","Leave unrelated work undisturbed.")
    }
    let targets = sidebarButtons(window).filter { AX.identifier($0) == key }
    guard targets.count == 1, key != peerKey,
          CFEqual(try mainWindow(),window),
          (leavingPeer ? managed() : safeIdle()) else {
      throw HelperError("FOCUS_REQUIRED", "Cannot uniquely identify the requested conversation.")
    }
    try ensureClear(window)
    // Gemini can replace its window and report AX timeout after a successful
    // press. Never press twice. Trust only the new window's marker and folder.
    _ = AXUIElementPerformAction(targets[0], kAXPressAction as CFString)
    guard AX.waitUntil(timeoutSeconds: 15, probe: { () -> Bool? in
      RunLoop.main.run(until: Date().addingTimeInterval(0.1))
      guard let current = try? self.mainWindow() else { return nil }
      return self.matchesTask(current,id:taskId,path:workspace,route:key) ? true : nil
    }) == true else {
      throw HelperError("CONVERSATION_MISMATCH","Verify the original task marker and checkout. No text sent.")
    }
    return ["ok":true, "peerKey":peerKey, "peerTaskId":peerTaskId]
  }

  /// Opens a new conversation. Returns the managed task that was visible, if
  /// any, with the sidebar button that leads back to it.
  private func openNewConversation(taskId: String, options: [String:String]) throws -> (key: String, taskId: String) {
    let win = try workingWindow()
    try waitUntilClear(win)
    let peer = matchingPeer(win, excluding: taskId, options: options)
    let running = findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) != nil
    // Gemini names a new chat a few seconds after its first message. Without
    // that name there is no way back to the running task, so wait for it.
    let known = peer?.route ?? ""
    let needsRoute = running && peer?.active == true && known.isEmpty
    let peerKey = peer == nil ? "" : AX.waitUntil(timeoutSeconds: needsRoute ? 10 : 0, intervalSeconds: 0.5, probe: {
      self.visibleRoute(win)
    }) ?? ""
    guard !running || (peer?.active == true && !(peerKey + known).isEmpty) else {
      throw HelperError("GEMINI_BUSY", "The visible conversation is running. Leave it undisturbed.")
    }
    guard let button = findByLabels(
      GeminiAXConstants.newConversationLabels,
      roles: [kAXButtonRole as String, kAXMenuItemRole as String],
      in: win
    ) else {
      throw HelperError("NEW_CONVERSATION_BUTTON_NOT_FOUND", "Could not find New conversation button (发起新对话).")
    }
    try ensureClear(win)
    guard AX.press(button) else {
      throw HelperError("NEW_CONVERSATION_PRESS_FAILED", "Failed to press New conversation button.")
    }
    Thread.sleep(forTimeInterval: 0.35)
    return (peerKey, peer?.taskId ?? "")
  }

  /// Gemini can replace its window when a conversation opens. Look the window
  /// up again instead of using one from before the press.
  private func taskComposer() throws -> AXUIElement {
    let found = AX.waitUntil(timeoutSeconds: 5.0, probe: { () -> (AXUIElement, AXUIElement)? in
      guard let win = try? self.mainWindow(),
            let mode = self.findByIdentifier(GeminiAXConstants.assignModeIdentifier, in: win) else { return nil }
      return (win, mode)
    })
    guard let (win, assignMode) = found else {
      throw HelperError("ASSIGN_MODE_NOT_FOUND", "Could not find Assign mode control (chat-input-mode-assign).")
    }
    if AX.boolAttr(assignMode, kAXSelectedAttribute) != true
      || findInputBox(labels: GeminiAXConstants.assignInputLabels, in: win) == nil
    {
      _ = AX.press(assignMode)
      Thread.sleep(forTimeInterval: 0.25)
    }
    return win
  }

  /// True only for a new, unsent task without text.
  private func isBlankComposer(_ win: AXUIElement) -> Bool {
    guard findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) == nil,
          findByIdentifier(GeminiAXConstants.sendButtonIdentifier, in: win) == nil,
          visibleRoute(win) == nil,
          let input = findInputBox(labels: GeminiAXConstants.assignInputLabels, in: win) else { return false }
    return AX.valueString(input).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  /// Gemini may attach the last used folder to a fresh task, which replaces the
  /// Folder button. Remove it only in a verified blank composer.
  private func folderButton(in win: AXUIElement) throws -> AXUIElement {
    func find() -> AXUIElement? {
      findByLabels(
        GeminiAXConstants.folderButtonLabels,
        roles: [kAXButtonRole as String, kAXMenuButtonRole as String, kAXPopUpButtonRole as String],
        in: win
      )
    }
    if let button = AX.waitUntil(timeoutSeconds: 1.5, probe: find) { return button }
    for _ in 0..<2 {
      guard isBlankComposer(win), let remove = AX.findFirst(in: win, predicate: { node in
        AX.role(node) == kAXButtonRole as String
          && [AX.title(node), AX.desc(node)].contains { ["移除", "Remove"].contains($0) }
      }), AX.press(remove) else { break }
      Thread.sleep(forTimeInterval: 0.25)
      if let button = AX.waitUntil(timeoutSeconds: 2.0, probe: find) { return button }
    }
    guard let button = AX.waitUntil(timeoutSeconds: 2.5, probe: find) else {
      throw HelperError("FOLDER_BUTTON_NOT_FOUND", "Could not find Folder button (文件夹).")
    }
    return button
  }

  private func openFolderPicker(in win: AXUIElement) throws {
    let button = try folderButton(in: win)
    // The folder menu disappears if focus moves to another app. Reopen
    // only while the same empty task composer is still present.
    func menuItem() -> AXUIElement? {
      let labels = GeminiAXConstants.addNewFolderLabels
      let roles: Set<String> = [kAXButtonRole as String, kAXMenuItemRole as String, "AXMenuItem"]
      return findByLabels(labels, roles: roles, in: button) ?? findByLabels(labels, roles: roles)
    }
    var item: AXUIElement?
    for attempt in 0..<2 where item == nil {
      if attempt > 0 {
        guard let input = findInputBox(labels: GeminiAXConstants.assignInputLabels, in: win),
              AX.valueString(input).isEmpty else { break }
        _ = try activateWindow()
      }
      guard AX.press(button) else { throw HelperError("FOLDER_PRESS_FAILED","Could not open folder menu.") }
      Thread.sleep(forTimeInterval: 0.2)
      item = AX.waitUntil(timeoutSeconds: 3.0, probe: { menuItem() })
    }
    guard let addFolder = item else {
      throw HelperError("ADD_FOLDER_ITEM_NOT_FOUND", "Keep Gemini in front while opening the folder menu.")
    }
    guard AX.press(addFolder) else {
      throw HelperError("ADD_FOLDER_PRESS_FAILED", "Failed to press Add new folder menu item.")
    }
  }

  /// Adds the checkout to a new task. Gemini accepts a folder from outside, as
  /// from Finder, so the file picker is needed only if it does not react.
  private func attachFolder(_ workspacePath: String) throws -> AXUIElement {
    do {
      let win = try taskComposer()
      _ = try folderButton(in: win)
      if try offerFolder(workspacePath, in: win) { return win }
    } catch let error as HelperError where TransferPolicy.isRetryable(error.code) {
      // The picker repeats this step and reports the error if it stays.
    }
    watchdog.arm()
    return try pickFolder(workspacePath)
  }

  /// Gives the checkout to Gemini and brings the user's app back at once.
  /// Returns false when Gemini shows neither its folder prompt nor the folder.
  private func offerFolder(_ workspacePath: String, in win: AXUIElement) throws -> Bool {
    guard let application = app.bundleURL, !app.isTerminated else { return false }
    waitForTypingPause()
    watchdog.arm()
    try requireBlankComposer(win)
    // The user may have gone to Gemini since the start. Do not take them back.
    if !broughtForward {
      let front = frontApp()
      if front == pid { focusPolicy = FocusReturnPolicy(gemini: pid, frontmost: nil) } else { focusPolicy.note(front) }
    }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = false
    configuration.addsToRecentItems = false
    configuration.createsNewApplicationInstance = false
    let refused = DispatchSemaphore(value: 0)
    NSWorkspace.shared.open(
      [URL(fileURLWithPath: workspacePath, isDirectory: true)],
      withApplicationAt: application, configuration: configuration
    ) { _, error in
      if error != nil { refused.signal() }
    }
    // Gemini can come to the front several times within about two seconds.
    // Reading the window takes longer than bringing the user's app back.
    let start = Date()
    var nextLook = start.addingTimeInterval(0.6)
    var arrived = false
    folderTargetIsNew = true
    while Date().timeIntervalSince(start) < (arrived ? 2.5 : 8), refused.wait(timeout: .now()) == .timedOut {
      RunLoop.main.run(until: Date().addingTimeInterval(0.05))
      keepUserInFront()
      guard !arrived, Date() >= nextLook else { continue }
      arrived = findByIdentifier(GeminiAXConstants.actionButton1Identifier) != nil
        || verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true).ok
      // The prompt blocks the page behind it, so the last look before it counts.
      if !arrived { folderTargetIsNew = isBlankComposer(win) }
      nextLook = Date().addingTimeInterval(0.3)
    }
    if frontApp() == pid, focusPolicy.userApp != nil, !focusPolicy.gaveUp { broughtForward = true }
    return arrived
  }

  /// A folder must never go to a conversation that the user opened meanwhile.
  private func requireBlankComposer(_ win: AXUIElement) throws {
    guard AX.waitUntil(timeoutSeconds: 2, probe: { self.isBlankComposer(win) ? true : nil }) == true else {
      throw HelperError("UI_BUSY", "The new task page changed before the folder was added. Nothing was sent.")
    }
  }

  /// Picks the exact checkout in Gemini's file picker. This needs Gemini in
  /// front. Another app taking focus can break any of these steps, so repeat
  /// them in the same approved transfer while the composer is blank.
  private func pickFolder(_ workspacePath: String, attempts: Int = 3) throws -> AXUIElement {
    _ = try activateWindow()
    var attempt = 1
    while true {
      let win = try taskComposer()
      try requireBlankComposer(win)
      do {
        try openFolderPicker(in: win)
        try selectFolderInOpenPanel(workspacePath: workspacePath)
        return win
      } catch let error as HelperError {
        closePicker(waitSeconds: error.code == "OPEN_PANEL_NOT_FOUND" ? 4 : 0.5)
        guard attempt < attempts, TransferPolicy.isRetryable(error.code),
              let current = try? activateWindow(), isBlankComposer(current) else { throw error }
        attempt += 1
        watchdog.arm()
      }
    }
  }

  /// Answers Gemini's own folder prompt, or waits for the user to answer it.
  /// Returns true if this run pressed Allow.
  private func settleFolderPrompt(
    in win: AXUIElement, workspacePath: String, autoAllowFolder: Bool
  ) throws -> Bool {
    func attached() -> Bool? {
      verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true).ok ? true : nil
    }
    _ = AX.waitUntil(timeoutSeconds: 4, probe: { () -> Bool? in
      RunLoop.main.run(until: Date().addingTimeInterval(0.08))
      if self.findByIdentifier(GeminiAXConstants.actionButton1Identifier) != nil { return true }
      return attached()
    })
    // The folder goes to the page behind the prompt. Leave the prompt to the
    // user if that is no longer the new task.
    let prompt = inspectAndHandleApprovalDialog(
      workspacePath: workspacePath, autoAllowFolder: autoAllowFolder && folderTargetIsNew)
    guard prompt.found, !prompt.autoApproved else { return prompt.autoApproved }
    // A press can take effect late, or the user was faster.
    if AX.waitUntil(timeoutSeconds: 1, probe: attached) == true { return false }

    // Keep this exact reviewed request in memory. Do not click an
    // ambiguous dialog, start a new task or infer consent from dismissal.
    watchdog.pause()
    activateApplication()
    FileHandle.standardError.write(Data("REVIEW_FOLDER\n".utf8))
    guard AX.waitUntil(timeoutSeconds: 600, intervalSeconds: 0.7, probe: {
      RunLoop.main.run(until: Date().addingTimeInterval(0.05))
      return self.findByIdentifier(GeminiAXConstants.actionButton1Identifier) == nil ? true : nil
    }) == true else {
      throw HelperError("FOLDER_APPROVAL_REQUIRED", "Folder review expired. Nothing sent.")
    }
    watchdog.arm()
    FileHandle.standardError.write(Data("REVIEW_CLOSED\n".utf8))
    guard AX.waitUntil(timeoutSeconds: 4, probe: attached) == true else {
      throw HelperError("USER_DECLINED", "Reviewed folder was not attached. Nothing sent.")
    }
    return false
  }

  /// Writes the reviewed text and presses Send without any keystroke. Gemini
  /// stays in the background unless it ignores one of these steps there.
  private func send(
    _ text: String, through input: AXUIElement, in win: AXUIElement,
    setFailure: String, isSameTask: () throws -> Bool
  ) throws {
    guard AX.valueString(input).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw HelperError("INPUT_NOT_EMPTY", "Refusing to overwrite a draft in the input box.")
    }
    func holdsText() -> Bool { AX.stringAttr(input, kAXValueAttribute) == text }
    func isUnsent() -> Bool {
      holdsText() && findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) == nil
    }
    func button(_ seconds: TimeInterval) -> AXUIElement? {
      AX.waitUntil(timeoutSeconds: seconds, probe: {
        self.findByIdentifier(GeminiAXConstants.sendButtonIdentifier, in: win)
      })
    }

    watchdog.beginSending()
    guard AX.setStringValue(input, text) else {
      throw HelperError(setFailure, "Failed to write the text via AXValue.")
    }
    Thread.sleep(forTimeInterval: 0.15)
    var found = button(2)
    if found == nil, frontApp() != pid {
      activateApplication()
      found = button(3)
    }
    guard let sendButton = found else {
      throw HelperError("SEND_BUTTON_NOT_FOUND", "Could not locate send_button.")
    }
    guard holdsText(), try isSameTask() else {
      throw HelperError("SEND_BUTTON_PRESS_FAILED", "The conversation changed before sending.")
    }
    // Only this action: trying a second one after an error could send twice.
    func press(_ button: AXUIElement) -> Bool {
      AXUIElementPerformAction(button, kAXPressAction as CFString) == .success
    }
    var pressed = press(sendButton)
    // Gemini can report an error for a press that worked. Press again only if
    // the same text is still waiting in the same task after a while.
    if !pressed, frontApp() != pid, AX.waitUntil(timeoutSeconds: 2, probe: { isUnsent() ? nil : true }) == nil {
      activateApplication()
      if let again = button(2), isUnsent(), try isSameTask() { pressed = press(again) }
    }
    guard pressed else {
      throw HelperError("SEND_BUTTON_PRESS_FAILED", "Failed to press send_button.")
    }
    watchdog.pause()
    guard AX.waitUntil(timeoutSeconds: 4, probe: { isUnsent() ? nil : true }) == true else {
      throw HelperError("SEND_NOT_CONFIRMED", "Send was pressed, but the text is still in Gemini's input box.")
    }
  }

  func dispatch(
    taskId: String,
    workspacePath: String,
    promptText: String,
    autoAllowFolder: Bool,
    options: [String:String]
  ) throws -> [String: Any] {
    let (peerKey, peerTaskId) = try openNewConversation(taskId: taskId, options: options)
    let win = try attachFolder(workspacePath)
    let autoApprovedFolder = try settleFolderPrompt(
      in: win, workspacePath: workspacePath, autoAllowFolder: autoAllowFolder)
    guard AX.waitUntil(timeoutSeconds: 5, probe: {
      self.verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true).ok ? true : nil
    }) == true else {
      throw HelperError(
        "WORKSPACE_VERIFICATION_FAILED",
        "Refusing to send: could not confirm unique attached workspace folder."
      )
    }
    guard let inputBox = AX.waitUntil(timeoutSeconds: 4.0, probe: {
      self.findInputBox(labels: GeminiAXConstants.assignInputLabels, in: win)
    }) else {
      throw HelperError("ASSIGN_INPUT_NOT_FOUND", "Could not locate Assign task input box (分配任务).")
    }
    try send(promptText, through: inputBox, in: win, setFailure: "PROMPT_SET_FAILED") {
      self.verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true).ok
    }

    // Brief wait to observe stop_button
    let stopObserved = AX.waitUntil(timeoutSeconds: 2.0, probe: {
      self.findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) != nil ? true : nil
    }) ?? false

    // Best effort only. A delayed title must not invalidate a sent task.
    let route = AX.waitUntil(timeoutSeconds: 1.5, intervalSeconds: 0.25, probe: { () -> String? in
      guard let current = try? self.mainWindow(), CFEqual(current,win) else { return nil }
      let key = self.taskRoute(current,id:taskId,path:workspacePath)
      return key.isEmpty ? nil : key
    }) ?? ""

    return [
      "ok": true,
      "state": "running",
      "taskId": taskId,
      "autoApprovedFolder": autoApprovedFolder,
      "stopButtonVisible": stopObserved,
      "route": route,
      "peerKey": peerKey,
      "peerTaskId": peerTaskId,
      "folderMatched": true,
    ]
  }

  func poll(
    taskId: String,
    workspacePath: String,
    route: String?,
    captureRoute: Bool,
    includeReply: Bool
  ) throws -> [String: Any] {
    guard let win = taskWindow(id: taskId, path: workspacePath, route: route) else {
      // A dialog cannot safely be attributed to a background task. Report only
      // that one is open, so the user can be asked to look at it.
      let dialog = findByIdentifier(GeminiAXConstants.actionButton1Identifier) != nil
      if windows().isEmpty { _ = try mainWindow() }
      throw HelperError("CONVERSATION_MISMATCH", "Another task is visible.", extra: ["dialogVisible": dialog])
    }
    // Check approval dialogs first. Polling never answers one.
    let approval = inspectAndHandleApprovalDialog(workspacePath: workspacePath, autoAllowFolder: false)
    if approval.found {
      return [
        "ok": true, "state": "awaiting_approval", "autoApprovedFolder": false,
        "conversationMatched": true, "folderMatched": true,
        "approval": ["reason": approval.reason],
      ]
    }

    let stopVisible = findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) != nil
    let feedbackBoxVisible = findInputBox(labels: GeminiAXConstants.feedbackInputLabels, in: win) != nil
    let lines = AX.collectText(in: win, maxChars: 64000, fromEnd: true).components(separatedBy: .newlines)
    let isReceipt = { (line: String) in line.contains("GEMINI_TASK_RECEIPT:") }
    var result: [String: Any] = [
      "ok": true,
      "state": !stopVisible && feedbackBoxVisible ? "idle" : "running",
      "autoApprovedFolder": false,
      "stopButtonVisible": stopVisible,
      "feedbackBoxVisible": feedbackBoxVisible,
      "route": captureRoute ? taskRoute(win, id: taskId, path: workspacePath) : "",
      "conversationMatched": true,
      "folderMatched": true,
      "transcriptText": lines.filter(isReceipt).suffix(4).joined(separator: "\n"),
    ]
    if includeReply {
      // The end of this conversation only, without the input box.
      let labels = Set(GeminiAXConstants.feedbackInputLabels)
      let text = lines.filter { !isReceipt($0) && !labels.contains($0) }.joined(separator: "\n")
      result["replyTail"] = String(text.suffix(4000))
    }
    return result
  }

  func feedback(
    taskId: String,
    workspacePath: String,
    promptText: String,
    options: [String:String]
  ) throws -> [String: Any] {
    _ = try workingWindow()
    let navigation = try focus(taskId:taskId,workspace:workspacePath,options:options,reviewed:true)
    let win = try mainWindow()

    // Strict verification: the folder must match, and so must the marker or the bound route.
    guard matchesTask(win, id: taskId, path: workspacePath, route: options["route"]) else {
      throw HelperError(
        "CONVERSATION_MISMATCH",
        "Refusing to send feedback: the active Gemini conversation is not this task with its workspace folder."
      )
    }

    if findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) != nil {
      throw HelperError("TASK_STILL_RUNNING", "Task is currently running (stop_button is visible).")
    }

    guard let feedbackBox = findInputBox(labels: GeminiAXConstants.feedbackInputLabels, in: win) else {
      throw HelperError(
        "FEEDBACK_INPUT_NOT_FOUND",
        "Could not locate feedback input box (接下来做什么？)."
      )
    }

    try send(promptText, through: feedbackBox, in: win, setFailure: "FEEDBACK_SET_FAILED") {
      CFEqual(try self.mainWindow(), win)
        && self.matchesTask(win, id: taskId, path: workspacePath, route: options["route"])
    }

    return [
      "ok": true,
      "state": "running",
      "taskId": taskId,
      "peerKey": navigation["peerKey"] as? String ?? "",
      "peerTaskId": navigation["peerTaskId"] as? String ?? "",
      "conversationMatched": true,
      "folderMatched": true,
    ]
  }

  func cancel(taskId: String, workspacePath: String, route: String?) throws -> [String: Any] {
    guard let win = taskWindow(id: taskId, path: workspacePath, route: route) else {
      return [
        "ok": true,
        "stopped": false,
        "reason": "conversation_mismatch_not_touched",
      ]
    }

    guard let stopBtn = findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) else {
      return [
        "ok": true,
        "stopped": false,
        "reason": "stop_button_not_visible",
      ]
    }

    let pressed = AX.press(stopBtn) && AX.waitUntil(timeoutSeconds: 4, probe: {
      self.findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) == nil &&
        self.findInputBox(labels: GeminiAXConstants.feedbackInputLabels, in: win) != nil &&
        self.verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true).ok ? true : nil
    }) == true
    return [
      "ok": true,
      "stopped": pressed,
    ]
  }
}

// MARK: - CLI Argument Parsing & Entrypoint

struct CLIArgs {
  let subcommand: String
  let options: [String: String]

  static func parse(_ argv: [String]) throws -> CLIArgs {
    guard argv.count >= 2 else {
      throw HelperError(
        "INVALID_ARGS",
        "Usage: gemini-ax-helper <preflight|dispatch|poll|feedback|cancel> [--flag value ...]"
      )
    }
    let subcommand = argv[1]
    var options: [String: String] = [:]
    var i = 2
    while i < argv.count {
      let arg = argv[i]
      if arg.hasPrefix("--") {
        let key = String(arg.dropFirst(2))
        if i + 1 < argv.count && !argv[i + 1].hasPrefix("--") {
          options[key] = argv[i + 1]
          i += 2
        } else {
          options[key] = "true"
          i += 1
        }
      } else {
        i += 1
      }
    }
    return CLIArgs(subcommand: subcommand, options: options)
  }

  func require(_ key: String) throws -> String {
    guard let val = options[key], !val.isEmpty else {
      throw HelperError("MISSING_OPTION", "Missing required option: --\(key)")
    }
    return val
  }

  func bool(_ key: String, default defaultValue: Bool) -> Bool {
    guard let raw = options[key]?.lowercased() else { return defaultValue }
    return raw == "true" || raw == "1" || raw == "yes"
  }
}

#if !TEST_APPROVAL
@main
enum GeminiAXHelperMain {
  static func main() {
    do {
      let args = try CLIArgs.parse(CommandLine.arguments)
      // The OS releases this lock on helper exit, even if its MCP parent dies.
      // Hold it through the approval dialog and each mutating desktop operation.
      if ["dispatch","focus","feedback","cancel","review-archive","review-snapshot","review-repository"].contains(args.subcommand) {
        let guardFile = FileManager.default.homeDirectoryForCurrentUser
          .appendingPathComponent(".gemini-app-mcp-ui.guard")
        // Another client's transfer usually ends within seconds. Commands with a
        // short overall limit wait less.
        let seconds: TimeInterval = ["focus","cancel"].contains(args.subcommand) ? 8 : 60
        let held = AX.waitUntil(timeoutSeconds: seconds, intervalSeconds: 0.25, probe: { () -> Int32? in
          let file = open(guardFile.path, O_CREAT | O_RDWR | O_NOFOLLOW | O_EXLOCK | O_NONBLOCK | O_CLOEXEC, 0o600)
          return file >= 0 ? file : nil
        })
        guard held != nil else {
          throw HelperError("UI_BUSY","Another Gemini UI operation is still active.")
        }
      }
      if args.subcommand == "review-repository" {
        let choice = try GeminiAXController.reviewRepository(
          source: args.require("source-repo"), client: args.require("client"))
        emitJSON(["ok":true, "decision":choice])
        exit(0)
      }
      if args.subcommand == "review-snapshot" {
        let allowed = try GeminiAXController.reviewSnapshot(
          source: args.require("source-repo"), sha: args.require("sha"),
          jwt: args.require("jwt"), credentials: args.require("credentials"),
          files: args.require("files"))
        emitJSON(["ok":true, "approved":allowed])
        exit(0)
      }
      if args.subcommand == "review-archive" {
        let approved = try GeminiAXController.reviewArchive(
          taskID: args.require("task-id"), reason: args.require("reason"))
        emitJSON(["ok": true, "approved": approved])
        exit(0)
      }
      if args.subcommand == "review-only" {
        let request = try JSONDecoder().decode(TransferReview.self,
          from: FileHandle.standardInput.readDataToEndOfFile())
        try GeminiAXController.showReview(request)
        exit(0)
      }
      let controller = try GeminiAXController()

      let result: [String: Any]
      switch args.subcommand {
      case "preflight":
        result = try controller.preflight()

      case "dispatch":
        let taskId = try args.require("task-id")
        let workspace = try args.require("workspace")
        let promptFile = try args.require("prompt-file")
        let promptText = try String(contentsOfFile: promptFile, encoding: .utf8)
        let autoAllow = args.bool("auto-allow-folder", default: true)
        let approved = args.bool("approved", default: false)
        try controller.reviewTransfer(.init(
          source: args.require("source-repo"), workspace: workspace, prompt: promptText, rework: false,
          offerProject: args.bool("offer-project", default: false),
          client: args.options["client"] ?? ""), approved: approved)
        defer { controller.returnFocus() }
        result = try controller.dispatch(
          taskId: taskId,
          workspacePath: workspace,
          promptText: promptText,
          autoAllowFolder: autoAllow, options: args.options
        )

      case "focus":
        result = try controller.focus(taskId:args.require("task-id"),workspace:args.require("workspace"),options:args.options)

      case "poll":
        let taskId = try args.require("task-id")
        let workspace = try args.require("workspace")
        result = try controller.poll(
          taskId: taskId,
          workspacePath: workspace,
          route: args.options["route"],
          captureRoute: args.bool("capture-route", default:false),
          includeReply: args.bool("include-reply", default:false)
        )

      case "feedback":
        let taskId = try args.require("task-id")
        let workspace = try args.require("workspace")
        let promptFile = try args.require("prompt-file")
        let promptText = try String(contentsOfFile: promptFile, encoding: .utf8)
        let approved = args.bool("approved", default: false)
        try controller.reviewTransfer(.init(
          source: args.require("source-repo"), workspace: workspace, prompt: promptText, rework: true,
          offerProject: args.bool("offer-project", default: false),
          client: args.options["client"] ?? ""), approved: approved)
        defer { controller.returnFocus() }
        result = try controller.feedback(
          taskId: taskId,
          workspacePath: workspace,
          promptText: promptText, options:args.options
        )

      case "cancel":
        let taskId = try args.require("task-id")
        let workspace = try args.require("workspace")
        result = try controller.cancel(taskId: taskId, workspacePath: workspace, route: args.options["route"])

      default:
        throw HelperError("UNKNOWN_SUBCOMMAND", "Unsupported subcommand: \(args.subcommand)")
      }

      finish(result, status: 0)
    } catch let err as HelperError {
      var payload: [String: Any] = [
        "ok": false,
        "code": err.code,
        "message": err.message,
      ]
      for (k, v) in err.extra {
        payload[k] = v
      }
      finish(payload, status: 1)
    } catch {
      finish([
        "ok": false,
        "code": "UNEXPECTED_ERROR",
        "message": error.localizedDescription,
      ], status: 1)
    }
  }
}
#endif
