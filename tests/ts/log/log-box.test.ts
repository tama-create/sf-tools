import assert from "node:assert/strict";
import { test } from "node:test";
import { commandLogged, commandText, fileLoggedBox, logEntry } from "../../../src/core/log/log-box.ts";
import type { Command } from "../../../src/core/shared/command.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

test("画面の行: 段階の印はそのまま、印のない行は INFO。空の行・罫線は書かない。秘密は伏せる", () => {
    const ts = "2026-12-01 09:05:07";
    assert.equal(logEntry(ts, "[WARNING]   古い"), `[${ts}] [WARNING]   古い\n`);
    assert.equal(logEntry(ts, "  作るもの : acme"), `[${ts}] [INFO] 作るもの : acme\n`);
    assert.equal(logEntry(ts, "[HEADER] 同期"), `\n[${ts}] [=== 同期 ===]\n`);
    assert.equal(logEntry(ts, ""), null);
    assert.equal(logEntry(ts, "════════"), null);
    assert.equal(logEntry(ts, "║  ║"), null);
    assert.match(logEntry(ts, "token ghp_abcdef123") ?? "", /ghp_\*\*\*masked\*\*\*/);
});

test("コマンドの行: --client-id の値と、知っている形の秘密を伏せる", () => {
    assert.equal(
        commandText("sf", ["org", "login", "jwt", "--client-id", "3MVGabc", "-o", "x"]),
        "sf org login jwt --client-id ***masked*** -o x",
    );
    assert.match(commandText("git", ["clone", "https://u:ghp_x1@github.com/a/b"]), /\*\*\*masked\*\*\*@github.com/);
});

test("実行ごとに新しく書く。画面の行・コマンド・出力・終了コードを残し、標準入力の値は書かない", async () => {
    const t = fakeToolbox((c) =>
        c.command === "gh" ? result({ code: 1, stdout: "not found\n" }) : result({ stdout: "ok\n" }),
    );
    t.files.set("L/x.log", "前回\n");
    const box = fileLoggedBox(t.box, "L/x.log", "sft project verify");
    box.output.err("[INFO] 始めます");
    await box.run("git", ["status"]);
    await box.run("gh", ["secret", "set", "S"], { input: "TOPSECRET" });
    const log = t.files.get("L/x.log") ?? "";
    assert.doesNotMatch(log, /前回/);
    assert.match(log, /\[INFO\] sft project verify を開始しました/);
    assert.match(log, /\[INFO\] 始めます/);
    assert.match(log, /\[CMD\] Command: \[sft project verify\] git status/);
    assert.match(log, /\[OUT\] ok/);
    assert.match(log, /\[OUT\] （終了コード 1）/);
    assert.doesNotMatch(log, /TOPSECRET/);
    assert.deepEqual(t.err, ["[INFO] 始めます"]);
});

test("ログが書けなくても、コマンドは止めない", async () => {
    const t = fakeToolbox();
    const box = fileLoggedBox(
        {
            ...t.box,
            files: {
                ...t.box.files,
                appendText: () => {
                    throw new Error("EACCES");
                },
            },
        },
        "L/x.log",
        "x",
    );
    box.output.err("[INFO] a");
    assert.equal((await box.run("git", ["status"])).code, 0);
});

test("毎日のコマンドの記録: 画面の行と [CMD] だけを書き、外のコマンドの出力は書かない。pr --status と sf-tools のない場所では書かない", async () => {
    const command: Command = {
        name: "pr",
        summary: "",
        options: [],
        audience: "developer",
        users: ["human"],
        exitCodes: [],
        questions: [],
        run: async (_args, box) => {
            await box.run("sf", ["org", "display", "--json"]);
            box.output.out("[SUCCESS] 画面の行");
            box.output.err("token ghp_abcdefgh12345678");
            return 0;
        },
    };
    const t = fakeToolbox(() => result({ stdout: "SECRET-OUTPUT" }));
    await commandLogged(command).run([], t.box);
    assert.equal(t.files.size, 0);
    t.files.set("sf-tools/config/branches.txt", "main\n");
    await commandLogged(command).run(["--status"], t.box);
    assert.equal(t.files.size, 1);
    await commandLogged(command).run([], t.box);
    const text = t.files.get("sf-tools/logs/pr.log") ?? "";
    assert.match(text, /\[CMD\] Command: \[sft pr\] sf org display --json/);
    assert.match(text, /\[SUCCESS\] 画面の行/);
    assert.doesNotMatch(text, /SECRET-OUTPUT|abcdefgh12345678/);
});

test("Deploy も、Check・Dryrun と同じ記録（sf-tools/logs/deploy.log）を残す", async () => {
    const { commands } = await import("../../../src/commands/index.ts");
    const deploy = commands.find((c) => c.name === "deploy");
    assert.ok(deploy);
    const t = fakeToolbox(() => result({ code: 1, stdout: "", stderr: "" }));
    t.files.set("sf-tools/config/branches.txt", "main\n");
    await deploy.run([], t.box); // ブランチを取れず、すぐ中断する（それでも、記録は残る）
    const text = t.files.get("sf-tools/logs/deploy.log") ?? "";
    assert.match(text, /sft deploy を開始しました/);
    assert.match(text, /強制デプロイを開始します/);
});

test("毎日のコマンドの記録は、前回までを残して追記する。大きくなったら、新しい側の半分だけ残す（project 系は、毎回新しく書く）", async () => {
    const command: Command = {
        name: "push",
        summary: "",
        options: [],
        audience: "developer",
        users: ["human"],
        exitCodes: [],
        questions: [],
        run: async (_args, box) => {
            box.output.err("[INFO] 今回");
            return 0;
        },
    };
    const t = fakeToolbox();
    t.files.set("sf-tools/config/branches.txt", "main\n");
    await commandLogged(command).run([], t.box);
    await commandLogged(command).run([], t.box);
    const text = t.files.get("sf-tools/logs/push.log") ?? "";
    assert.equal(text.match(/sft push を開始しました/g)?.length, 2);
    // 大きいとき: 新しい側の半分から、行の区切りで残す
    const big = `${"古い行\n".repeat(60000)}最後の行\n`;
    t.files.set("sf-tools/logs/push.log", big);
    await commandLogged(command).run([], t.box);
    const after = t.files.get("sf-tools/logs/push.log") ?? "";
    assert.ok(after.length < big.length);
    assert.match(after, /最後の行\n/);
    assert.match(after, /今回/);
    // project 系（keep なし）は、毎回新しく書く
    const p = fileLoggedBox(t.box, "sf-tools/logs/x.log", "sft x");
    p.output.err("[INFO] a");
    const q = fileLoggedBox(t.box, "sf-tools/logs/x.log", "sft x");
    q.output.err("[INFO] b");
    assert.equal((t.files.get("sf-tools/logs/x.log") ?? "").match(/sft x を開始しました/g)?.length, 1);
});

test("失敗したときだけ、道具の版の 1 行（[ENV]）を残す。成功と確認待ち（20）では残さない", async () => {
    for (const [code, expected] of [
        [0, false],
        [20, false],
        [1, true],
    ] as const) {
        const t = fakeToolbox();
        t.files.set("sf-tools/config/branches.txt", "main\n");
        const command: Command = {
            name: "push",
            summary: "",
            options: [],
            audience: "developer",
            users: ["human"],
            exitCodes: [],
            questions: [],
            run: async () => code,
        };
        assert.equal(await commandLogged(command, async () => "git 2 | node v24").run([], t.box), code);
        assert.equal(
            (t.files.get("sf-tools/logs/push.log") ?? "").includes("[ENV] git 2 | node v24"),
            expected,
            `終了コード ${code}`,
        );
    }
});
