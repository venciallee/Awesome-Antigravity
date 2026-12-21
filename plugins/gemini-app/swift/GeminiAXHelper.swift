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
    let detail = "如果你选择允许，Gemini 将能够处理与此文件夹相关的任务，包括与第三方共享此文件夹的内容。"
    let known = [question, question + " " + detail, question + detail, "Allow Gemini access to this folder?"]
    let text = lines.joined()
    for path in displayVariants(for: expectedWorkspacePath) {
      if known.contains(where: { text == $0 + path || text == $0 + " " + path }) {
        return (true, path, "exact_match")
      }
    }
    return (false, nil, "unknown_or_mismatched_dialog")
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
      if role(node) == "AXList" && desc(node) == "边栏" { continue }
      let kids = children(node)
      for kid in kids.reversed() {
        stack.append((kid, depth + 1))
      }
    }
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

  static func collectText(in root: AXUIElement, maxChars: Int = 32000) -> String {
    var parts: [String] = []
    var total = 0
    traverse(root: root, maxDepth: 28, maxNodes: 8000) { node, _ in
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
    return parts.joined(separator: "\n")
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

private final class ReviewDisclosure: NSObject {
  let action: () -> Void
  init(_ action: @escaping () -> Void) { self.action = action }
  @objc func toggle() { action() }
}

// MARK: - Gemini App Controller

final class GeminiAXController {
  let app: NSRunningApplication
  let pid: pid_t
  let appElement: AXUIElement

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

  func activateApplication() {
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
           let cancel = findByIdentifier("action-button-2", in: dialogRoot),
           AX.allLabels(cancel).contains(where: { ["取消", "Cancel"].contains($0) }),
           AX.allLabels(allowBtn).contains(where: { ["允许", "Allow"].contains($0) }),
           findByIdentifier("sidebar_toggle", in: dialogRoot) == nil {
          // A sheet may take focus from its parent. Let AppKit update, then
          // verify that the focused window still owns this very same button.
          let ready = AX.waitUntil(timeoutSeconds: 1.5, probe: { () -> Bool? in
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
            guard self.app.isActive,
                  NSWorkspace.shared.frontmostApplication?.processIdentifier == self.pid,
                  let focused = AX.copyAttribute(self.appElement, kAXFocusedWindowAttribute),
                  CFGetTypeID(focused) == AXUIElementGetTypeID(),
                  let button = self.findByIdentifier(GeminiAXConstants.actionButton1Identifier, in: (focused as! AXUIElement)),
                  CFEqual(button, allowBtn),
                  AX.boolAttr(button, kAXEnabledAttribute) == true else { return nil }
            return true
          })
          guard ready == true,
                URL(fileURLWithPath: workspacePath).resolvingSymlinksInPath().path == workspacePath,
                AX.collectText(in: dialogRoot, maxChars: 8000) == dialogText,
                AX.allLabels(allowBtn).contains(where: { ["允许", "Allow"].contains($0) }),
                NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
            return (true, false, nil, dialogText, "folder_focus_or_text_changed")
          }
          if AXUIElementPerformAction(allowBtn, kAXPressAction as CFString) == .success {
            Thread.sleep(forTimeInterval: 0.25)
            return (true, true, match.matchedPath, dialogText, "auto_approved_exact_folder")
          }
          return (true, false, nil, dialogText, "action_button_press_failed")
        }

        // Any non-folder dialog or mismatched path MUST pause for user approval
        return (true, false, nil, dialogText, match.reason)
      }
    }
    return (false, false, nil, "", "no_dialog")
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
  func reviewTransfer(source: String, workspace: String, prompt: String, rework: Bool) throws {
    // Keep the modal's AppKit activation state out of the AX driver process.
    // Pass the same in-memory prompt to the reviewer and the task.
    let reviewer = Process()
    reviewer.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    reviewer.arguments = ["review-only"]
    let input = Pipe()
    let decision = Pipe()
    reviewer.standardInput = input
    reviewer.standardOutput = decision
    let request = TransferReview(source: source, workspace: workspace, prompt: prompt, rework: rework)
    let bytes = try JSONEncoder().encode(request)
    try reviewer.run()
    try input.fileHandleForWriting.write(contentsOf: bytes)
    try input.fileHandleForWriting.close()
    reviewer.waitUntilExit()
    guard reviewer.terminationReason == .exit, reviewer.terminationStatus == 0,
          decision.fileHandleForReading.readDataToEndOfFile() == Data("allowed".utf8) else {
      throw HelperError("USER_DECLINED", "Transfer not approved. Do not retry without a new user request.")
    }
    FileHandle.standardError.write(Data("REVIEW_ALLOWED\n".utf8))
    alarm(90)
  }

  struct TransferReview: Codable {
    let source: String
    let workspace: String
    let prompt: String
    let rework: Bool
  }

  static func reviewRepository(source: String, client: String) -> String {
    let application = NSApplication.shared
    application.setActivationPolicy(.accessory)
    let zh = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = zh ? "允许 Gemini App MCP 在本机读取这个工作树？" :
      "Allow Gemini App MCP to read this worktree locally?"
    alert.informativeText = zh
      ? """
        客户端标识（自报）　\(client)
        \(source)

        本次只在本机检查指定提交，尚未发送代码。派单时当前 Gemini 账号将能访问完整提交快照和 Git 元数据，届时仍需单独确认。

        仅允许一次适用于本次预检和一次同版本派单申请。始终允许只记住该客户端标识和工作树，不包括其他目录。请先核对组织政策，不确定时拒绝。
        """
      : """
        Client (self-reported): \(client)
        \(source)

        Local inspection only. No code is sent. Sharing the entire snapshot and Git metadata with the signed-in Gemini account still requires separate approval.

        Allow Once covers this check and one request for the same commit. Always Allow remembers only this client name and exact worktree. Check organizational rules. Deny if unsure.
        """
    let deny = alert.addButton(withTitle: zh ? "拒绝" : "Deny")
    deny.keyEquivalent = "\r"
    alert.addButton(withTitle: zh ? "仅允许一次" : "Allow Once").keyEquivalent = ""
    alert.addButton(withTitle: zh ? "始终允许此工作树" : "Always Allow This Worktree").keyEquivalent = ""
    alert.window.defaultButtonCell = deny.cell as? NSButtonCell
    alert.window.level = .floating
    if #available(macOS 14.0, *) { application.activate() }
    else { application.activate(ignoringOtherApps: true) }
    switch alert.runModal() {
    case .alertSecondButtonReturn: return "once"
    case .alertThirdButtonReturn: return "always"
    default: return "deny"
    }
  }

  static func reviewSnapshot(source: String, sha: String, jwt: String, credentials: String) -> Bool {
    let application = NSApplication.shared
    application.setActivationPolicy(.accessory)
    let zh = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = zh ? "检测到疑似凭证，允许申请派单吗？" : "Possible credentials. Allow a dispatch request?"
    let scope = "\(PathMatcher.stripBidiMarks(source))\n\(sha)"
    alert.informativeText = zh
      ? """
        \(scope)

        疑似 JWT 的文本文件有 \(jwt) 个，其他疑似凭证的有 \(credentials) 个。两类可能重叠。未验证真伪，未扫描二进制内容。

        派单会让当前 Gemini 账号访问整个提交快照和 Git 元数据。若存在真实密钥、无权共享或无法判断，请拒绝。

        此处允许仅限申请一次派单，尚未发送。仍须通过客户端审批和本机共享确认。
        """
      : """
        \(scope)

        JWT-like text in \(jwt) files. Other credential patterns in \(credentials) files. Counts may overlap. Binary data and credential validity were not checked.

        The current Gemini account would receive the full snapshot and Git metadata. Deny if these are real secrets, sharing is prohibited or you are unsure.

        Allow requests one dispatch review only. Nothing sent. Host checks and transfer confirmation still apply.
        """
    let deny = alert.addButton(withTitle: zh ? "拒绝" : "Deny")
    deny.keyEquivalent = "\r"
    alert.addButton(withTitle: zh ? "允许申请一次" : "Allow once").keyEquivalent = ""
    alert.window.defaultButtonCell = deny.cell as? NSButtonCell
    alert.window.level = .floating
    if #available(macOS 14.0, *) { application.activate() }
    else { application.activate(ignoringOtherApps: true) }
    return alert.runModal() == .alertSecondButtonReturn
  }

  static func reviewArchive(taskID: String, reason: String) -> Bool {
    let application = NSApplication.shared
    application.setActivationPolicy(.accessory)
    let zh = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = zh ? "确认旧任务已停止并归档锁？" : "Confirm this task stopped and archive its lock?"
    alert.informativeText = zh
      ? "任务 \(taskID)\n原因 \(reason)\n\n原 MCP 进程已退出，无法确认 Gemini 是否还在执行。请先核对 Gemini 窗口。归档允许新派单，不会停止旧任务、扩大授权或删除提交和副本。不确定时请保留锁。"
      : "Task \(taskID)\nReason: \(reason)\n\nThe MCP owner exited. Check Gemini first. Archiving allows new tasks but does not stop Gemini, grant access or remove the checkout or commits. Keep the lock if unsure."
    let keep = alert.addButton(withTitle: zh ? "保留锁" : "Keep lock")
    keep.keyEquivalent = "\r"
    alert.addButton(withTitle: zh ? "已停止，归档锁" : "Stopped, archive lock").keyEquivalent = ""
    alert.window.defaultButtonCell = keep.cell as? NSButtonCell
    alert.window.level = .floating
    if #available(macOS 14.0, *) { application.activate() }
    else { application.activate(ignoringOtherApps: true) }
    return alert.runModal() == .alertSecondButtonReturn
  }

  static func showReview(_ request: TransferReview) throws {
    let (source, workspace, prompt, rework) = (request.source, request.workspace, request.prompt, request.rework)
    let application = NSApplication.shared
    application.setActivationPolicy(.accessory)
    let alert = NSAlert()
    alert.alertStyle = .warning
    let zh = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    let project = (source as NSString).lastPathComponent
    let request = rework ? prompt : (prompt.range(of: "\nTask:\n").map { String(prompt[$0.upperBound...]) } ?? prompt)
    let clean = PathMatcher.stripBidiMarks(request).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    let summary = String(clean.prefix(115)) + (clean.count > 115 ? "…" : "")
    alert.messageText = zh
      ? (rework ? "允许切回原任务并发送这条消息？" : "允许 Gemini 访问项目并执行任务？")
      : (rework ? "Return to the original task and send this message?" : "Share this project with Gemini?")
    let folderName = (workspace as NSString).lastPathComponent
    let notice = zh
      ? "仅限本次副本 \(folderName)\n你允许后，插件将尝试自动确认 Gemini 对此目录的访问。若仍弹窗，请核对目录后决定。\n\n"
      : "This checkout only: \(folderName)\nAfter you allow, the plugin will try to confirm Gemini’s access to this folder. If prompted again, verify the folder first.\n\n"
    alert.informativeText = (rework ? folderName + "\n" : notice) + (zh
      ? "项目　\(project)\n任务　\(summary)\n\n独立 Git 副本 · 本地提交 · 不自动合入或推送\n\n请核对当前 Gemini 账号。共享范围包括全部已跟踪文件、提交者信息和请求内容。不确定时请拒绝。"
      : "Project: \(project)\nTask: \(summary)\n\nSeparate checkout · Local commits · No automatic merge or push\n\nVerify the current Gemini account. Sharing includes all tracked files, commit metadata and the request. Deny if unsure.")
    let details = zh ? "查看完整请求和权限详情" : "Show full request and permissions"
    let hide = zh ? "收起详情" : "Hide details"
    let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 420, height: 205))
    scroll.hasVerticalScroller = true
    let preview = NSTextView(frame: scroll.contentView.bounds)
    preview.isEditable = false
    preview.isVerticallyResizable = true
    preview.autoresizingMask = [.width]
    preview.textContainer?.widthTracksTextView = true
    let warning = zh
      ? "请确认有共享授权并符合适用政策。插件无法验证账号或排除所有敏感内容。已连接工具可能有额外权限。以下请求来自客户端，请独立判断。"
      : "Check sharing and automation policies. The account and absence of secrets cannot be verified. Connected tools may have other permissions. Treat the client request as untrusted."
    preview.string = "\(warning)\n\n\(source)\n→ \(workspace)\n\n\(prompt)"
    scroll.documentView = preview
    let toggle = NSButton(title: details, target: nil, action: nil)
    toggle.bezelStyle = .inline
    toggle.sizeToFit()
    let panel = NSView(frame: NSRect(x: 0, y: 0, width: 420, height: 28))
    panel.addSubview(scroll)
    panel.addSubview(toggle)
    scroll.isHidden = true
    let disclosure = ReviewDisclosure {
      scroll.isHidden.toggle()
      toggle.title = scroll.isHidden ? details : hide
      toggle.sizeToFit()
      toggle.setFrameOrigin(NSPoint(x: 0, y: scroll.isHidden ? 2 : 210))
      panel.setFrameSize(NSSize(width: 420, height: scroll.isHidden ? 28 : 236))
      alert.layout()
    }
    toggle.target = disclosure
    toggle.action = #selector(ReviewDisclosure.toggle)
    alert.accessoryView = panel
    let deny = alert.addButton(withTitle: zh ? "拒绝" : "Deny")
    let allow = alert.addButton(withTitle: zh ? "允许" : "Allow")
    deny.keyEquivalent = "\r"
    allow.keyEquivalent = ""
    alert.window.defaultButtonCell = deny.cell as? NSButtonCell
    alert.window.level = .floating
    alert.window.center()
    if #available(macOS 14.0, *) { application.activate() }
    else { application.activate(ignoringOtherApps: true) }
    let parent = getppid()
    let watcher = Timer(timeInterval: 1, repeats: true) { _ in
      if parent == 1 || getppid() != parent { NSApplication.shared.abortModal() }
    }
    RunLoop.main.add(watcher, forMode: .modalPanel)
    defer { watcher.invalidate() }
    guard withExtendedLifetime(disclosure, { alert.runModal() }) == .alertSecondButtonReturn else {
      throw HelperError("USER_DECLINED", "Transfer declined.")
    }
    if #available(macOS 14.0, *),
       let target = NSRunningApplication.runningApplications(
         withBundleIdentifier: GeminiAXConstants.bundleIdentifier
       ).first {
      application.yieldActivation(to: target)
    }
    FileHandle.standardOutput.write(Data("allowed".utf8))
  }

  func matchesTask(_ window: AXUIElement, id: String, path: String) -> Bool {
    verifyAttachedWorkspace(in: window, workspacePath: path, requireUnique: true).ok &&
      AX.collectText(in: window, maxChars: 128000).contains("[GEMINI-TASK:\(id)]")
  }

  // Never select a chat by its generated title. Resolve the visible verified
  // chat once, then remember only its opaque sidebar button identifier.
  func sidebarButtons(_ window: AXUIElement) -> [AXUIElement] {
    var sidebarRoot: AXUIElement?
    var findStack = [window]
    var findBudget = 800
    while let node = findStack.popLast(), findBudget > 0 {
      findBudget -= 1
      if AX.role(node) == "AXList" && ["边栏", "Sidebar"].contains(AX.desc(node)) {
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
  }

  func parsePeers(_ options: [String:String], excluding taskId: String) -> [PeerCandidate] {
    if let raw = options["peers-json"],
       let data = raw.data(using: .utf8),
       let items = try? JSONSerialization.jsonObject(with: data) as? [[String:Any]] {
      return items.compactMap { item in
        guard let id = item["taskId"] as? String, !id.isEmpty, id != taskId,
              let ws = item["workspacePath"] as? String, !ws.isEmpty else { return nil }
        return PeerCandidate(taskId: id, workspacePath: ws, active: item["active"] as? Bool ?? false)
      }
    }
    if let peer = options["peer-id"], !peer.isEmpty, peer != taskId,
       let other = options["peer-workspace"], !other.isEmpty {
      return [PeerCandidate(taskId: peer, workspacePath: other, active: options["managed-peer"] == "true")]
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
    if matchesTask(window, id: taskId, path: workspace) { return ["ok":true] }
    try ensureClear(window)
    guard let key = options["route"], key.hasPrefix("sidebar.conversation.c_") else {
      throw HelperError("FOCUS_REQUIRED","No verified route for the original conversation.")
    }
    let matchedPeer = matchingPeer(window, excluding: taskId, options: options)
    let leavingPeer = matchedPeer != nil
    let peerKey = leavingPeer ? (visibleRoute(window) ?? "") : ""
    let peerTaskId = matchedPeer?.taskId ?? ""
    func managed() -> Bool {
      guard let matched = matchedPeer else { return false }
      return matchesTask(window, id: matched.taskId, path: matched.workspacePath)
    }
    // Only the separately reviewed feedback action may navigate away from
    // an idle, unrelated window. Never switch away from a draft or busy chat.
    let labels = GeminiAXConstants.feedbackInputLabels + GeminiAXConstants.assignInputLabels + ["问问 Gemini","Ask Gemini"]
    func safeIdle() -> Bool {
      guard findByIdentifier("stop_button",in:window) == nil else { return false }
      if reviewed {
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
    guard AX.waitUntil(timeoutSeconds: 10, probe: { () -> Bool? in
      RunLoop.main.run(until: Date().addingTimeInterval(0.1))
      guard let current = try? self.mainWindow() else { return nil }
      return self.matchesTask(current,id:taskId,path:workspace) ? true : nil
    }) == true else {
      throw HelperError("CONVERSATION_MISMATCH","Verify the original task marker and checkout. No text sent.")
    }
    return ["ok":true, "peerKey":peerKey, "peerTaskId":peerTaskId]
  }

  func dispatch(
    taskId: String,
    workspacePath: String,
    promptText: String,
    autoAllowFolder: Bool,
    options: [String:String]
  ) throws -> [String: Any] {
    let win = try activateWindow()
    try ensureClear(win)
    let matchedPeer = matchingPeer(win, excluding: taskId, options: options)
    let peerKey = matchedPeer != nil ? (visibleRoute(win) ?? "") : ""
    let peerTaskId = matchedPeer?.taskId ?? ""
    guard findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) == nil ||
          (matchedPeer?.active == true && !peerKey.isEmpty) else {
      throw HelperError("GEMINI_BUSY", "The visible conversation is running. Leave it undisturbed.")
    }
    // 1. Click "发起新对话" (New conversation)
    guard let newChatBtn = findByLabels(
      GeminiAXConstants.newConversationLabels,
      roles: [kAXButtonRole as String, kAXMenuItemRole as String],
      in: win
    ) else {
      throw HelperError(
        "NEW_CONVERSATION_BUTTON_NOT_FOUND",
        "Could not find New conversation button (发起新对话)."
      )
    }
    try ensureClear(win)
    guard AX.press(newChatBtn) else {
      throw HelperError("NEW_CONVERSATION_PRESS_FAILED", "Failed to press New conversation button.")
    }
    Thread.sleep(forTimeInterval: 0.35)

    // 2. Select Assign mode: chat-input-mode-assign
    guard let assignModeBtn = AX.waitUntil(timeoutSeconds: 4.0, probe: {
      self.findByIdentifier(GeminiAXConstants.assignModeIdentifier, in: win)
    }) else {
      throw HelperError(
        "ASSIGN_MODE_NOT_FOUND",
        "Could not find Assign mode control (chat-input-mode-assign)."
      )
    }
    if AX.boolAttr(assignModeBtn, kAXSelectedAttribute) != true
      || findInputBox(labels: GeminiAXConstants.assignInputLabels, in: win) == nil
    {
      _ = AX.press(assignModeBtn)
      Thread.sleep(forTimeInterval: 0.25)
    }

    // 3. Click "文件夹" (Folder) button.
    // Gemini Mac App may pre-attach the last used folder in a fresh Task composer,
    // replacing the Folder button with the folder pill and a "移除"/"Remove" button.
    // Clear any stale attachment only in a verified empty new Task composer.
    func findFolderButton() -> AXUIElement? {
      self.findByLabels(
        GeminiAXConstants.folderButtonLabels,
        roles: [kAXButtonRole as String, kAXMenuButtonRole as String, kAXPopUpButtonRole as String],
        in: win
      )
    }
    func findComposerRemoveButton() -> AXUIElement? {
      AX.findFirst(in: win, predicate: { node in
        AX.role(node) == kAXButtonRole as String
          && [AX.title(node), AX.desc(node)].contains { ["移除", "Remove"].contains($0) }
      })
    }

    var locatedFolderBtn = AX.waitUntil(timeoutSeconds: 1.5, probe: { findFolderButton() })
    if locatedFolderBtn == nil {
      for _ in 0..<2 {
        guard findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) == nil,
              findByIdentifier(GeminiAXConstants.sendButtonIdentifier, in: win) == nil,
              visibleRoute(win) == nil,
              let input = findInputBox(labels: GeminiAXConstants.assignInputLabels, in: win),
              AX.valueString(input).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let removeBtn = findComposerRemoveButton() else {
          break
        }
        guard AX.press(removeBtn) else { break }
        Thread.sleep(forTimeInterval: 0.25)
        locatedFolderBtn = AX.waitUntil(timeoutSeconds: 2.0, probe: { findFolderButton() })
        if locatedFolderBtn != nil { break }
      }
    }
    if locatedFolderBtn == nil {
      locatedFolderBtn = AX.waitUntil(timeoutSeconds: 2.5, probe: { findFolderButton() })
    }
    guard let folderBtn = locatedFolderBtn else {
      throw HelperError("FOLDER_BUTTON_NOT_FOUND", "Could not find Folder button (文件夹).")
    }
    // The folder menu disappears if focus moves to another app. Reopen
    // only while the same empty task composer is still present.
    func folderMenuItem() -> AXUIElement? {
      let labels = GeminiAXConstants.addNewFolderLabels
      let roles: Set<String> = [kAXButtonRole as String, kAXMenuItemRole as String, "AXMenuItem"]
      return findByLabels(labels, roles: roles, in: folderBtn)
        ?? findByLabels(labels, roles: roles)
    }
    var item: AXUIElement?
    for attempt in 0..<2 {
      if attempt > 0 {
        guard let input = findInputBox(labels: GeminiAXConstants.assignInputLabels, in: win),
              AX.valueString(input).isEmpty else { break }
        _ = try activateWindow()
      }
      guard AX.press(folderBtn) else { throw HelperError("FOLDER_PRESS_FAILED","Could not open folder menu.") }
      Thread.sleep(forTimeInterval: 0.2)
      item = AX.waitUntil(timeoutSeconds: 3.0, probe: { folderMenuItem() })
      if item != nil { break }
    }
    guard let addFolderItem = item else {
      throw HelperError("ADD_FOLDER_ITEM_NOT_FOUND", "Keep Gemini in front while opening the folder menu.")
    }
    guard AX.press(addFolderItem) else {
      throw HelperError("ADD_FOLDER_PRESS_FAILED", "Failed to press Add new folder menu item.")
    }

    // 5. Select exact workspace folder in NSOpenPanel (Cmd+Shift+G -> PathTextField -> Return -> verify -> OKButton)
    try selectFolderInOpenPanel(workspacePath: workspacePath)
    // 6. Wait for the permission prompt or a previously attached folder.
    // Never press a button more than once.
    var autoApprovedFolder = false
    _ = AX.waitUntil(timeoutSeconds: 4, probe: { () -> Bool? in
      RunLoop.main.run(until: Date().addingTimeInterval(0.08))
      if self.findByIdentifier(GeminiAXConstants.actionButton1Identifier) != nil { return true }
      return self.verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true).ok ? true : nil
    })
    let approvalCheck = inspectAndHandleApprovalDialog(
      workspacePath: workspacePath,
      autoAllowFolder: autoAllowFolder
    )
    if approvalCheck.found {
      if approvalCheck.autoApproved {
        autoApprovedFolder = true
      } else {
        // Keep this exact reviewed request in memory. Do not click an
        // ambiguous dialog, start a new task or infer consent from dismissal.
        alarm(0)
        FileHandle.standardError.write(Data("REVIEW_FOLDER\n".utf8))
        guard AX.waitUntil(timeoutSeconds: 600, intervalSeconds: 0.7, probe: {
          RunLoop.main.run(until: Date().addingTimeInterval(0.05))
          return self.findByIdentifier(GeminiAXConstants.actionButton1Identifier) == nil ? true : nil
        }) == true else {
          throw HelperError("FOLDER_APPROVAL_REQUIRED", "Folder review expired. Nothing sent.")
        }
        alarm(90)
        FileHandle.standardError.write(Data("REVIEW_CLOSED\n".utf8))
        guard AX.waitUntil(timeoutSeconds: 4, probe: {
          self.verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true).ok ? true : nil
        }) == true else {
          throw HelperError("USER_DECLINED", "Reviewed folder was not attached. Nothing sent.")
        }
      }
    }

    // 7. Verify unique attached workspace directory
    guard AX.waitUntil(timeoutSeconds: 5, probe: {
      self.verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true).ok ? true : nil
    }) == true else {
      throw HelperError(
        "WORKSPACE_VERIFICATION_FAILED",
        "Refusing to send: could not confirm unique attached workspace folder."
      )
    }

    // 8. Locate empty "分配任务" input box (never overwrite a user draft)
    guard let inputBox = AX.waitUntil(timeoutSeconds: 4.0, probe: {
      self.findInputBox(labels: GeminiAXConstants.assignInputLabels, in: win)
    }) else {
      throw HelperError("ASSIGN_INPUT_NOT_FOUND", "Could not locate Assign task input box (分配任务).")
    }

    let existingDraft = AX.valueString(inputBox).trimmingCharacters(in: .whitespacesAndNewlines)
    if !existingDraft.isEmpty {
      throw HelperError(
        "INPUT_NOT_EMPTY",
        "Refusing to overwrite non-empty text in Assign task input box."
      )
    }

    // 9. Write prompt directly via AXValue (no global typing)
    guard AX.setStringValue(inputBox, promptText) else {
      throw HelperError("PROMPT_SET_FAILED", "Failed to set prompt text via AXValue.")
    }
    Thread.sleep(forTimeInterval: 0.15)

    // 10. Press send_button
    guard let sendBtn = AX.waitUntil(timeoutSeconds: 3.0, probe: {
      self.findByIdentifier(GeminiAXConstants.sendButtonIdentifier, in: win)
    }) else {
      throw HelperError("SEND_BUTTON_NOT_FOUND", "Could not locate send_button.")
    }
    guard AX.stringAttr(inputBox, kAXValueAttribute) == promptText,
          verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true).ok,
          AX.press(sendBtn) else {
      throw HelperError("SEND_BUTTON_PRESS_FAILED", "Failed to press send_button.")
    }
    // Message is already sent; never let post-send best-effort checks trigger SIGALRM.
    alarm(0)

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
    captureRoute: Bool,
    autoAllowFolder: Bool
  ) throws -> [String: Any] {
    let win = try mainWindow()

    // A global dialog cannot safely be attributed to a background task.
    guard matchesTask(win,id:taskId,path:workspacePath) else {
      throw HelperError("CONVERSATION_MISMATCH", "Another task is visible.")
    }
    // Check approval dialogs first
    let approval = inspectAndHandleApprovalDialog(
      workspacePath: workspacePath,
      autoAllowFolder: false
    )
    if approval.found && !approval.autoApproved {
      return [
        "ok": true,
        "state": "awaiting_approval",
        "autoApprovedFolder": false,
        "approval": [
          "reason": approval.reason,

        ],
      ]
    }

    let stopVisible = findByIdentifier(GeminiAXConstants.stopButtonIdentifier, in: win) != nil
    let feedbackBoxVisible = findInputBox(labels: GeminiAXConstants.feedbackInputLabels, in: win) != nil
    let transcript = AX.collectText(in: win, maxChars: 128000)
    let marker = "[GEMINI-TASK:\(taskId)]"
    let conversationMatched = transcript.contains(marker)
    let folderCheck = verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true)

    guard conversationMatched && folderCheck.ok else {
      throw HelperError("CONVERSATION_MISMATCH", "Return to the task with its original folder attached.")
    }
    let state: String
    if stopVisible {
      state = "running"
    } else if feedbackBoxVisible {
      state = "idle"
    } else {
      state = "running"
    }

    return [
      "ok": true,
      "state": state,
      "autoApprovedFolder": approval.autoApproved,
      "stopButtonVisible": stopVisible,
      "feedbackBoxVisible": feedbackBoxVisible,
      "route": captureRoute ? taskRoute(win,id:taskId,path:workspacePath) : "",
      "conversationMatched": conversationMatched,
      "folderMatched": folderCheck.ok,
      "transcriptText": transcript.components(separatedBy: .newlines)
        .filter { $0.contains("GEMINI_TASK_RECEIPT:") }.suffix(4).joined(separator: "\n"),
    ]
  }

  func feedback(
    taskId: String,
    workspacePath: String,
    promptText: String,
    options: [String:String]
  ) throws -> [String: Any] {
    _ = try activateWindow()
    let navigation = try focus(taskId:taskId,workspace:workspacePath,options:options,reviewed:true)
    let win = try mainWindow()

    // Strict verification: conversation MUST contain unique task marker AND match workspace folder
    let transcript = AX.collectText(in: win, maxChars: 128000)
    let marker = "[GEMINI-TASK:\(taskId)]"
    let hasMarker = transcript.contains(marker)
    let folderCheck = verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true)

    guard hasMarker && folderCheck.ok else {
      throw HelperError(
        "CONVERSATION_MISMATCH",
        "Refusing to send feedback: active Gemini conversation does not match both task marker and workspace folder.",
        extra: [
          "markerMatched": hasMarker,
          "folderMatched": folderCheck.ok,
        ]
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

    let existingDraft = AX.valueString(feedbackBox).trimmingCharacters(in: .whitespacesAndNewlines)
    if !existingDraft.isEmpty {
      throw HelperError(
        "INPUT_NOT_EMPTY",
        "Refusing to overwrite non-empty user draft in feedback box."
      )
    }

    guard AX.setStringValue(feedbackBox, promptText) else {
      throw HelperError("FEEDBACK_SET_FAILED", "Failed to set feedback text via AXValue.")
    }
    Thread.sleep(forTimeInterval: 0.15)

    guard let sendBtn = AX.waitUntil(timeoutSeconds: 3.0, probe: {
      self.findByIdentifier(GeminiAXConstants.sendButtonIdentifier, in: win)
    }) else {
      throw HelperError("SEND_BUTTON_NOT_FOUND", "Could not locate send_button for feedback.")
    }
    guard AX.stringAttr(feedbackBox, kAXValueAttribute) == promptText,
          CFEqual(try mainWindow(), win),
          matchesTask(win, id: taskId, path: workspacePath),
          AX.press(sendBtn) else {
      throw HelperError("SEND_BUTTON_PRESS_FAILED", "Failed to press send_button for feedback.")
    }
    alarm(0)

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

  func cancel(taskId: String, workspacePath: String) throws -> [String: Any] {
    let win = try mainWindow()

    let transcript = AX.collectText(in: win, maxChars: 128000)
    let marker = "[GEMINI-TASK:\(taskId)]"
    let hasMarker = transcript.contains(marker)
    let folderCheck = verifyAttachedWorkspace(in: win, workspacePath: workspacePath, requireUnique: true)

    guard hasMarker && folderCheck.ok else {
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
        guard open(guardFile.path, O_CREAT | O_RDWR | O_NOFOLLOW | O_EXLOCK | O_NONBLOCK | O_CLOEXEC, 0o600) >= 0 else {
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
          jwt: args.require("jwt"), credentials: args.require("credentials"))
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
        let request = try JSONDecoder().decode(GeminiAXController.TransferReview.self,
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
        try controller.reviewTransfer(source: args.require("source-repo"), workspace: workspace,
                                      prompt: promptText, rework: false)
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
        let autoAllow = args.bool("auto-allow-folder", default: true)
        result = try controller.poll(
          taskId: taskId,
          workspacePath: workspace,
          captureRoute: args.bool("capture-route", default:false),
          autoAllowFolder: autoAllow
        )

      case "feedback":
        let taskId = try args.require("task-id")
        let workspace = try args.require("workspace")
        let promptFile = try args.require("prompt-file")
        let promptText = try String(contentsOfFile: promptFile, encoding: .utf8)
        try controller.reviewTransfer(source: args.require("source-repo"), workspace: workspace,
                                      prompt: promptText, rework: true)
        result = try controller.feedback(
          taskId: taskId,
          workspacePath: workspace,
          promptText: promptText, options:args.options
        )

      case "cancel":
        let taskId = try args.require("task-id")
        let workspace = try args.require("workspace")
        result = try controller.cancel(taskId: taskId, workspacePath: workspace)

      default:
        throw HelperError("UNKNOWN_SUBCOMMAND", "Unsupported subcommand: \(args.subcommand)")
      }

      emitJSON(result)
      exit(0)
    } catch let err as HelperError {
      var payload: [String: Any] = [
        "ok": false,
        "code": err.code,
        "message": err.message,
      ]
      for (k, v) in err.extra {
        payload[k] = v
      }
      emitJSON(payload)
      exit(1)
    } catch {
      emitJSON([
        "ok": false,
        "code": "UNEXPECTED_ERROR",
        "message": error.localizedDescription,
      ])
      exit(1)
    }
  }
}
#endif
