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
}
