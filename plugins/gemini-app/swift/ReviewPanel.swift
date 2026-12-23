import AppKit

/// A panel is never the key window until its text is clicked, and macOS draws
/// standard buttons gray in such a window. This one keeps its emphasis.
final class ReviewButton: NSButton {
  private let isProminent: Bool
  private var isHovered = false { didSet { needsDisplay = true } }

  init(title: String, isProminent: Bool) {
    self.isProminent = isProminent
    super.init(frame: .zero)
    self.title = title
    isBordered = false
    font = .systemFont(ofSize: 13, weight: isProminent ? .semibold : .medium)
    focusRingType = .exterior
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("Not used") }

  override var intrinsicContentSize: NSSize {
    NSSize(width: max(84, attributedTitle.size().width + 34), height: ReviewPanel.buttonHeight)
  }

  /// One click is enough although another app stays active.
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
  }

  override func mouseEntered(with event: NSEvent) { isHovered = true }
  override func mouseExited(with event: NSEvent) { isHovered = false }

  private var shape: NSBezierPath { NSBezierPath(roundedRect: bounds, xRadius: 8, yRadius: 8) }
  override var focusRingMaskBounds: NSRect { bounds }
  override func drawFocusRingMask() { shape.fill() }

  override func draw(_ dirtyRect: NSRect) {
    let strength: CGFloat = isHighlighted ? 0.22 : (isHovered && isEnabled ? 0.1 : 0)
    let accent = NSColor.controlAccentColor
    let fill = isProminent ? accent.blended(withFraction: strength, of: .black) ?? accent
      : ReviewPanel.quietFill(0.09 + strength / 2)
    fill.withAlphaComponent(fill.alphaComponent * (isEnabled ? 1 : 0.45)).setFill()
    shape.fill()
    let text = NSAttributedString(string: title, attributes: [
      .font: font as Any,
      .foregroundColor: (isProminent ? NSColor.white : .labelColor).withAlphaComponent(isEnabled ? 1 : 0.6),
    ])
    let size = text.size()
    text.draw(at: NSPoint(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2))
  }
}

/// Lays out from the top, so that a long dialog opens at its title.
private final class TopDownStackView: NSStackView {
  override var isFlipped: Bool { true }
}

/// The local approval dialog. It appears in the middle of the screen above other
/// windows and leaves the keyboard with the user's app.
final class ReviewPanel: NSPanel {
  enum Choice { case deny, once, always }

  private static let width: CGFloat = 432
  private static let padding: CGFloat = 20
  private static let labelWidth: CGFloat = 92
  fileprivate static let buttonHeight: CGFloat = 32
  private static let footerGap: CGFloat = 14
  private static var footerHeight: CGFloat { footerGap + buttonHeight + padding }
  /// A panel can appear under a click that was meant for another window.
  private static let allowDelay: TimeInterval = 0.9

  private let content: ReviewContent
  private var choice: Choice?
  private var detailsView: NSView?
  private let maxHeight: CGFloat
  private let body = TopDownStackView()
  private let bodyScroll = NSScrollView()
  private lazy var bodyHeight = bodyScroll.heightAnchor.constraint(equalToConstant: 100)
  let denyButton: ReviewButton
  let allowButton: ReviewButton
  private(set) var alwaysBox: NSButton?
  private(set) var detailsButton: NSButton?

  var choiceWhenAllowed: Choice { alwaysBox?.state == .on ? .always : .once }

  init(_ content: ReviewContent, maxHeight: CGFloat = ReviewPanel.screenArea.height - 32) {
    self.content = content
    self.maxHeight = maxHeight
    denyButton = ReviewButton(title: content.deny, isProminent: content.prefersDeny)
    allowButton = ReviewButton(title: content.allow, isProminent: !content.prefersDeny)
    super.init(
      contentRect: NSRect(x: 0, y: 0, width: Self.width, height: 300),
      styleMask: [.titled, .fullSizeContentView, .nonactivatingPanel], backing: .buffered, defer: true)
    title = content.title
    titleVisibility = .hidden
    titlebarAppearsTransparent = true
    isMovableByWindowBackground = true
    isReleasedWhenClosed = false
    hidesOnDeactivate = false
    becomesKeyOnlyIfNeeded = true
    level = .floating
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    denyButton.keyEquivalent = "\r"
    allowButton.isEnabled = false
    for (button, action) in [(denyButton, #selector(pressDeny)), (allowButton, #selector(pressAllow))] {
      button.target = self
      button.action = action
    }
    contentView = makeContent()
    fit()
  }

  /// Escape refuses, like Return.
  override func cancelOperation(_ sender: Any?) { finish(.deny) }

  // MARK: Decision

  /// Shows the panel until the user decides. Refuses if the caller is gone.
  func ask(whileNeeded isNeeded: @escaping () -> Bool = { true }) -> Choice {
    place()
    orderFrontRegardless()
    let watcher = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
      if !isNeeded() { self?.finish(.deny) }
    }
    let delay = Timer(timeInterval: Self.allowDelay, repeats: false) { [weak self] _ in self?.unlock() }
    for timer in [watcher, delay] { RunLoop.main.add(timer, forMode: .common) }
    defer {
      watcher.invalidate()
      delay.invalidate()
      orderOut(nil)
    }
    return waitForChoice()
  }

  /// `NSApplication.run` would bring this process to the front as it starts,
  /// and a modal session would take the keyboard.
  private func waitForChoice() -> Choice {
    let application = NSApplication.shared
    while true {
      if let choice { return choice }
      autoreleasepool {
        if let event = application.nextEvent(
          matching: .any, until: Date().addingTimeInterval(0.2), inMode: .default, dequeue: true) {
          application.sendEvent(event)
        }
      }
    }
  }

  /// From here on a click is meant for this dialog.
  func unlock() {
    allowButton.isEnabled = true
    alwaysBox?.isEnabled = true
  }

  private func finish(_ answer: Choice) { choice = answer }

  @objc private func pressDeny() { finish(.deny) }
  @objc private func pressAllow() { finish(choiceWhenAllowed) }

  @objc private func toggleAlways() {
    allowButton.title = choiceWhenAllowed == .always ? content.always?.allow ?? content.allow : content.allow
    allowButton.invalidateIntrinsicContentSize()
  }

  @objc private func toggleDetails() {
    guard let details = detailsView, let button = detailsButton else { return }
    details.isHidden.toggle()
    button.image = Self.symbol(details.isHidden ? "chevron.right" : "chevron.down", size: 10)
    fit()
    if !details.isHidden { details.scrollToVisible(details.bounds) }
  }

  // MARK: Placement

  /// The screen that the user looks at.
  static var screenArea: NSRect {
    let pointer = NSEvent.mouseLocation
    let screen = NSScreen.screens.first { $0.frame.contains(pointer) } ?? NSScreen.main
    return screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 700)
  }

  /// Resizes to the content. The top edge stays where it is. If the content is
  /// too tall it scrolls, while the buttons stay in place below it.
  private func fit() {
    guard let view = contentView else { return }
    body.layoutSubtreeIfNeeded()
    let natural = body.fittingSize.height
    bodyHeight.constant = min(natural, maxHeight - Self.footerHeight)
    bodyScroll.hasVerticalScroller = natural > bodyHeight.constant
    view.layoutSubtreeIfNeeded()
    let size = frameRect(forContentRect: NSRect(origin: .zero, size: view.fittingSize)).size
    let top = frame.maxY
    setFrame(NSRect(x: frame.minX, y: top - size.height, width: size.width, height: size.height), display: true)
    if isVisible, let area = screen?.visibleFrame, frame.minY < area.minY {
      setFrameOrigin(NSPoint(x: frame.minX, y: area.minY))
    }
  }

  private func place() { setFrameOrigin(Self.centered(frame.size, in: Self.screenArea)) }

  static func centered(_ size: NSSize, in area: NSRect) -> NSPoint {
    NSPoint(x: (area.midX - size.width / 2).rounded(), y: (area.midY - size.height / 2).rounded())
  }
}

// MARK: - Layout

extension ReviewPanel {
  private var innerWidth: CGFloat { Self.width - 2 * Self.padding }

  /// The scrolling text and, below it, the row of buttons.
  private func makeContent() -> NSView {
    fillBody()
    bodyScroll.drawsBackground = false
    // Always visible when needed, so that nobody misses the rest of the text.
    bodyScroll.scrollerStyle = .legacy
    bodyScroll.horizontalScrollElasticity = .none
    bodyScroll.automaticallyAdjustsContentInsets = false
    bodyScroll.documentView = body
    let buttons = makeButtons()
    let root = NSView()
    for view in [body, bodyScroll, buttons] { view.translatesAutoresizingMaskIntoConstraints = false }
    root.addSubview(bodyScroll)
    root.addSubview(buttons)
    NSLayoutConstraint.activate([
      root.widthAnchor.constraint(equalToConstant: Self.width),
      body.topAnchor.constraint(equalTo: bodyScroll.contentView.topAnchor),
      body.leadingAnchor.constraint(equalTo: bodyScroll.contentView.leadingAnchor),
      body.widthAnchor.constraint(equalToConstant: Self.width),
      bodyScroll.topAnchor.constraint(equalTo: root.topAnchor),
      bodyScroll.leadingAnchor.constraint(equalTo: root.leadingAnchor),
      bodyScroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
      bodyHeight,
      buttons.topAnchor.constraint(equalTo: bodyScroll.bottomAnchor, constant: Self.footerGap),
      buttons.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: Self.padding),
      buttons.heightAnchor.constraint(equalToConstant: Self.buttonHeight),
      buttons.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -Self.padding),
    ])
    return root
  }

  private func fillBody() {
    body.orientation = .vertical
    body.alignment = .leading
    body.spacing = 0
    body.edgeInsets = NSEdgeInsets(top: Self.padding, left: Self.padding, bottom: 4, right: Self.padding)
    func add(_ view: NSView, after gap: CGFloat) {
      if let last = body.arrangedSubviews.last { body.setCustomSpacing(gap, after: last) }
      body.addArrangedSubview(view)
    }

    add(makeHeader(), after: 0)
    add(Self.label(content.title, size: 17, weight: .semibold, width: innerWidth), after: 12)
    add(Self.label(content.caption, size: 11.5, color: Self.supportingText, width: innerWidth), after: 3)
    if let message = content.message { add(makeMessage(message), after: 14) }
    add(makeRows(), after: 14)
    if let list = content.list {
      let scroll = makeScroll(list, monospaced: true)
      scroll.heightAnchor.constraint(equalToConstant: 118).isActive = true
      add(scroll, after: 10)
    }
    add(makeWarning(), after: 14)
    if let always = content.always { add(makeAlways(always), after: 14) }
    if !content.note.isEmpty {
      add(Self.label(content.note, size: 11.5, color: Self.supportingText, width: innerWidth), after: 12)
    }
    if let details = content.details { add(makeDetails(details), after: 10) }
  }

  /// Shows where the data goes: from the project to Gemini, or nowhere yet.
  private func makeHeader() -> NSView {
    let folder = Self.picture(NSWorkspace.shared.icon(for: .folder), size: 34)
    let views: [NSView]
    switch content.kind {
    case .transfer:
      let arrow = NSImageView(image: Self.symbol("arrow.right", size: 13) ?? NSImage())
      arrow.contentTintColor = .tertiaryLabelColor
      let gemini = NSWorkspace.shared.urlForApplication(withBundleIdentifier: GeminiAXConstants.bundleIdentifier)
        .map { NSWorkspace.shared.icon(forFile: $0.path) } ?? Self.symbol("sparkles", size: 24) ?? NSImage()
      views = [folder, arrow, Self.picture(gemini, size: 34)]
    case .inspection:
      views = [folder]
    case .credentials:
      views = [Self.tinted("key.fill", .systemOrange)]
    case .archive:
      views = [Self.tinted("archivebox.fill", .systemOrange)]
    }
    let spacer = NSView()
    spacer.setContentHuggingPriority(.init(1), for: .horizontal)
    let source = Self.label("Gemini App MCP", size: 11, weight: .medium, color: Self.supportingText, width: 160)
    let row = NSStackView(views: views + [spacer, source])
    row.spacing = 7
    row.widthAnchor.constraint(equalToConstant: innerWidth).isActive = true
    return row
  }

  /// The only part that differs from one request to the next.
  private func makeMessage(_ message: String) -> NSView {
    let inset: CGFloat = 12
    let body = NSStackView(views: [
      Self.label(content.messageLabel, size: 11, weight: .medium, color: Self.supportingText, width: innerWidth - 2 * inset),
      Self.label(message, size: 13.5, width: innerWidth - 2 * inset, selectable: true),
    ])
    body.orientation = .vertical
    body.alignment = .leading
    body.spacing = 3
    return Self.card(body, inset: inset, width: innerWidth, fill: Self.quietFill(0.055))
  }

  private func makeRows() -> NSView {
    let textWidth = innerWidth - Self.labelWidth - 10
    let rows = content.rows.map { row -> [NSView] in
      [Self.label(row.label, size: 12, color: Self.supportingText, width: Self.labelWidth),
       Self.label(row.text, size: 12, width: textWidth)]
    }
    let grid = NSGridView(views: rows)
    grid.rowSpacing = 7
    grid.columnSpacing = 10
    grid.rowAlignment = .firstBaseline
    grid.column(at: 0).width = Self.labelWidth
    grid.column(at: 1).width = textWidth
    return grid
  }

  private func makeWarning() -> NSView {
    let icon = NSImageView(image: Self.symbol("exclamationmark.triangle.fill", size: 12) ?? NSImage())
    icon.contentTintColor = .systemOrange
    icon.setContentHuggingPriority(.required, for: .horizontal)
    let row = NSStackView(views: [icon, Self.label(content.warning, size: 12, weight: .medium, width: innerWidth - 46)])
    row.alignment = .firstBaseline
    row.spacing = 7
    return Self.card(row, inset: 10, width: innerWidth, fill: NSColor.systemOrange.withAlphaComponent(0.13))
  }

  private func makeAlways(_ always: ReviewContent.Always) -> NSView {
    let box = NSButton(checkboxWithTitle: always.title, target: self, action: #selector(toggleAlways))
    box.font = .systemFont(ofSize: 12.5)
    box.state = .off
    box.isEnabled = false
    alwaysBox = box
    let explanation = Self.label(always.explanation, size: 11.5, color: Self.supportingText, width: innerWidth - 20)
    let indented = NSStackView(views: [explanation])
    indented.edgeInsets = NSEdgeInsets(top: 0, left: 20, bottom: 0, right: 0)
    let stack = NSStackView(views: [box, indented])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 3
    return stack
  }

  private func makeDetails(_ text: String) -> NSView {
    let button = NSButton(title: content.detailsTitle, target: self, action: #selector(toggleDetails))
    button.isBordered = false
    button.font = .systemFont(ofSize: 12, weight: .medium)
    button.contentTintColor = .linkColor
    button.image = Self.symbol("chevron.right", size: 10)
    button.imagePosition = .imageLeading
    detailsButton = button
    let scroll = makeScroll(text, monospaced: false)
    scroll.heightAnchor.constraint(equalToConstant: 168).isActive = true
    scroll.isHidden = true
    detailsView = scroll
    let stack = NSStackView(views: [button, scroll])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 8
    return stack
  }

  private func makeButtons() -> NSView {
    let spacer = NSView()
    spacer.setContentHuggingPriority(.init(1), for: .horizontal)
    let row = NSStackView(views: [spacer, denyButton, allowButton])
    row.spacing = 8
    row.widthAnchor.constraint(equalToConstant: innerWidth).isActive = true
    return row
  }

  private func makeScroll(_ text: String, monospaced: Bool) -> NSScrollView {
    let scroll = NSTextView.scrollableTextView()
    scroll.borderType = .lineBorder
    // Always visible, so that a long list is not mistaken for a complete one.
    scroll.scrollerStyle = .legacy
    if let view = scroll.documentView as? NSTextView {
      view.isEditable = false
      view.font = monospaced ? .monospacedSystemFont(ofSize: 11, weight: .regular) : .systemFont(ofSize: 12)
      view.textContainerInset = NSSize(width: 4, height: 6)
      view.string = text
    }
    scroll.widthAnchor.constraint(equalToConstant: innerWidth).isActive = true
    return scroll
  }

  // MARK: Pieces

  /// Explanations. The system's secondary color is too faint at these sizes.
  static let supportingText = NSColor(name: nil) { look in
    look.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
      ? NSColor(white: 1, alpha: 0.72) : NSColor(white: 0, alpha: 0.68)
  }

  /// A gray that follows the appearance. Dark windows need a stronger one.
  static func quietFill(_ strength: CGFloat) -> NSColor {
    NSColor(name: nil) { look in
      look.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        ? NSColor(white: 1, alpha: strength * 1.6) : NSColor(white: 0, alpha: strength)
    }
  }

  private static func label(
    _ text: String, size: CGFloat, weight: NSFont.Weight = .regular, color: NSColor = .labelColor,
    width: CGFloat, selectable: Bool = false
  ) -> NSTextField {
    let field = NSTextField(wrappingLabelWithString: text)
    field.font = .systemFont(ofSize: size, weight: weight)
    field.textColor = color
    field.isSelectable = selectable
    field.preferredMaxLayoutWidth = width
    // Paths have no spaces to wrap at.
    field.lineBreakMode = .byCharWrapping
    if !text.contains("/") { field.lineBreakMode = .byWordWrapping }
    return field
  }

  private static func card(_ view: NSView, inset: CGFloat, width: CGFloat, fill: NSColor) -> NSView {
    let box = NSBox()
    box.boxType = .custom
    box.borderWidth = 0
    box.cornerRadius = 9
    box.fillColor = fill
    box.contentViewMargins = .zero
    view.translatesAutoresizingMaskIntoConstraints = false
    let holder = NSView()
    holder.addSubview(view)
    NSLayoutConstraint.activate([
      view.topAnchor.constraint(equalTo: holder.topAnchor, constant: inset),
      view.bottomAnchor.constraint(equalTo: holder.bottomAnchor, constant: -inset),
      view.leadingAnchor.constraint(equalTo: holder.leadingAnchor, constant: inset),
      view.trailingAnchor.constraint(lessThanOrEqualTo: holder.trailingAnchor, constant: -inset),
    ])
    box.contentView = holder
    box.widthAnchor.constraint(equalToConstant: width).isActive = true
    return box
  }

  private static func picture(_ image: NSImage, size: CGFloat) -> NSImageView {
    let view = NSImageView(image: image)
    view.imageScaling = .scaleProportionallyUpOrDown
    view.widthAnchor.constraint(equalToConstant: size).isActive = true
    view.heightAnchor.constraint(equalToConstant: size).isActive = true
    return view
  }

  private static func tinted(_ name: String, _ color: NSColor) -> NSImageView {
    let view = NSImageView(image: symbol(name, size: 24) ?? NSImage())
    view.contentTintColor = color
    view.heightAnchor.constraint(equalToConstant: 34).isActive = true
    return view
  }

  private static func symbol(_ name: String, size: CGFloat) -> NSImage? {
    NSImage(systemSymbolName: name, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: size, weight: .semibold))
  }
}
