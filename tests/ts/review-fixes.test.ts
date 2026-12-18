// 独立レビューで直した欠陥の、再発を防ぐテスト（どのファイルにも属さない小さなものをまとめる）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { validateCommentBody } from "../../src/core/ci/ci-validate-steps.ts";
import { createAsk, forgetSpentAnswers } from "../../src/core/shared/ai-answers.ts";
import { releaseBranchName } from "../../src/core/shared/branches.ts";
import { realToolbox } from "../../src/io/toolbox.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

test("branch_name.txt: release/ の下を指せない値は使わない", () => {
    assert.equal(releaseBranchName("feature/a\r\n"), "feature/a");
    for (const bad of ["", ".", "..", "../x", "a/../b", "/a", "a//b", "C:x", "a\\b"])
        assert.equal(releaseBranchName(bad), null, bad);
});

test("AI の答えは、入力の部品が別でも、1 回の実行で 1 回だけ", async () => {
    forgetSpentAnswers();
    const env = { SF_TOOLS_AI: "1", SF_TOOLS_ANSWERS: "deploy.force=y" };
    const ask = () => createAsk(fakeToolbox(undefined, [], env).box, "deploy", async () => "no");
    assert.equal(await ask()("deploy.force", "?"), "yes");
    assert.equal(await ask()("deploy.force", "?"), "need");
    forgetSpentAnswers();
});

test("PR のコメント: ログの中の秘密を伏せ、``` があっても囲みが閉じない", () => {
    const token = `ghp_${"a".repeat(36)}`;
    const body = validateCommentBody({ head: "h", base: "b", sha: "s", exitCode: "1", log: `${token}\n\`\`\`` });
    assert.equal(body.includes(token), false);
    assert.match(body, /^````$/m);
});

test("書き込み: 途中のフォルダがリンクなら、その先に書かない・消さない", () => {
    const base = mkdtempSync(join(tmpdir(), "sft-link-"));
    const before = process.cwd();
    try {
        mkdirSync(join(base, "project"));
        mkdirSync(join(base, "outside"));
        writeFileSync(join(base, "outside", "keep.txt"), "keep");
        symlinkSync(join(base, "outside"), join(base, "project", "logs"), "junction");
        process.chdir(join(base, "project"));
        const { files } = realToolbox();
        assert.throws(() => files.writeText("logs/new.txt", "x"), /リンク/);
        assert.throws(() => files.makeDir("logs/sub"), /リンク/);
        assert.throws(() => files.removeFile("logs/keep.txt"), /リンク/);
        assert.equal(existsSync(join(base, "outside", "new.txt")), false);
        assert.equal(readFileSync(join(base, "outside", "keep.txt"), "utf8"), "keep");
    } finally {
        process.chdir(before);
        rmSync(base, { recursive: true, force: true });
    }
});

test("metasync の計画: 取得結果が .gitkeep だけのフォルダは、削除を保留する。status のない応答も保留する", async () => {
    const base = mkdtempSync(join(tmpdir(), "sft-plan-"));
    try {
        const dir = "force-app/main/default/classes";
        for (const side of ["repo", "fetched"]) mkdirSync(join(base, side, dir), { recursive: true });
        writeFileSync(join(base, "repo", "sfdx-project.json"), '{"packageDirectories":[{"path":"force-app"}]}');
        writeFileSync(join(base, "repo", dir, "A.cls"), "a");
        writeFileSync(join(base, "fetched", dir, ".gitkeep"), "");
        writeFileSync(join(base, "types.txt"), "ApexClass\n");
        writeFileSync(join(base, "recent.txt"), "");
        const plan = async (json: string) => {
            writeFileSync(join(base, "retrieve.json"), json);
            await promisify(execFile)(process.execPath, [
                fileURLToPath(new URL("../../lib/metasync.js", import.meta.url)),
                "plan",
                "--repo",
                join(base, "repo"),
                "--fetched",
                join(base, "fetched"),
                "--types-file",
                join(base, "types.txt"),
                "--dirs-table",
                fileURLToPath(new URL("../../config/metadata-dirs.txt", import.meta.url)),
                "--out",
                join(base, "plan.tsv"),
                "--recent-files",
                join(base, "recent.txt"),
                "--retrieve-json",
                join(base, "retrieve.json"),
            ]).catch((e: { code?: number; stderr?: string }) => {
                if (e.code !== 3) throw new Error(`${e.code}: ${e.stderr}`); // 削除の保留ありは、決まった終了コード
            });
            return readFileSync(join(base, "plan.tsv"), "utf8");
        };
        assert.match(await plan('{"status":0,"result":{}}'), /^H\t.*A\.cls\tS3/m);
        writeFileSync(join(base, "fetched", dir, "B.cls"), "b");
        assert.match(await plan('{"result":{}}'), /^H\t.*A\.cls/m);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});
