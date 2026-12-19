// src/commands/version.ts と src/core/project/version-report.ts のテスト
import assert from "node:assert/strict";
import { test } from "node:test";
import { versionCommand } from "../../src/commands/version.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

const pkg = (v: string) => JSON.stringify({ dependencies: { "@tama-create/sf-tools": v } });

function world(env: Record<string, string> = {}) {
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args.join(" ");
            if (c.command === "npm") return result({ stdout: '{ "latest": "1.4.0", "next": "1.5.0-dev.1" }' });
            if (a === "show origin/main:sf-tools/config/branches.txt")
                return result({ stdout: "main\ndevelop\nstaging\n" });
            if (a.startsWith("for-each-ref"))
                return result({ stdout: "HEAD\nadmin\ndevelop\nmain\nJOB-1\nsystem-x\n" });
            if (a === "show origin/JOB-1:sf-tools/package.json") return result({ stdout: pkg("1.3.0") });
            if (a.startsWith("show origin/")) return result({ stdout: pkg("1.4.0") });
            return result();
        },
        [],
        env,
    );
    t.files.set("sf-tools/package.json", pkg("1.4.0"));
    return t;
}

test("version: 公開されている版・段階の版・作業ブランチの版を出す（1 行目は、版だけ）", async () => {
    const t = world({ SFT_ENTRY_VERSION: "1.2.0" });
    assert.equal(await versionCommand.run([], t.box), 0);
    assert.equal(t.out.length, 1);
    const err = t.err.join("\n");
    assert.match(err, /このパソコンの全体の sft: 1\.2\.0/);
    assert.match(err, /安定版（latest） 1\.4\.0 ／ 試験版（next） 1\.5\.0-dev\.1/);
    assert.match(err, /段階の版: develop 1\.4\.0 ／ staging 1\.4\.0 ／ main 1\.4\.0/);
    assert.match(err, /作業ブランチの版: JOB-1 1\.3\.0/);
    assert.doesNotMatch(err, /作業ブランチの版: (admin|system-x|HEAD)/);
});

test("version: AI 操作と GitHub Actions では、版の 1 行だけ（通信しない）", async () => {
    for (const env of [{ SF_TOOLS_AI: "1" }, { GITHUB_ACTIONS: "true" }] as Record<string, string>[]) {
        const t = world(env);
        assert.equal(await versionCommand.run([], t.box), 0);
        assert.equal(t.err.length, 0);
        assert.equal(t.calls.length, 0);
    }
});
