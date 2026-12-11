// src/core/daily/status.ts と src/commands/status.ts のテスト（VS Code の拡張機能に出す状況: 読み取りだけ・毎回読み直す）
import assert from "node:assert/strict";
import { test } from "node:test";
import { statusCommand } from "../../src/commands/status.ts";
import { buildStatus } from "../../src/core/daily/status.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

const GIT = "# branch.oid abc123\n# branch.head feature/x\n1 .M N... 100644 100644 100644 a b src/a.ts\n? new.txt\n";

test("状況: ブランチ・変更の数・組織・デバッグログの状態と警告を、読んだ内容から作る", () => {
    const s = buildStatus({
        gitStatus: GIT,
        sfConfig: '{"target-org":"my-dev"}',
        apexStatus: "STATE=on\nWARNING=もうすぐ切れます\n",
    });
    assert.deepEqual(s, {
        v: 1,
        branch: "feature/x",
        org: "my-dev",
        changes: 2,
        logState: "on",
        logWarning: "もうすぐ切れます",
    });
});

test("状況: 読めないものは空。detached は、ブランチが空。画面を崩す文字は掃除する", () => {
    const s = buildStatus({
        gitStatus: "# branch.head (detached)\n",
        sfConfig: '{"target-org":"a\\u202eb"}',
        apexStatus: null,
    });
    assert.deepEqual(s, { v: 1, branch: "", org: "ab", changes: 0, logState: "", logWarning: "" });
    assert.equal(buildStatus({ gitStatus: "", sfConfig: "壊れた", apexStatus: null }).org, "");
});

test("sft status --json: JSON を 1 つ出す。git は --no-optional-locks で動かす（index を書き換えない）。引数が違えば、エラー", async () => {
    const t = fakeToolbox((call) => (call.command === "git" ? result({ stdout: GIT }) : result()));
    t.files.set(".sf/config.json", '{"target-org":"o1"}');
    assert.equal(await statusCommand.run(["--json"], t.box), 0);
    assert.equal(JSON.parse(t.out.join("\n")).org, "o1");
    const git = t.calls.find((c) => c.command === "git");
    assert.deepEqual(git?.args.slice(0, 2), ["--no-optional-locks", "status"]);
    assert.equal(await statusCommand.run([], t.box), 1);
    assert.equal(statusCommand.readOnly, true);
});

test("sft status --json: git が失敗しても、落ちない（ブランチなしの状況を出す）", async () => {
    const t = fakeToolbox((call) => (call.command === "git" ? result({ code: 128 }) : result()));
    assert.equal(await statusCommand.run(["--json"], t.box), 0);
    assert.equal(JSON.parse(t.out.join("\n")).branch, "");
});
