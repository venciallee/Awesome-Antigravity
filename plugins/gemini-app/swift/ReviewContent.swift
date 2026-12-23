import Foundation

/// One reviewed message. The same in-memory value goes to the dialog and to Gemini.
struct TransferReview: Codable {
  let source: String
  let workspace: String
  let prompt: String
  let rework: Bool
  let offerProject: Bool
  let client: String
}

/// What a local approval dialog says. An approval covers exactly this text, so
/// it is kept apart from the view and checked without opening a window.
struct ReviewContent {
  enum Kind { case transfer, inspection, credentials, archive }

  struct Row {
    let label: String
    let text: String
  }

  /// An optional, wider approval. It is a checkbox that starts empty.
  struct Always {
    let title: String
    let explanation: String
    let allow: String
  }

  let kind: Kind
  let title: String
  let caption: String
  var messageLabel = ""
  var message: String?
  let rows: [Row]
  var list: String?
  let warning: String
  var note = ""
  var detailsTitle = ""
  var details: String?
  var always: Always?
  let deny: String
  let allow: String
  /// True when refusing is the likelier right answer.
  var prefersDeny = false

  /// Everything that can be read without opening the details.
  var visibleText: [String] {
    [title, caption, messageLabel, message ?? "", list ?? "", warning, note, deny, allow]
      + rows.flatMap { [$0.label, $0.text] }
      + (always.map { [$0.title, $0.explanation, $0.allow] } ?? [])
  }

  static var prefersChinese: Bool { Locale.preferredLanguages.first?.hasPrefix("zh") == true }

  /// Text from outside on one line, without characters that can hide or reorder it.
  private static func line(_ text: String, limit: Int = 400) -> String {
    let clean = PathMatcher.stripBidiMarks(text)
      .components(separatedBy: CharacterSet.controlCharacters.union(.newlines).union(.whitespaces))
      .filter { !$0.isEmpty }.joined(separator: " ")
    return clean.count > limit ? String(clean.prefix(limit)) + "…" : clean
  }

  /// The whole text with its lines. Characters that nobody can see are named,
  /// because they reach Gemini too.
  private static func exact(_ text: String) -> String {
    let joiner: Unicode.Scalar = "\u{200D}" // Part of ordinary emoji.
    return text.replacingOccurrences(of: "\r\n", with: "\n").unicodeScalars.map { scalar in
      let isHidden = [.control, .format].contains(scalar.properties.generalCategory)
      guard isHidden, !["\n", "\t", joiner].contains(scalar) else { return String(scalar) }
      return "⟨U+" + String(format: "%04X", scalar.value) + "⟩"
    }.joined()
  }

  private static func name(_ path: String) -> String { line((path as NSString).lastPathComponent, limit: 60) }
}

// MARK: - The four dialogs

extension ReviewContent {
  static func transfer(_ request: TransferReview, chinese zh: Bool = prefersChinese) -> ReviewContent {
    let project = name(request.source)
    let copy = name(request.workspace)
    let client = line(request.client, limit: 64)
    let task = request.rework ? request.prompt
      : request.prompt.range(of: "\nTask:\n").map { String(request.prompt[$0.upperBound...]) } ?? request.prompt
    let rework = request.rework
    let caption = zh
      ? (rework ? "发到 \(project) 原来的任务" : "新任务") + " · 由 \(client) 发起（客户端自报名称）"
      : (rework ? "To the original task of \(project)" : "New task") + " · Requested by \(client) (self-reported name)"
    let always = Always(
      title: zh ? "这个项目 30 天内不再询问" : "Do not ask again for this project for 30 days",
      explanation: zh
        ? "以“\(client)”名义连接的程序，可以把它任何工作树的提交和请求内容发给 Gemini。出现新的疑似凭证时仍会询问。"
        : "Any program that connects as “\(client)” can send any commit of its worktrees and any request to Gemini. New possible credentials still ask.",
      allow: zh ? "允许 30 天" : "Allow for 30 Days")
    return ReviewContent(
      kind: .transfer,
      title: zh ? (rework ? "把这条消息发给 Gemini？" : "把 \(project) 发给 Gemini？")
        : (rework ? "Send this message to Gemini?" : "Send \(project) to Gemini?"),
      caption: caption,
      messageLabel: zh ? (rework ? "消息" : "任务") : (rework ? "Message" : "Task"),
      message: line(task, limit: 220),
      rows: [
        Row(label: zh ? "Gemini 会看到" : "Gemini sees",
            text: zh ? "提交里的全部文件、提交者的姓名和邮箱、请求全文"
              : "All files in the commit, the committer's name and email, and the full request"),
        Row(label: zh ? "Gemini 可以" : "Gemini can",
            text: zh ? "在独立副本里改代码并提交，下载依赖，运行构建、测试和安装脚本，其中有第三方代码"
              : "Edit and commit in a separate copy, download dependencies, and run build, test and install scripts, which include third-party code"),
        Row(label: zh ? "插件不会" : "The plugin",
            text: zh ? "自动合入或推送" : "Does not merge or push on its own"),
        Row(label: zh ? "独立副本" : "Copy", text: copy),
      ],
      warning: zh ? "先确认 Gemini 登录的账号可以接收它，不确定就拒绝。"
        : "Check that the account signed in to Gemini may receive this project. Deny if unsure.",
      note: zh ? "允许后，插件会代你确认 Gemini 对这个副本的访问，这个任务的追问和返工也不再询问。"
        : "After you allow, the plugin confirms Gemini's access to this copy for you, and follow-ups to this task do not ask again.",
      detailsTitle: zh ? "查看完整请求和路径" : "Show full request and paths",
      details: (zh
        ? "插件无法验证账号，也无法排除所有敏感内容。已连接的工具可能有额外权限。以下请求来自客户端，请独立判断。"
        : "The plugin cannot verify the account or rule out all sensitive content. Connected tools may have other permissions. The request below comes from the client, so judge it yourself.")
        + "\n\n" + exact("\(request.source)\n→ \(request.workspace)\n\n\(request.prompt)"),
      always: request.offerProject ? always : nil,
      deny: zh ? "拒绝" : "Deny",
      allow: zh ? "允许" : "Allow")
  }

  static func inspection(source: String, client: String, chinese zh: Bool = prefersChinese) -> ReviewContent {
    let client = line(client, limit: 64)
    return ReviewContent(
      kind: .inspection,
      title: zh ? "在本机检查 \(name(source))？" : "Check \(name(source)) on this Mac?",
      caption: zh ? "由 \(client) 发起（客户端自报名称）" : "Requested by \(client) (self-reported name)",
      rows: [
        Row(label: zh ? "工作树" : "Worktree", text: line(source, limit: 1000)),
        Row(label: zh ? "这一步" : "This step",
            text: zh ? "只在本机读取指定的提交，不会发送代码" : "Reads the given commit on this Mac only. No code is sent."),
        Row(label: zh ? "发送之前" : "Before sending",
            text: zh ? "还会再问你一次。那时 Gemini 才会看到整个提交和 Git 信息"
              : "You are asked again. Only then would Gemini see the whole commit and its Git metadata."),
      ],
      warning: zh ? "请先核对组织政策。不确定就拒绝。" : "Check your organization's rules first. Deny if unsure.",
      note: zh ? "允许一次只用于这次检查，和同一提交的一次派单申请。"
        : "Allow Once covers this check and one request for the same commit.",
      always: Always(
        title: zh ? "以后检查这个工作树时不再询问" : "Do not ask again when checking this worktree",
        explanation: zh ? "只记住“\(client)”和这一个目录。" : "Remembers only “\(client)” and this one folder.",
        allow: zh ? "始终允许" : "Always Allow"),
      deny: zh ? "拒绝" : "Deny",
      allow: zh ? "允许一次" : "Allow Once")
  }

  static func credentials(
    source: String, sha: String, jwt: String, others: String, files: String, chinese zh: Bool = prefersChinese
  ) -> ReviewContent {
    let files = PathMatcher.stripBidiMarks(files)
    let count = files.split(separator: "\n").count
    return ReviewContent(
      kind: .credentials,
      title: zh ? "\(name(source)) 里有疑似凭证，仍要继续？" : "Possible credentials in \(name(source)). Continue?",
      caption: zh ? "现在还没有发送任何内容" : "Nothing has been sent",
      rows: [
        Row(label: zh ? "工作树" : "Worktree", text: line(source, limit: 1000)),
        Row(label: zh ? "提交" : "Commit", text: line(sha)),
        Row(label: zh ? "发现" : "Found",
            text: zh ? "疑似 JWT 的文件 \(jwt) 个，其他疑似凭证的文件 \(others) 个，可能重叠。未验证真伪，也没有扫描二进制文件"
              : "JWT-like text in \(jwt) files and other patterns in \(others) files, which may overlap. Not verified, and binary files were not scanned."),
        Row(label: zh ? "要核对" : "To check", text: zh ? "下面 \(count) 个文件" : "The \(count) files below"),
      ],
      list: files,
      warning: zh ? "派单后，Gemini 当前账号能读到这些文件和 Git 信息。有真实密钥、无权共享或拿不准，就拒绝。"
        : "After dispatch, the current Gemini account can read these files and the Git metadata. Deny if a secret is real, sharing is not allowed, or you are unsure.",
      note: zh ? "允许后会记住这些内容，这个项目只在出现新的疑似凭证时再问。"
        : "These findings are remembered. This project asks again only when new ones appear.",
      deny: zh ? "拒绝" : "Deny",
      allow: zh ? "已核对，允许" : "Reviewed, Allow",
      prefersDeny: true)
  }

  static func archive(taskID: String, reason: String, chinese zh: Bool = prefersChinese) -> ReviewContent {
    ReviewContent(
      kind: .archive,
      title: zh ? "旧任务确实停止了吗？" : "Has the old task stopped?",
      caption: zh ? "归档它的锁，才能派新任务" : "Archiving its lock allows new tasks",
      rows: [
        Row(label: zh ? "任务" : "Task", text: line(taskID)),
        Row(label: zh ? "原因" : "Reason", text: line(reason)),
        Row(label: zh ? "归档后" : "Archiving",
            text: zh ? "可以派新任务。不会停止旧任务、扩大授权，也不会删除提交和副本"
              : "Allows new tasks. It does not stop the old one, widen access, or delete commits or the copy."),
      ],
      warning: zh ? "原来的 MCP 进程已退出，无法确认 Gemini 是否还在执行。先看一眼 Gemini 窗口，不确定就保留锁。"
        : "The MCP process that started it has exited. Look at the Gemini window first. Keep the lock if unsure.",
      deny: zh ? "保留锁" : "Keep Lock",
      allow: zh ? "已停止，归档锁" : "Stopped, Archive Lock",
      prefersDeny: true)
  }
}
