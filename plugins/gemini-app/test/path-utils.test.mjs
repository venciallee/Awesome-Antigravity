import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalizePath,
  isExactFolderAccessDialogMatch,
  pathsEquivalent,
  stripBidiMarks,
} from "../src/core/path-utils.mjs";

test("stripBidiMarks removes U+2066..U+2069 isolates and bidi marks", () => {
  const raw = "允许 Gemini 访问文件夹 \u2066/tmp/task-1/repo\u2069？\u200E";
  assert.equal(stripBidiMarks(raw), "允许 Gemini 访问文件夹 /tmp/task-1/repo？");
});

test("canonicalizePath and pathsEquivalent unify /private/tmp and /tmp", () => {
  assert.equal(canonicalizePath("/private/tmp/gemini/ws/"), "/tmp/gemini/ws");
  assert.equal(canonicalizePath("\u2066/tmp/gemini/ws\u2069"), "/tmp/gemini/ws");
  assert.equal(pathsEquivalent("/private/tmp/gemini/ws", "/tmp/gemini/ws"), true);
  assert.equal(pathsEquivalent("/private/tmp/gemini/ws", "/tmp/gemini/ws2"), false);
});

test("isExactFolderAccessDialogMatch approves exact workspace with U+2066..U+2069 and /tmp display", () => {
  const workspace = "/private/tmp/gemini-ws/gt_123/repo";
  const dialog = "允许 Gemini 访问文件夹「\u2066/tmp/gemini-ws/gt_123/repo\u2069」吗？";
  const res = isExactFolderAccessDialogMatch(dialog, workspace);
  assert.equal(res.matched, true);
  assert.equal(res.matchedPath, "/tmp/gemini-ws/gt_123/repo");
});

test("isExactFolderAccessDialogMatch supports English folder access prompt", () => {
  const workspace = "/private/tmp/gemini-ws/gt_456/repo";
  const dialog = "Allow Gemini to access folder \"/tmp/gemini-ws/gt_456/repo\"?";
  const res = isExactFolderAccessDialogMatch(dialog, workspace);
  assert.equal(res.matched, true);
});

test("isExactFolderAccessDialogMatch rejects prefix, parent, child, and other directories", () => {
  const workspace = "/private/tmp/gemini-ws/gt_123/repo";

  const siblingPrefix = "允许 Gemini 访问文件夹「/tmp/gemini-ws/gt_123/repo2」吗？";
  assert.equal(isExactFolderAccessDialogMatch(siblingPrefix, workspace).matched, false);

  const parentDir = "允许 Gemini 访问文件夹「/tmp/gemini-ws/gt_123」吗？";
  assert.equal(isExactFolderAccessDialogMatch(parentDir, workspace).matched, false);

  const childDir = "允许 Gemini 访问文件夹「/tmp/gemini-ws/gt_123/repo/src」吗？";
  assert.equal(isExactFolderAccessDialogMatch(childDir, workspace).matched, false);
});

test("isExactFolderAccessDialogMatch rejects high-risk command or push dialogs even with exact path", () => {
  const workspace = "/private/tmp/gemini-ws/gt_123/repo";

  const shellCmd = "允许运行命令访问文件夹 /tmp/gemini-ws/gt_123/repo 吗？";
  const shellRes = isExactFolderAccessDialogMatch(shellCmd, workspace);
  assert.equal(shellRes.matched, false);
  assert.equal(shellRes.reason, "high_risk_dialog_cue");

  const pushCmd = "Allow git push from folder /tmp/gemini-ws/gt_123/repo?";
  const pushRes = isExactFolderAccessDialogMatch(pushCmd, workspace);
  assert.equal(pushRes.matched, false);
  assert.equal(pushRes.reason, "high_risk_dialog_cue");
});
