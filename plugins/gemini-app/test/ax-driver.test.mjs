import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SwiftAXDriver } from "../src/driver/ax-driver.mjs";

test("SwiftAXDriver handles numeric exit code without crashing on err.code.startsWith", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-app-ax-driver-test-"));
  const failScript = path.join(root, "fake-helper-fail.sh");
  const jsonErrScript = path.join(root, "fake-helper-json-err.sh");

  try {
    fs.writeFileSync(failScript, "#!/usr/bin/env bash\necho 'boom stderr' >&2\nexit 1\n", {
      mode: 0o755,
    });
    fs.writeFileSync(
      jsonErrScript,
      '#!/usr/bin/env bash\necho \'{"ok":false,"code":"AX_PERMISSION_DENIED","message":"no ax"}\'\nexit 1\n',
      { mode: 0o755 }
    );

    const driver1 = new SwiftAXDriver({ helperPath: failScript });
    await assert.rejects(() => driver1.preflight(), (err) => {
      assert.equal(err.code, "HELPER_EXEC_FAILED");
      assert.match(err.message, /boom stderr/);
      return true;
    });

    const driver2 = new SwiftAXDriver({ helperPath: jsonErrScript });
    await assert.rejects(() => driver2.preflight(), (err) => {
      assert.equal(err.code, "AX_PERMISSION_DENIED");
      assert.equal(err.message, "no ax");
      return true;
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("review can outlast command timeout, but unanswered approval expires", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"review-"));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const helperPath = path.join(dir,"stub");
  fs.writeFileSync(helperPath, '#!/bin/sh\nsleep 0.25\necho REVIEW_ALLOWED >&2\necho \'{"ok":true}\'\n',{mode:0o700});
  const driver = new SwiftAXDriver({helperPath,commandTimeoutMs:50,reviewTimeoutMs:15000});
  let approved = 0;
  await driver.runHelper("dispatch",[],()=>approved++);
  assert.equal(approved,1);
  driver.reviewTimeoutMs = 35;
  await assert.rejects(driver.runHelper("feedback",[],()=>approved++),{code:"HELPER_REVIEW_EXPIRED"});
  assert.equal(approved,1);
});

test("a manual folder review pauses and resumes the same approved transfer", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"folder-review-"));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const helperPath = path.join(dir,"stub");
  fs.writeFileSync(helperPath, '#!/bin/sh\nprintf "REVIEW_ALLOWED\\nREVIEW_FOLDER\\nREVIEW_CLOSED\\n" >&2\necho \'{"ok":true,"state":"running"}\'\n',{mode:0o700});
  const driver = new SwiftAXDriver({helperPath});
  const phases = [];
  const result = await driver.runHelper("dispatch", [], phase => phases.push(phase ?? "dispatching"));
  assert.deepEqual(phases,["dispatching","folder","dispatching"]);
  assert.equal(result.state,"running");
});

test("the helper skips its dialog only for a stored approval and reports an always decision", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"scope-"));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const helperPath = path.join(dir,"stub");
  fs.writeFileSync(helperPath, `#!/bin/sh\necho "$@" >> "${dir}/args"\necho REVIEW_ALLOWED_ALWAYS >&2\necho '{"ok":true,"state":"running"}'\n`,{mode:0o700});
  const driver = new SwiftAXDriver({helperPath});
  const phases = [];
  const task = {taskId:"gt_x",sourceRepo:"/a",workspacePath:"/b",promptText:"p",onAllowed:p => phases.push(p)};
  await driver.dispatch(task);
  await driver.feedback({...task,approved:true});
  assert.deepEqual(phases,["always","always"]);
  const [first,second] = fs.readFileSync(path.join(dir,"args"),"utf8").trim().split("\n");
  assert.doesNotMatch(first,/--approved/);
  assert.match(second,/--approved true/);
});
