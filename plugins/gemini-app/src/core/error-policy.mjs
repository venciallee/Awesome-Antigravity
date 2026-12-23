// Steps that prepare the Gemini window. Each one fails before any request text
// is written, so the same request may be tried again.
const BEFORE_SEND = new Set([
  "UI_BUSY", "UI_TIMEOUT", "SETUP_TIMEOUT", "GEMINI_BUSY", "FOCUS_REQUIRED", "CONVERSATION_MISMATCH",
  "NEW_CONVERSATION_BUTTON_NOT_FOUND", "NEW_CONVERSATION_PRESS_FAILED", "ASSIGN_MODE_NOT_FOUND",
  "FOLDER_BUTTON_NOT_FOUND", "FOLDER_PRESS_FAILED", "ADD_FOLDER_ITEM_NOT_FOUND", "ADD_FOLDER_PRESS_FAILED",
  "OPEN_PANEL_NOT_FOUND", "PANEL_CHANGED", "PATH_TEXT_FIELD_NOT_FOUND", "PATH_SET_FAILED", "PATH_MISMATCH",
  "FOLDER_SELECTION_MISMATCH", "OK_BUTTON_NOT_FOUND", "OK_BUTTON_PRESS_FAILED",
  "WORKSPACE_VERIFICATION_FAILED", "ASSIGN_INPUT_NOT_FOUND",
]);

// The caller can correct these alone.
const FIX_REQUEST = new Set([
  "INVALID_PROMPT", "INVALID_FEEDBACK", "INVALID_BASE_REF", "INVALID_REPO_PATH", "INVALID_TASK_ID",
  "TASK_NOT_FOUND", "TASK_ID_REQUIRED", "TASK_STILL_RUNNING", "PREFLIGHT_REQUIRED",
]);

export const nothingSent = code => BEFORE_SEND.has(code);

export function errorDecision(code) {
  if (code === "USER_DECLINED") return {decision:"declined", retry:false};
  if (nothingSent(code)) return {decision:"retry_allowed", retry:true, nothing_sent:true};
  if (FIX_REQUEST.has(code)) return {decision:"fix_request", retry:true};
  return {decision:"user_review_required", retry:false};
}

export function formatDesktopReadinessError(err) {
  const code = err?.code || "HELPER_ERROR";
  if (code === "AX_PERMISSION_DENIED") {
    const remediation = {
      reason: "macOS Accessibility permission is required for the launching host app to inspect the Gemini Mac window and show the native transfer approval dialog.",
      settings_pane_en: "System Settings > Privacy & Security > Accessibility",
      settings_pane_zh: "系统设置 > 隐私与安全 > 设备控制和数据访问（旧版 macOS 为「辅助功能」）",
      open_settings_command: 'open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"',
      steps: [
        "Open Privacy & Security > Accessibility (macOS 26/27 Chinese: 隐私与安全 > 设备控制和数据访问).",
        "Enable the launching host app (for example, Antigravity, Codex, Claude Code, or your terminal).",
        "Restart the host app or reconnect the gemini-app MCP server so the new permission takes effect, then retry.",
      ],
    };
    const wrapped = new Error(
      "macOS Accessibility permission is missing for the launching host app. No approval dialog was shown and nothing was sent. " +
      "Enable the host app in System Settings > Privacy & Security > Accessibility " +
      "(macOS 26/27 Chinese: 系统设置 > 隐私与安全 > 设备控制和数据访问), restart the host app, then retry."
    );
    wrapped.code = "AX_PERMISSION_DENIED";
    wrapped.remediation = remediation;
    return wrapped;
  }
  if (code === "GEMINI_APP_NOT_RUNNING") {
    const wrapped = new Error(
      "Gemini Mac app is not running. Open and sign in to Gemini.app locally, then retry."
    );
    wrapped.code = "GEMINI_APP_NOT_RUNNING";
    wrapped.remediation = {
      reason: "Gemini Mac app must be running and signed in before a task or follow-up can be delivered.",
      steps: [
        "Open Gemini.app from Applications and confirm you are signed in.",
        "Retry the request after Gemini.app finishes loading.",
      ],
    };
    return wrapped;
  }
  if (code === "GEMINI_WINDOW_NOT_FOUND") {
    const wrapped = new Error(
      "No accessible Gemini Mac window was found. Open a Gemini.app window and retry."
    );
    wrapped.code = "GEMINI_WINDOW_NOT_FOUND";
    wrapped.remediation = {
      reason: "Gemini.app is running, but no visible window is available to receive the task.",
      steps: [
        "Bring Gemini.app to the foreground or open a window in Gemini.app.",
        "Retry the request.",
      ],
    };
    return wrapped;
  }
  return err;
}
