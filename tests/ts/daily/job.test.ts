import assert from "node:assert/strict";
import { test } from "node:test";
import { jobNameProblem, runJob } from "../../../src/core/daily/job.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const SHA = "a".repeat(40);
const ARGS = ["--owner", "acme", "--project", "shop", "--name", "JOB-1"];

type World = { branchExists?: boolean; repo?: boolean; auth?: boolean; clone?: boolean };

function respond(w: World) {
    return (c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "gh") {
            if (a === "auth status") return result({ code: w.auth === false ? 1 : 0 });
            if (a.startsWith("repo view")) return result({ code: w.repo === false ? 1 : 0 });
            if (a === "api repos/acme/force-shop/branches/JOB-1") return result({ code: w.branchExists ? 0 : 1 });
            if (a.startsWith("api repos/acme/force-shop/branches/JOB-1 --jq"))
                return result({ stdout: "me / 2026-12-01\n" });
            if (a.startsWith("api repos/acme/force-shop/branches/main")) return result({ stdout: `${SHA}\n` });
            if (a.includes("git/refs")) return result();
        }
        if (c.command === "git" && c.args[0] === "clone") return result({ code: w.clone === false ? 128 : 0 });
        return result({ code: 1 });
    };
}

const always =
    (answer: Answer | "need"): Ask =>
    async () =>
        answer;

function deps(launched: string[] = [], folderName = "sf", texts: string[] = [], choices: number[] = []) {
    return {
        prompts: {
            text: async () => texts.shift() ?? ("quit" as const),
            choose: async () => choices.shift() ?? ("quit" as const),
        },
        folderName,
        cwd: "/w/sf",
        startLauncher: async (dir: string) => {
            launched.push(dir);
            return 0;
        },
    };
}

test("jobNameProblem: 形と予約名", () => {
    assert.equal(jobNameProblem("JOB-20260323"), null);
    assert.notEqual(jobNameProblem("-x"), null);
    assert.notEqual(jobNameProblem("main"), null);
    assert.notEqual(jobNameProblem("a".repeat(51)), null);
});

test("ブランチを main から作り、クローンして、ランチャーを開く", async () => {
    const t = fakeToolbox(respond({}));
    const launched: string[] = [];
    assert.equal(await runJob(ARGS, t.box, deps(launched), always("yes")), 0);
    const post = t.calls.find((c) => c.args.includes("--method"));
    assert.ok(post?.args.includes(`sha=${SHA}`));
    assert.ok(post?.args.includes("ref=refs/heads/JOB-1"));
    const clone = t.calls.find((c) => c.command === "git");
    assert.deepEqual(clone?.args.slice(-2), ["https://github.com/acme/force-shop.git", "JOB-1/force-shop"]);
    assert.deepEqual(launched, ["JOB-1/force-shop"]);
});

test("同名のブランチがあり Y なら、作らずに使う", async () => {
    const t = fakeToolbox(respond({ branchExists: true }));
    assert.equal(await runJob(ARGS, t.box, deps(), always("yes")), 0);
    assert.equal(
        t.calls.some((c) => c.args.includes("--method")),
        false,
    );
    assert.match(t.err.join("\n"), /最後のコミット: me \/ 2026-12-01/);
});

test("AI 操作: 答えがなければ 20 で、ブランチもクローンも作らない", async () => {
    const t = fakeToolbox(respond({}), [], { SF_TOOLS_AI: "1" });
    assert.equal(await runJob(ARGS, t.box, deps(), always("need")), 20);
    assert.equal(
        t.calls.some((c) => c.args.includes("--method") || c.command === "git"),
        false,
    );
});

test("AI 操作: クローンまでで終わり、ランチャーは開かない", async () => {
    const t = fakeToolbox(respond({}), [], { SF_TOOLS_AI: "1" });
    const launched: string[] = [];
    assert.equal(await runJob(ARGS, t.box, deps(launched), always("yes")), 0);
    assert.deepEqual(launched, []);
});

test("N なら中断し、何も作らない", async () => {
    const t = fakeToolbox(respond({}));
    assert.equal(await runJob(ARGS, t.box, deps(), always("no")), 1);
    assert.equal(
        t.calls.some((c) => c.args.includes("--method")),
        false,
    );
});

test("途中のジョブのフォルダがあれば、作り直さずに続ける。N なら何もしない。準備が途中で終わったら、続け方を出す", async () => {
    const clone = (branch: string) => (c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "git" && a.endsWith("remote get-url origin"))
            return result({ stdout: "https://github.com/acme/force-shop.git\n" });
        if (c.command === "git" && a.endsWith("symbolic-ref --short HEAD")) return result({ stdout: `${branch}\n` });
        if (c.command === "git" && a.includes("rev-parse --show-prefix")) return result({ stdout: "\n" });
        if (c.command === "git" && a.includes("rev-parse --verify")) return result({ code: branch === "half" ? 1 : 0 });
        return respond({})(c);
    };
    const made = (branch: string) => {
        const t = fakeToolbox(clone(branch));
        t.files.set("JOB-1/force-shop", "");
        return t;
    };
    const changed = (t: ReturnType<typeof fakeToolbox>) =>
        t.calls.some((c) => c.args.includes("--method") || c.args[0] === "clone");
    let t = made("JOB-1");
    const launched: string[] = [];
    assert.equal(await runJob(ARGS, t.box, deps(launched), always("yes")), 0);
    assert.deepEqual(launched, ["JOB-1/force-shop"]);
    assert.equal(changed(t), false);
    t = made("JOB-1");
    assert.equal(await runJob(ARGS, t.box, deps(), always("no")), 1);
    assert.equal(changed(t), false);
    // 別のブランチにいるフォルダは、続けない
    t = made("other");
    assert.equal(await runJob(ARGS, t.box, deps(), always("yes")), 1);
    assert.match(t.err.join("\n"), /このジョブのコピーではないか/);
    // クローンが途中で止まったフォルダ（HEAD のコミットがない）は、続けない
    t = made("half");
    assert.equal(await runJob(ARGS, t.box, deps(), always("yes")), 1);
    assert.equal(changed(t), false);
    // 大文字・小文字だけが違うジョブは、削除を勧めず、正しい名前を案内する
    t = made("job-1");
    assert.equal(await runJob(ARGS, t.box, deps(), always("yes")), 1);
    assert.match(t.err.join("\n"), /ジョブ名を job-1 にして/);
    // 同じ名前のファイルがあれば、ブランチを作る前に止める
    const file = fakeToolbox(respond({}));
    file.files.set("JOB-1", "x");
    assert.equal(await runJob(ARGS, file.box, deps(), always("yes")), 1);
    assert.match(file.err.join("\n"), /同じ名前のファイルがある/);
    assert.equal(changed(file), false);
    t = made("JOB-1");
    const failing = { ...deps(), startLauncher: async () => 1 };
    assert.equal(await runJob(ARGS, t.box, failing, always("yes")), 1);
    assert.match(t.err.join("\n"), /\[INFO\] ジョブの準備は、途中で終わりました。.*JOB-1/);
    assert.doesNotMatch(t.err.join("\n"), /\[ERROR\]/);
});

test("admin・force-* のフォルダ・同名のフォルダ・未認証・リポジトリなしは止める", async () => {
    assert.equal(await runJob(ARGS, fakeToolbox(respond({})).box, deps([], "admin"), always("yes")), 1);
    assert.equal(await runJob(ARGS, fakeToolbox(respond({})).box, deps([], "force-x"), always("yes")), 1);
    const dup = fakeToolbox(respond({}));
    dup.files.set("JOB-1/force-shop/x", "");
    dup.files.set("JOB-1/force-shop", "");
    assert.equal(await runJob(ARGS, dup.box, deps(), always("yes")), 1);
    assert.equal(await runJob(ARGS, fakeToolbox(respond({ auth: false })).box, deps(), always("yes")), 1);
    assert.equal(await runJob(ARGS, fakeToolbox(respond({ repo: false })).box, deps(), always("yes")), 1);
});

test("不正な引数・名前なし・プロジェクトを決められないときは 1", async () => {
    assert.equal(await runJob(["--x"], fakeToolbox().box, deps(), always("yes")), 1);
    assert.equal(await runJob(["--owner", "-bad-", "--project", "a"], fakeToolbox().box, deps(), always("yes")), 1);
    assert.equal(
        await runJob(["--owner", "acme", "--project", "shop"], fakeToolbox(respond({})).box, deps(), always("yes")),
        1,
    );
    const t = fakeToolbox(respond({}));
    assert.equal(await runJob(["--name", "JOB-1"], t.box, deps(), always("yes")), 1);
    assert.match(t.err.join("\n"), /中断しました/);
});

test("ジョブ名の入力: 使えない名前は聞き直す", async () => {
    const t = fakeToolbox(respond({}));
    const launched: string[] = [];
    const code = await runJob(
        ["--owner", "acme", "--project", "shop"],
        t.box,
        deps(launched, "sf", ["main", "-x", "JOB-1"]),
        always("yes"),
    );
    assert.equal(code, 0);
    assert.deepEqual(launched, ["JOB-1/force-shop"]);
    assert.match(t.err.join("\n"), /環境ブランチ・管理者用のブランチの名前のため/);
});

test("ジョブ名の入力: 同名のブランチで N なら、別の名前を聞き直す", async () => {
    const t = fakeToolbox((c) => {
        const a = c.args.join(" ");
        if (a === "api repos/acme/force-shop/branches/OLD") return result();
        if (a.startsWith("api repos/acme/force-shop/branches/OLD --jq")) return result({ stdout: "x\n" });
        return respond({})(c);
    });
    const answers: (Answer | "need")[] = ["no", "yes"];
    const ask: Ask = async () => answers.shift() ?? "no";
    assert.equal(
        await runJob(["--owner", "acme", "--project", "shop"], t.box, deps([], "sf", ["OLD", "JOB-1"]), ask),
        0,
    );
    assert.ok(t.calls.some((c) => c.args.includes("ref=refs/heads/JOB-1")));
});

test("AI 操作: ジョブ名がなければ、入力の代わりに 20", async () => {
    const t = fakeToolbox(respond({}), [], { SF_TOOLS_AI: "1" });
    assert.equal(await runJob(["--owner", "acme", "--project", "shop"], t.box, deps(), always("yes")), 20);
    assert.match(t.err.join("\n"), /\[確認待ち\] \(名前なし\): ジョブ名/);
});

test("プロジェクトの特定: gh の候補が 1 つなら自動、XXXX は入力して確認", async () => {
    const t = fakeToolbox((c) => {
        const a = c.args.join(" ");
        if (a === "api user/orgs --jq .[].login") return result({ stdout: "" });
        if (a === "api user --jq .login") return result({ stdout: "acme\n" });
        return respond({})(c);
    });
    assert.equal(await runJob(["--name", "JOB-1"], t.box, deps([], "sf", ["force-shop"]), always("yes")), 0);
    assert.ok(t.calls.some((c) => c.args.join(" ") === "repo view acme/force-shop --json name"));
});

test("ブランチを新しく作ったときだけ、始めた日時とコミットを git の設定に残す（sft pull が使う）", async () => {
    const config = (t: ReturnType<typeof fakeToolbox>) =>
        t.calls.filter((c) => c.command === "git" && c.args.includes("config")).map((c) => c.args.join(" "));
    const answers = (w: World) => (c: Call) =>
        c.command === "git" && c.args.includes("rev-parse")
            ? result({ stdout: `${SHA}\n` })
            : c.command === "git" && c.args.includes("config")
              ? result()
              : respond(w)(c);
    const made = fakeToolbox(answers({}));
    assert.equal(await runJob(ARGS, made.box, deps(), always("yes")), 0);
    assert.equal(config(made).length, 2);
    assert.match(config(made).join("\n"), new RegExp(`branch\\.JOB-1\\.sftStartCommit ${SHA}`));
    const existing = fakeToolbox(answers({ branchExists: true }));
    assert.equal(await runJob(ARGS, existing.box, deps(), always("yes")), 0);
    assert.deepEqual(config(existing), []);
});
