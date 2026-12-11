// src/core/log/logger.ts のテスト（偽物の道具の箱で）: ログの中身・成否の判定・error.log・伏せ字
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLogger } from "../../../src/core/log/logger.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

const file = "sf-tools/logs/x.log";
const errorLog = "sf-tools/logs/error.log";
const ts = "[2026-12-01 09:05:07]";

test("成功: コマンドと出力がログに残る。画面には、コマンドの行だけが出る", async () => {
    const fake = fakeToolbox(() => result({ stdout: "一行目\n二行目\n" }));
    const logger = createLogger(fake.box, { file, name: "sft x", mode: "new" });
    const r = await logger.run("git", ["status"]);
    assert.equal(r.status, "ok");
    assert.equal(
        fake.files.get(file),
        `${ts} [CMD] Command: [sft x] git status\n${ts} [OUT] 一行目\n${ts} [OUT] 二行目\n`,
    );
    assert.deepEqual(fake.err, ["> Command: [sft x] git status"]);
    assert.equal(fake.files.has(errorLog), false);
});

test("--verbose: 出力も画面に出る", async () => {
    const fake = fakeToolbox(() => result({ stdout: "a\r\nb" }));
    const logger = createLogger(fake.box, { file, name: "sft x", mode: "new", verbose: true });
    await logger.run("git", ["log"]);
    assert.deepEqual(fake.err.slice(1), ["a", "b"]);
});

test("失敗: error.log に追記し、道具の版を 1 回だけ書く", async () => {
    const fake = fakeToolbox(() => result({ code: 1, stderr: "だめ\n" }));
    let asked = 0;
    const logger = createLogger(fake.box, {
        file,
        name: "sft x",
        mode: "new",
        toolVersions: async () => {
            asked += 1;
            return "git 2 | node v24";
        },
    });
    assert.equal((await logger.run("sf", ["a"])).status, "failed");
    assert.equal((await logger.run("sf", ["b"])).status, "failed");
    assert.equal(asked, 1);
    assert.equal(fake.files.get(file)?.split("[ENV] git 2 | node v24").length, 2);
    const errors = fake.files.get(errorLog) ?? "";
    assert.ok(errors.startsWith(`====== ${ts} ERROR: [sft x] sf a ======\n  だめ\n`));
    assert.ok(errors.includes("ERROR: [sft x] sf b ======"));
});

test("変更なしの印は、終了コードより優先する", async () => {
    for (const code of [0, 1]) {
        const fake = fakeToolbox(() => result({ code, stderr: "Error (NothingToDeploy): ..." }));
        const logger = createLogger(fake.box, { file, name: "sft x", mode: "new" });
        assert.equal((await logger.run("sf", ["project", "deploy"])).status, "noChange");
        assert.equal(fake.files.has(errorLog), false);
    }
});

test("秘密の値は、コマンドの行にも出力にも残らない", async () => {
    const token = `ghp_${"z9".repeat(10)}`;
    const fake = fakeToolbox(() => result({ code: 1, stdout: `token=${token}` }));
    const logger = createLogger(fake.box, { file, name: "sft x", mode: "new", verbose: true });
    logger.log("INFO", `値は ${token}`);
    await logger.run("gh", ["secret", token]);
    const everything = [...fake.files.values(), ...fake.err, ...fake.out].join("\n");
    assert.ok(!everything.includes(token));
    assert.ok(everything.includes("ghp_***masked***"));
});

test("logOutput: false なら、出力はログに残らない", async () => {
    const fake = fakeToolbox(() => result({ stdout: "秘密を含む応答" }));
    const logger = createLogger(fake.box, { file, name: "sft x", mode: "new" });
    const r = await logger.run("sf", ["org", "display"], { logOutput: false });
    assert.equal(r.stdout, "秘密を含む応答");
    assert.ok(!fake.files.get(file)?.includes("秘密を含む応答"));
});

test("起動できないときは、ログに残して例外のまま返す", async () => {
    const fake = fakeToolbox(() => {
        throw new Error("コマンドが見つかりません: nosuch");
    });
    const logger = createLogger(fake.box, { file, name: "sft x", mode: "new" });
    await assert.rejects(logger.run("nosuch", []), /見つかりません/);
    assert.ok(fake.files.get(file)?.includes("[ERROR] コマンドが見つかりません: nosuch"));
});

test("mode: append は、前のログを残す", () => {
    const fake = fakeToolbox();
    fake.files.set(file, "前の行\n");
    createLogger(fake.box, { file, name: "sft x", mode: "append" }).log("INFO", "次");
    assert.equal(fake.files.get(file), `前の行\n${ts} [INFO] 次\n`);
});

test("--verbose: 標準出力と標準エラーが入り混じって届いても、秘密は割れずに伏せる", async () => {
    const token = `ghp_${"q7".repeat(10)}`;
    const fake = fakeToolbox();
    fake.box.run = async (_command, _args, options) => {
        options?.onChunk?.(`a ${token.slice(0, 9)}`, "stdout");
        options?.onChunk?.("割り込み\n", "stderr");
        options?.onChunk?.(`${token.slice(9)} b\n`, "stdout");
        return result({ stdout: `a ${token} b\n` });
    };
    const logger = createLogger(fake.box, { file, name: "sft x", mode: "new", verbose: true });
    await logger.run("x", []);
    assert.deepEqual(fake.err.slice(1), ["割り込み", "a ghp_***masked*** b"]);
});

test("logOutput: false なら、--verbose でも画面に出さない", async () => {
    const fake = fakeToolbox(() => result({ stdout: "秘密を含む応答\n" }));
    const logger = createLogger(fake.box, { file, name: "sft x", mode: "new", verbose: true });
    await logger.run("sf", ["org", "display"], { logOutput: false });
    assert.deepEqual(fake.err, ["> Command: [sft x] sf org display"]);
});

test("起動できないときの例外の文は、ログと画面では伏せる", async () => {
    const token = `ghp_${"k3".repeat(10)}`;
    const fake = fakeToolbox(() => {
        throw new Error(`渡せない値: ${token}`);
    });
    const logger = createLogger(fake.box, { file, name: "sft x", mode: "new" });
    await assert.rejects(logger.run("x", []));
    assert.ok(![...fake.files.values(), ...fake.err].join("\n").includes(token));
});

test("時間切れ・中断は、「変更なし」の印があっても失敗", async () => {
    for (const stopped of [
        { timedOut: true, code: 124 },
        { aborted: true, code: 130 },
    ]) {
        const fake = fakeToolbox(() => result({ ...stopped, stderr: "NothingToDeploy" }));
        const logger = createLogger(fake.box, { file, name: "sft x", mode: "new" });
        assert.equal((await logger.run("sf", [])).status, "failed");
    }
});
