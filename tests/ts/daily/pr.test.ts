// src/core/daily/pr.ts のテスト（sf-pr.sh と同じ動き。判断は promote-check --plan の結果を、偽物の gh・git で作る）
import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeOriginUrl, repoSlug, runPr } from "../../../src/core/daily/pr.ts";
import type { Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const HEAD = "a".repeat(40);

test("origin の URL: 認証情報・ssh の形・.git を直す。slug は GitHub の形だけ", () => {
    assert.equal(normalizeOriginUrl("https://user:tok@github.com/o/r.git\n"), "https://github.com/o/r");
    assert.equal(normalizeOriginUrl("git@github.com:o/r.git"), "https://github.com/o/r");
    assert.equal(normalizeOriginUrl("ssh://git@github.com/o/r.git"), "https://github.com/o/r");
    assert.equal(repoSlug("https://github.com/o/r"), "o/r");
    assert.equal(repoSlug("https://github.com/o/r/extra"), null);
    assert.equal(repoSlug("https://example.com/o/r"), null);
    assert.equal(repoSlug("https://github.com/o/.."), null);
});

type W = { marks?: string[]; prOpen?: string; branch?: string; dirty?: string; ghAuth?: boolean };
function world(w: W = {}) {
    const t = fakeToolbox((c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "git") {
            if (a === "rev-parse --is-inside-work-tree") return result({ stdout: "true\n" });
            if (a === "remote get-url origin") return result({ stdout: "https://github.com/o/force-a.git\n" });
            if (a.startsWith("symbolic-ref --short HEAD")) return result({ stdout: `${w.branch ?? "feat"}\n` });
            if (a === "symbolic-ref --quiet --short HEAD") return result({ stdout: `${w.branch ?? "feat"}\n` });
            if (a === "fetch --quiet origin main" || a.startsWith("fetch --quiet origin ")) return result();
            if (a.startsWith("status --porcelain -- ")) return result({ stdout: w.dirty ?? "" });
            if (a.startsWith("log -n 30")) return result({ stdout: "fix: b\nfeat: a\n" });
            if (a.startsWith("show origin/main:")) return result({ stdout: "main\nstaging\ndevelop\n" });
            if (a === "rev-parse HEAD" || a.startsWith("rev-parse -q --verify HEAD"))
                return result({ stdout: `${HEAD}\n` });
            if (a.startsWith("rev-parse origin/")) return result({ stdout: `${HEAD}\n` });
        }
        if (c.command === "gh") {
            if (a.startsWith("api --paginate repos/o/force-a/commits/"))
                return result({
                    stdout: (w.marks ?? [])
                        .map((tier) =>
                            JSON.stringify({
                                context: `sf-tools/released-${tier}`,
                                createdAt: "2026-12-01T00:00:00Z",
                                state: "success",
                                creator: "github-actions[bot]",
                                targetUrl: "https://github.com/o/force-a/actions/runs/1",
                            }),
                        )
                        .join("\n"),
                });
            if (a.startsWith("api repos/o/force-a/actions/runs/"))
                return result({
                    stdout: JSON.stringify({
                        repository: "o/force-a",
                        path: ".github/workflows/wf-release.yml",
                        event: "pull_request",
                        conclusion: "success",
                        headSha: HEAD,
                    }),
                });
            if (a.startsWith("pr list") && a.includes("--state merged")) return result({ stdout: "" });
            if (a.startsWith("pr list") && a.includes("--state open"))
                return result({
                    stdout:
                        w.prOpen === undefined
                            ? ""
                            : ["develop", "staging", "main"].map((base) => `${base} ${w.prOpen}`).join("\n"),
                });
            if (a === "auth status") return result({ code: w.ghAuth === false ? 1 : 0 });
            if (a.startsWith("pr edit")) return result();
            if (a.startsWith("pr create")) return result({ stdout: "https://github.com/o/force-a/pull/9\n" });
        }
        return result({ code: 1, stderr: `想定外: ${c.command} ${a}` });
    });
    t.files.set("sf-tools/release/feat/deploy-target.txt", "force-app/x\n");
    t.files.set("sf-tools/release/feat/remove-target.txt", "");
    const opened: string[] = [];
    const deps = {
        promote: { makeTempDir: () => "tmp", removeDir: () => {}, buildPairs: async () => ["ApexClass:A"] },
        openBrowser: async (u: string) => {
            opened.push(u);
        },
    };
    return { ...t, deps, opened };
}
const yes: Ask = async () => "yes";

test("引数の誤り: --create に題名・本文がない・--status と --create・--title だけ", async () => {
    assert.equal(await runPr(["--create"], world().box, world().deps, yes), 1);
    assert.equal(await runPr(["--create", "--title", "t"], world().box, world().deps, yes), 1);
    assert.equal(await runPr(["--create", "--title", "t", "--body-file", "none"], world().box, world().deps, yes), 1);
    assert.equal(await runPr(["--status", "--create"], world().box, world().deps, yes), 1);
    assert.equal(await runPr(["--title", "t"], world().box, world().deps, yes), 1);
    assert.equal(await runPr(["--zzz"], world().box, world().deps, yes), 1);
});

test("次の段階の PR 画面をブラウザで開く（URL も表示）。最初の段階には、動作確認の前置きがない", async () => {
    const w = world();
    const asked: string[] = [];
    assert.equal(
        await runPr([], w.box, w.deps, async (_n, q) => {
            asked.push(q);
            return "yes";
        }),
        0,
    );
    assert.deepEqual(w.opened, ["https://github.com/o/force-a/compare/develop...feat?expand=1"]);
    assert.equal(asked[0], "develop にPRを出しますか？");
    assert.match(w.err.join("\n"), /▶ develop/);
});

test("develop 済みなら、次は staging（前の段階の動作確認を聞く）。判定の結果を next-status.txt に書く", async () => {
    const w = world({ marks: ["develop"] });
    const asked: string[] = [];
    assert.equal(
        await runPr([], w.box, w.deps, async (_n, q) => {
            asked.push(q);
            return "no";
        }),
        0,
    );
    assert.match(asked[0] ?? "", /^develop の組織で、動作を確かめ終えましたか？ staging にPRを出しますか？/);
    assert.equal(w.opened.length, 0);
    const status = w.files.get("./sf-tools/logs/next-status.txt") ?? "";
    assert.match(
        status,
        /^HEAD=a+\nBRANCH=feat\nAT=\d+\nNEXT=staging\nPR=\nSKIPPED=false\nTIERS=develop staging main\n$/,
    );
});

test("--status: 表示も確認もせず、結果だけ書く", async () => {
    const w = world();
    const ask: Ask = async () => {
        throw new Error("聞かない");
    };
    assert.equal(await runPr(["--status"], w.box, w.deps, ask), 0);
    assert.ok(w.files.has("./sf-tools/logs/next-status.txt"));
});

test("--status: 前回の結果は新しい結果が出るまで残す。判断できなかったときだけ消す", async () => {
    const w = world();
    w.files.set("./sf-tools/logs/next-status.txt", "HEAD=old\n");
    const ask: Ask = async () => "no";
    assert.equal(await runPr(["--status"], w.box, w.deps, ask), 0);
    assert.notEqual(w.files.get("./sf-tools/logs/next-status.txt"), "HEAD=old\n");
    const bad = world({ marks: ["staging"] }); // 飛ばした印 = 判断できない
    bad.files.set("./sf-tools/logs/next-status.txt", "HEAD=old\n");
    assert.equal(await runPr(["--status"], bad.box, bad.deps, ask), 1);
    // 判断できなかったときは、結果を消して、理由（ERROR=）を書く（ランチャーが理由を出せるように）
    assert.match(bad.files.get("./sf-tools/logs/next-status.txt") ?? "", /^HEAD=a{40}\nERROR=.+\n$/);
    assert.equal(bad.files.get("./sf-tools/logs/next-status.txt")?.includes("NEXT="), false);
});

test("--create: gh pr create で PR を作る（ブラウザは開かない）", async () => {
    const w = world();
    w.files.set("body.md", "本文");
    assert.equal(await runPr(["--create", "--title", "題名", "--body-file", "body.md"], w.box, w.deps, yes), 0);
    const call = w.calls.find((c) => c.command === "gh" && c.args[1] === "create");
    assert.deepEqual(call?.args, [
        "pr",
        "create",
        "--repo",
        "o/force-a",
        "--base",
        "develop",
        "--head",
        "feat",
        "--title=題名",
        "--body-file=body.md",
    ]);
    assert.equal(w.opened.length, 0);
});

test("--auto: 出し先を聞き、Y なら gh で作る（題名はブランチ名・本文はコミットの一覧・ブラウザは開かない）", async () => {
    const w = world();
    assert.equal(await runPr(["--auto"], w.box, w.deps, yes), 0);
    const call = w.calls.find((c) => c.command === "gh" && c.args[1] === "create");
    assert.deepEqual(call?.args, [
        "pr",
        "create",
        "--repo",
        "o/force-a",
        "--base",
        "develop",
        "--head",
        "feat",
        "--title=feat",
        "--body=変更の要約（コミット）:\n\n- fix: b\n- feat: a\n",
    ]);
    assert.equal(w.opened.length, 0);
    assert.equal(
        w.calls.some((c) => c.command === "gh" && c.args[1] === "edit"),
        false,
    ); // reviewers.txt がなければ、レビュアーは指定しない
});

test("--auto: N なら何も作らない。gh が使えない（未ログイン）なら、従来どおりブラウザの画面", async () => {
    const w = world();
    assert.equal(await runPr(["--auto"], w.box, w.deps, async () => "no"), 0);
    assert.equal(
        w.calls.some((c) => c.command === "gh" && c.args[1] === "create"),
        false,
    );
    const n = world({ ghAuth: false });
    assert.equal(await runPr(["--auto"], n.box, n.deps, yes), 0);
    assert.equal(
        n.calls.some((c) => c.command === "gh" && c.args[1] === "create"),
        false,
    );
    assert.equal(n.opened.length, 1);
    assert.match(n.opened[0] ?? "", /compare\/develop\.\.\.feat/);
});

test("--auto: reviewers.txt があれば、作成後にレビュアーを付ける（形が正しい名前だけ）。付けられなくても成功", async () => {
    const w = world();
    w.files.set("sf-tools/config/reviewers.txt", "# 担当\nalice\nbad name\nbob-2\n");
    assert.equal(await runPr(["--auto"], w.box, w.deps, yes), 0);
    const edit = w.calls.find((c) => c.command === "gh" && c.args[1] === "edit");
    assert.deepEqual(edit?.args, [
        "pr",
        "edit",
        "https://github.com/o/force-a/pull/9",
        "--add-reviewer",
        "alice,bob-2",
    ]);
    assert.equal(await runPr(["--auto", "--create"], w.box, w.deps, yes), 1);
    assert.equal(await runPr(["--auto", "--status"], w.box, w.deps, yes), 1);
});

test("発行済み・全段階済み・対象が空・AI の確認待ち・保護ブランチ", async () => {
    assert.equal(await runPr([], world({ prOpen: "5" }).box, world().deps, yes), 0);
    const open = world({ prOpen: "5" });
    await runPr([], open.box, open.deps, yes);
    assert.equal(open.opened.length, 0);
    assert.match(open.err.join("\n"), /発行済みです/);
    const done = world({ marks: ["develop", "staging", "main"] });
    await runPr([], done.box, done.deps, yes);
    assert.match(done.err.join("\n"), /全段階にリリース済み/);
    const need = world();
    assert.equal(await runPr([], need.box, need.deps, async () => "need"), 20);
    const prot = world({ branch: "main" });
    prot.files.set("sf-tools/config/branches.txt", "main\n");
    assert.equal(await runPr([], prot.box, prot.deps, yes), 1);
});

test("ターゲットファイルがコミット前なら、PR を勧めない（--create はエラー）", async () => {
    const dirty = "?? sf-tools/release/feat/deploy-target.txt\n";
    const w = world({ dirty });
    assert.equal(await runPr([], w.box, w.deps, yes), 0);
    assert.deepEqual(w.opened, []);
    assert.match(w.err.join("\n"), /コミットしていない変更があります/);
    const c = world({ dirty });
    c.files.set("body.md", "b");
    assert.equal(await runPr(["--create", "--title", "t", "--body-file", "body.md"], c.box, c.deps, yes), 1);
    assert.ok(!c.calls.some((x) => x.args.join(" ").startsWith("pr create")));
});

test("最初の段階が次の PR 先のときは、なぜ最初からかを案内する（新しいコミットは未リリース）。2 段目以降では出さない", async () => {
    const first = world();
    await runPr([], first.box, first.deps, async () => "no");
    assert.match(
        first.err.join("\n"),
        /この先端のコミット a{7}は、まだ develop に出ていません（新しいコミットを積むと、前のコミットが出済みでも、develop → staging → main の順に、最初の段階から出します）/,
    );
    const second = world({ marks: ["develop"] });
    await runPr([], second.box, second.deps, async () => "no");
    assert.doesNotMatch(second.err.join("\n"), /まだ develop に出ていません/);
});
