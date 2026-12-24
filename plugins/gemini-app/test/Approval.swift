import AppKit
import Foundation

@main
enum ApprovalTests {
  static func main() {
    let expected = "/private/tmp/example/repo-task-42"
    func allowed(_ dialog: String) -> Bool {
      PathMatcher.verifyExactFolderAccessDialog(
        dialogText: dialog, expectedWorkspacePath: expected
      ).matched
    }
    let question = "要允许 Gemini 访问“repo-task-42”中的文件吗？\n"
    let exact = "/tmp/example/repo-task-42"
    let disclosure = "如果你选择允许，Gemini 将能够处理与此文件夹相关的任务，包括与第三方共享此文件夹的内容。"
    precondition(allowed(question + "\n" + disclosure + "\n\n" + exact))
    precondition(allowed(question.trimmingCharacters(in: .newlines) + " " + disclosure + "\n" + expected))
    precondition(allowed("要允许 Gemini 访问“repo-task-\n42”中的文件吗？\n" + disclosure + "\n/tmp/example/\nrepo-task-42"))
    precondition(!allowed(question + disclosure + "\n" + exact + "/extra"))
    precondition(!allowed(question + disclosure + "\n" + exact + "\n允许执行命令"))
    precondition(!allowed(question + disclosure + "\n" + exact + " "))
    precondition(allowed(question + "\u{2066}" + exact + "\u{2069}"))
    precondition(allowed("Allow Gemini access to this folder?\n" + expected))
    for path in ["/tmp/example", exact + "/child", exact + "0", exact + " copy",
                 exact.uppercased(), exact + "\n/tmp/another", "/tmp/another/repo-task-42"] {
      precondition(!allowed(question + path))
    }
    precondition(!allowed("Run command\n" + question + exact))
    precondition(!allowed("git push\n" + question + exact))
    precondition(!allowed("Allow Gemini access to this folder and more?\n" + exact))
    precondition(!allowed(question + exact + "\nAlso enable other permissions"))
    precondition(!allowed("要允许 Gemini 访问“another”中的文件吗？\n" + exact))
    precondition(!allowed(exact))

    // Wording from the app itself. The chat page names the same consent differently.
    let chatDetail = "如果你选择允许，Gemini 将能够在处理任务时使用此文件夹，包括与第三方共享此文件夹的内容。"
    let englishQuestion = "Allow Gemini to access files in repo-task-42?"
    let englishDetail = "By allowing, Gemini will be able to work on tasks with this folder, including sharing the content of this folder with third parties."
    precondition(allowed(question + chatDetail + "\n" + exact))
    precondition(allowed(englishQuestion + "\n" + englishDetail + "\n" + exact))
    precondition(!allowed(question + chatDetail + "\n" + exact + "0"))
    precondition(!allowed("Allow Gemini to access files in another?\n" + englishDetail + "\n" + exact))
    precondition(!allowed("无法直接上传文件夹。Gemini 会将“repo-task-42”压缩为 ZIP 文件，然后将其附加到对话中。\n" + exact))
    precondition(!allowed("要使用“repo-task-42”开始新任务吗？\n" + disclosure + "\n" + exact))
    for label in ["允许", "Allow", "添加文件夹", "Add folder"] { precondition(PathMatcher.isAllowLabel(label)) }
    for label in ["以 ZIP 格式上传", "Upload as ZIP", "取消", "Cancel", "开始新任务", "始终允许", ""] {
      precondition(!PathMatcher.isAllowLabel(label))
    }

    checkFocusPolicy()
    checkReviewContent()
    checkReviewPanel()
    checkReviewDecision()

    let route = "sidebar.conversation.c_example"
    func identifies(folder: Bool = true, marker: Bool = false, bound: String? = nil, visible: String? = nil) -> Bool {
      TransferPolicy.identifiesTask(folderMatched: folder, markerVisible: marker, boundRoute: bound, visibleRoute: visible)
    }
    precondition(identifies(marker: true))
    precondition(identifies(bound: route, visible: route), "a long chat may no longer expose its first message")
    precondition(!identifies(folder: false, marker: true, bound: route, visible: route))
    precondition(!identifies(bound: route, visible: nil), "a fresh composer can keep the last folder attached")
    precondition(!identifies(bound: route, visible: route + "x"))
    precondition(!identifies(bound: "", visible: ""))
    for code in ["PANEL_CHANGED", "OPEN_PANEL_NOT_FOUND", "FOLDER_SELECTION_MISMATCH", "FOLDER_BUTTON_NOT_FOUND"] {
      precondition(TransferPolicy.isRetryable(code))
    }
    for code in ["USER_DECLINED", "FOLDER_APPROVAL_REQUIRED", "SEND_BUTTON_PRESS_FAILED", "INPUT_NOT_EMPTY", "UI_BUSY"] {
      precondition(!TransferPolicy.isRetryable(code))
    }
    print("Native approval checks passed")
  }

  static let request = TransferReview(
    source: "/tmp/example/sample-repo", workspace: "/tmp/example/repo-task-42",
    prompt: "Rules for the worker\nTask:\nAdd hello.sh\nand run it", rework: false, offerProject: true, client: "sample\u{202E}-client\n")

  /// Everything that an approval covers has to be readable without a click.
  static func checkReviewContent() {
    func visible(_ content: ReviewContent) -> String { content.visibleText.joined(separator: "\n") }
    func has(_ content: ReviewContent, _ parts: [String]) {
      for part in parts { precondition(visible(content).contains(part), "missing from the dialog: \(part)") }
    }
    let zh = ReviewContent.transfer(request, chinese: true)
    has(zh, ["sample-repo", "Add hello.sh and run it", "repo-task-42", "sample-client", "全部文件", "提交者", "第三方代码",
             "合入或推送", "账号", "追问和返工", "30 天", "疑似凭证"])
    let en = ReviewContent.transfer(request, chinese: false)
    has(en, ["sample-repo", "Add hello.sh and run it", "repo-task-42", "sample-client", "All files", "email", "third-party code",
             "merge or push", "account", "follow-ups", "30 days", "possible credentials"])
    for content in [zh, en] {
      precondition(!visible(content).contains("\u{202E}"), "hidden direction marks can disguise a name")
      precondition(!visible(content).contains("Rules for the worker"))
      precondition(content.details?.contains(request.prompt) == true && content.details?.contains(request.source) == true)
    }
    let hidden = ReviewContent.transfer(.init(
      source: "/tmp/a", workspace: "/tmp/b", prompt: "one\r\n\ttwo \u{202E}three", rework: true, offerProject: false, client: "c"), chinese: true)
    precondition(hidden.details?.hasSuffix("one\n\ttwo ⟨U+202E⟩three") == true, "the full request must show hidden characters")

    let single = ReviewContent.transfer(.init(
      source: request.source, workspace: request.workspace, prompt: "Fix it", rework: true, offerProject: false, client: "c"), chinese: true)
    precondition(single.always == nil && !visible(single).contains("30 天"))
    has(single, ["Fix it", "原来的任务"])

    let long = ReviewContent.transfer(.init(
      source: request.source, workspace: request.workspace, prompt: String(repeating: "a", count: 900), rework: true, offerProject: false, client: "c"), chinese: true)
    precondition(long.message?.hasSuffix("…") == true && (long.message?.count ?? 0) < 300)

    let read = ReviewContent.inspection(source: request.source, client: "sample-client", chinese: true)
    has(read, [request.source, "sample-client", "本机", "不会发送", "再问你一次"])
    let secrets = ReviewContent.credentials(
      source: request.source, sha: String(repeating: "a", count: 40), jwt: "1", others: "2", files: "• a.txt\n• b.txt", chinese: true)
    has(secrets, [request.source, "a.txt", "b.txt", String(repeating: "a", count: 40), "没有发送", "未验证"])
    precondition(secrets.prefersDeny && secrets.always == nil)
    let archive = ReviewContent.archive(taskID: "gt_1", reason: "sample", chinese: true)
    has(archive, ["gt_1", "sample", "不会停止"])
    precondition(archive.prefersDeny)
  }

  static func checkReviewPanel() {
    let panel = ReviewPanel(ReviewContent.transfer(request, chinese: true))
    precondition(panel.styleMask.contains(.nonactivatingPanel) && panel.becomesKeyOnlyIfNeeded)
    precondition(panel.denyButton.keyEquivalent == "\r" && panel.allowButton.keyEquivalent.isEmpty)
    precondition(!panel.allowButton.isEnabled, "a click meant for another window must not allow anything")
    panel.alwaysBox?.performClick(nil)
    precondition(panel.choiceWhenAllowed == .once, "nor may it widen a later approval")
    panel.unlock()
    panel.alwaysBox?.performClick(nil)
    precondition(panel.choiceWhenAllowed == .always)
    panel.alwaysBox?.performClick(nil)
    precondition(panel.choiceWhenAllowed == .once)
    let before = panel.frame
    panel.detailsButton?.performClick(nil)
    precondition(panel.frame.height > before.height && panel.frame.maxY == before.maxY, "opening details must not move the title")
    checkSmallScreen()
    checkPlacement()
    checkContrast()
  }

  static func checkPlacement() {
    // A second screen to the left has negative coordinates.
    let area = NSRect(x: -1440, y: 40, width: 1440, height: 800)
    precondition(ReviewPanel.centered(NSSize(width: 440, height: 600), in: area) == NSPoint(x: -940, y: 140))
  }

  /// Small gray text still explains what an approval covers (WCAG AA is 4.5).
  static func checkContrast() {
    func light(_ value: CGFloat) -> CGFloat { value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4) }
    for name in [NSAppearance.Name.aqua, .darkAqua] {
      NSAppearance(named: name)!.performAsCurrentDrawingAppearance {
        let back = NSColor.windowBackgroundColor.usingColorSpace(.sRGB)!.redComponent
        let text = ReviewPanel.supportingText.usingColorSpace(.sRGB)!
        let shown = text.redComponent * text.alphaComponent + back * (1 - text.alphaComponent)
        let levels = [light(back), light(shown)].sorted()
        precondition((levels[1] + 0.05) / (levels[0] + 0.05) >= 7, "gray text is too faint in \(name.rawValue)")
      }
    }
  }

  static func checkSmallScreen() {
    let path = "/tmp/" + String(repeating: "long-directory-name/", count: 40)
    let content = ReviewContent.inspection(source: path, client: "c", chinese: false)
    precondition(ReviewPanel(content, maxHeight: 2000).frame.height > 500)
    let panel = ReviewPanel(content, maxHeight: 420)
    precondition(panel.frame.height <= 420)
    for button in [panel.denyButton, panel.allowButton] {
      precondition(button.superview.map { panel.contentView!.bounds.contains(panel.contentView!.convert(button.frame, from: $0)) } == true,
                   "the buttons must stay on a small screen")
    }
  }

  /// Runs the real decision loop. The panel is transparent, so nothing shows.
  static func checkReviewDecision() {
    func ask(needed: Bool = true, clickAt times: [TimeInterval], _ click: @escaping (ReviewPanel) -> Void) -> (choice: ReviewPanel.Choice, seconds: TimeInterval) {
      let panel = ReviewPanel(ReviewContent.transfer(request, chinese: true))
      panel.alphaValue = 0
      panel.ignoresMouseEvents = true
      let timers = times.map { time in
        Timer(timeInterval: time, repeats: false) { _ in
          precondition(!NSApplication.shared.isActive && !panel.isKeyWindow, "the dialog must not take the keyboard")
          click(panel)
        }
      }
      timers.forEach { RunLoop.main.add($0, forMode: .common) }
      let start = Date()
      let choice = panel.ask(whileNeeded: { needed })
      timers.forEach { $0.invalidate() }
      precondition(!panel.isVisible)
      return (choice, Date().timeIntervalSince(start))
    }
    NSApplication.shared.setActivationPolicy(.accessory)
    let allowed = ask(clickAt: [0.2, 1.3]) { $0.allowButton.performClick(nil) }
    precondition(allowed.choice == .once && allowed.seconds > 1, "a click right after the dialog appears must not count")
    precondition(ask(clickAt: [0.2]) { $0.denyButton.performClick(nil) }.choice == .deny)
    precondition(ask(clickAt: [0.2]) { $0.cancelOperation(nil) }.choice == .deny)
    let abandoned = ask(needed: false, clickAt: []) { _ in }
    precondition(abandoned.choice == .deny && abandoned.seconds < 3, "nobody is waiting for the answer any more")
  }

  static func checkFocusPolicy() {
    let gemini: pid_t = 10, editor: pid_t = 20, browser: pid_t = 30
    var policy = FocusReturnPolicy(gemini: gemini, frontmost: editor)
    precondition(policy.appToRestore(frontmost: editor, now: 0) == nil, "nothing to do while the user keeps the front")
    precondition(policy.appToRestore(frontmost: gemini, now: 1) == editor)
    precondition(policy.appToRestore(frontmost: gemini, now: 1.05) == nil, "give macOS time to switch")
    precondition(policy.appToRestore(frontmost: gemini, now: 1.5) == editor)
    precondition(policy.appToRestore(frontmost: nil, now: 1.6) == nil)
    precondition(policy.appToRestore(frontmost: browser, now: 2) == nil)
    precondition(policy.appToRestore(frontmost: gemini, now: 3) == browser, "follow the user to another app")

    var limited = FocusReturnPolicy(gemini: gemini, frontmost: editor)
    let returned = (0..<20).filter { limited.appToRestore(frontmost: gemini, now: Double($0)) != nil }
    precondition(returned.count == FocusReturnPolicy.limit, "a user who opens Gemini must be able to stay there")
    precondition(limited.gaveUp && !policy.gaveUp)

    var reading = FocusReturnPolicy(gemini: gemini, frontmost: gemini)
    precondition(reading.appToRestore(frontmost: gemini, now: 1) == nil, "the user was already in Gemini")
  }
}
