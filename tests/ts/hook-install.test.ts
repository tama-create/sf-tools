import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HOOK_ENTRY, HOOK_MARKER, hookScript, hookVersionProblem, runHookInstall, runHookRemove } from "../../src/core/hook-install.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

const deps = (made: string[] = []) => ({ nodePath: "/opt/node's/bin/node", makeExecutable: (p: string) => void made.push(p) });

test("目印はシェル版（lib/common.sh の SF_HOOK_MARKER）と同じ", () => {
  assert.match(readFileSync("lib/common.sh", "utf8"), new RegExp(`SF_HOOK_MARKER="${HOOK_MARKER}"`));
});

test("フックの中身は sh として正しく、node の場所の ' も崩れない", () => {
  const s = hookScript("pre-push", "/opt/node's/bin/node");
  assert.ok(s.includes(HOOK_MARKER));
  assert.ok(s.includes(`exec "$NODE" "$ENTRY" hook run pre-push "$@"`));
  assert.equal(spawnSync("sh", ["-n", "-c", s]).status, 0);
});

test("install: 2 つのフックを書き、husky の core.hooksPath を外す", async () => {
  const made: string[] = [];
  let unset = false;
  const t = fakeToolbox((c) => {
    const a = c.args.join(" ");
    if (a === "config --local core.hooksPath") return result({ stdout: ".husky\n" });
    if (a.includes("--unset")) {
      unset = true;
      return result();
    }
    return result({ code: 1 });
  });
  t.files.set(".git/HEAD", "ref");
  t.files.set(HOOK_ENTRY, "");
  assert.equal(await runHookInstall(t.box, deps(made)), 0);
  assert.equal(unset, true);
  assert.deepEqual(made, [".git/hooks/pre-commit", ".git/hooks/pre-push"]);
  assert.match(t.files.get(".git/hooks/pre-commit") ?? "", /hook run pre-commit/);
});

test("install: 入口がなければ入れない（コミットを止めないため）", async () => {
  const t = fakeToolbox();
  t.files.set(".git/HEAD", "ref");
  assert.equal(await runHookInstall(t.box, deps()), 1);
  assert.equal(t.files.has(".git/hooks/pre-push"), false);
});

test("install: ほかの core.hooksPath は警告する", async () => {
  const t = fakeToolbox((c) => (c.args.join(" ") === "config core.hooksPath" ? result({ stdout: "x/hooks\n" }) : result({ code: 1 })));
  t.files.set(".git/HEAD", "ref");
  t.files.set(HOOK_ENTRY, "");
  assert.equal(await runHookInstall(t.box, deps()), 0);
  assert.match(t.err.join("\n"), /git は \.git\/hooks\/ を使いません/);
});

test("remove: 目印のある pre-push だけを消し、pre-commit は残す", () => {
  const t = fakeToolbox();
  t.files.set(".git/HEAD", "ref");
  t.files.set(".git/hooks/pre-push", hookScript("pre-push", "node"));
  t.files.set(".git/hooks/pre-commit", hookScript("pre-commit", "node"));
  assert.equal(runHookRemove(t.box), 0);
  assert.equal(t.files.has(".git/hooks/pre-push"), false);
  assert.equal(t.files.has(".git/hooks/pre-commit"), true);
});

test("remove: 目印のないフックは消さない", () => {
  const t = fakeToolbox();
  t.files.set(".git/HEAD", "ref");
  t.files.set(".git/hooks/pre-push", "#!/bin/sh\necho mine\n");
  assert.equal(runHookRemove(t.box), 0);
  assert.equal(t.files.has(".git/hooks/pre-push"), true);
});

const LOCK = "sf-tools/package-lock.json";
const INSTALLED = "sf-tools/node_modules/@tama-create/sf-tools/package.json";
const lockOf = (v: string) => JSON.stringify({ packages: { "node_modules/@tama-create/sf-tools": { version: v } } });

test("版の確認: 固定がなければ比べない・同じなら進む", () => {
  const t = fakeToolbox();
  assert.equal(hookVersionProblem(t.box), null);
  t.files.set(LOCK, lockOf("1.2.3"));
  t.files.set(INSTALLED, JSON.stringify({ version: "1.2.3" }));
  assert.equal(hookVersionProblem(t.box), null);
});

test("版の確認: 違う・入っていない・壊れていれば止める", () => {
  const t = fakeToolbox();
  t.files.set(LOCK, lockOf("1.2.3"));
  assert.match(hookVersionProblem(t.box) ?? "", /がありません/);
  t.files.set(INSTALLED, JSON.stringify({ version: "1.2.2" }));
  assert.match(hookVersionProblem(t.box) ?? "", /入っている版は 1\.2\.2/);
  t.files.set(LOCK, "{");
  assert.match(hookVersionProblem(t.box) ?? "", /JSON として読めません/);
});
