// src/core/project/project-upgrade.ts のテスト
import assert from "node:assert/strict";
import { test } from "node:test";
import { runProjectUpgrade } from "../../../src/core/project/project-upgrade.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result, withOrigin } from "../fake-toolbox.ts";

const pkg = (v: string) => JSON.stringify({ name: "x", dependencies: { "@tama-create/sf-tools": v } });
const OLD = "1.4.0-dev.5";
const NEW = "1.4.0-dev.6";
const HEAD = "a".repeat(40);
const TEMPLATES = "sf-tools/node_modules/@tama-create/sf-tools/templates/.github/workflows";

type W = {
    pins?: Record<string, string>;
    branches?: string;
    dirty?: boolean;
    viewMissing?: boolean;
    installFail?: boolean;
    resume?: boolean;
    openPr?: string;
    failWorkflow?: string;
    refs?: string;
    known?: string[];
    mainHistory?: [string, string][];
    latest?: string;
    behind?: boolean;
    merged?: string;
    /** 失敗した実行に「始まっていない」の注記を付ける */
    notStarted?: boolean;
    /** 動かし直すと成功する */
    rerunFixes?: boolean;
};

function setup(w: W = {}) {
    const pins: Record<string, string> = { main: OLD, staging: OLD, develop: OLD, ...w.pins };
    let runId = 0;
    const runs = new Map<number, string>();
    const rerun = new Set<number>();
    const t = fakeToolbox((c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "git") {
            if (a.startsWith("remote get-url") || a.includes("remote.origin.url"))
                return result({ stdout: "https://github.com/me/force-shop.git\n" });
            if (a === "show origin/main:sf-tools/config/branches.txt")
                return result({ stdout: w.branches ?? "main\nstaging\ndevelop\n" });
            const shown = /^show origin\/(\w+):sf-tools\/package\.json$/.exec(a);
            if (shown) return result({ stdout: pkg(pins[shown[1] as string] as string) });
            if (a.startsWith("status")) return result({ stdout: w.dirty ? " M x\n" : "" });
            if (a === "symbolic-ref --short HEAD") return result({ stdout: "admin\n" });
            if (a.startsWith("rev-parse -q --verify refs/remotes/")) {
                const name = a.split("refs/remotes/origin/")[1] as string;
                const found = (w.resume === true && name.endsWith(NEW)) || (w.known ?? []).includes(name);
                return result({ code: found ? 0 : 1 });
            }
            if (a.startsWith("log origin/main"))
                return result({
                    stdout: (w.mainHistory ?? []).map((_, i) => `c${i}\t2026-12-19 10:00\tadmin\n`).join(""),
                });
            const at = /^show c(\d+)(\^1)?:sf-tools\/package\.json$/.exec(a);
            if (at) return result({ stdout: pkg(w.mainHistory?.[Number(at[1])]?.[at[2] ? 0 : 1] as string) });
            if (a.startsWith("for-each-ref")) return result({ stdout: w.refs ?? "" });
            if (a === "diff --cached --quiet") return result({ code: 1 });
            if (w.behind === true && a.startsWith("merge-base --is-ancestor origin/main")) return result({ code: 1 });
            return result();
        }
        if (c.command === "npm") {
            if (a.startsWith("view @tama-create/sf-tools dist-tags"))
                return result({
                    stdout: w.latest ? `{ "latest": "${w.latest}", "next": "${NEW}" }` : `{\n "next": "${NEW}"\n}`,
                });
            if (a.startsWith("view"))
                return w.viewMissing ? result({ code: 1 }) : result({ stdout: `${c.args[1]?.split("@").pop()}\n` });
            if (a.startsWith("ci")) {
                if (w.installFail) return result({ code: 1 });
                t.files.set(`${TEMPLATES}/wf-release.yml`, "new");
            }
            return result();
        }
        if (c.command === "gh") {
            if (a.startsWith("api user ")) return result({ stdout: "me\n" });
            if (a.startsWith("pr list"))
                return result({ stdout: a.includes("--state merged") ? (w.merged ?? "1\n") : (w.openPr ?? "") });
            if (a.startsWith("pr create")) {
                return result({ stdout: "https://github.com/me/force-shop/pull/7\n" });
            }
            if (a.includes("headRefOid")) return result({ stdout: `${HEAD}\n` });
            if (a.startsWith("run list")) {
                runs.set(++runId, c.args[c.args.indexOf("--workflow") + 1] as string);
                return result({ stdout: `${runId}\n` });
            }
            if (a.startsWith("run rerun")) rerun.add(Number(c.args[2]));
            if (a.startsWith("run view")) {
                const id = Number(c.args[2]);
                if (a.includes("--json status")) return result({ stdout: "completed\n" });
                if (a.includes("--json attempt")) return result({ stdout: rerun.has(id) ? "2\n" : "1\n" });
                if (!a.includes("--json"))
                    return result({ stdout: w.notStarted ? "X The job was not started because recent ...\n" : "" });
                const failed = runs.get(id) === w.failWorkflow && !(w.rerunFixes && rerun.has(id));
                return result({ stdout: failed ? "failure\n" : "success\n" });
            }
            return result();
        }
        return result();
    });
    t.files.set("sf-tools/package.json", pkg(OLD));
    t.files.set("sf-tools/package-lock.json", "old-lock");
    const done = (cmd: string, start: string) =>
        t.calls.filter((c) => c.command === cmd && c.args.join(" ").startsWith(start));
    const created = (head: string) =>
        done("gh", "pr create")
            .filter((c) => c.args[c.args.indexOf("--head") + 1]?.startsWith(head))
            .map((c) => c.args[c.args.indexOf("--base") + 1]);
    const bases = () => created("system-upgrade-");
    const rehearsals = () => created("system-rehearsal-");
    return { ...t, done, bases, rehearsals };
}

const always =
    (a: Answer | "need"): Ask =>
    async () =>
        a;

const answers = (list: Answer[], asked: string[] = []): Ask => {
    let i = 0;
    return async (_name, q) => {
        asked.push(q);
        return list[i++] ?? "yes";
    };
};

test("upgrade: 予行演習が全段階で成功したら、確認して develop → staging → main まで一気に上げる", async () => {
    const t = setup({ refs: `system-upgrade-sft-${NEW}\n` });
    const asked: string[] = [];
    assert.equal(await runProjectUpgrade([NEW], t.box, answers([], asked)), 0);
    assert.deepEqual(t.rehearsals(), ["develop", "staging", "main"]);
    assert.equal(t.done("gh", "pr close").length, 3, "予行演習の PR は閉じる");
    assert.deepEqual(t.bases(), ["develop", "staging", "main"]);
    assert.equal(t.done("gh", "pr merge").length, 3);
    assert.deepEqual(asked, [
        "me/force-shop で、続けますか？",
        "予行演習を始めますか？",
        "develop → staging → main を上げますか？（途中の段階で止める指定はできません。n: ここで中止します）",
    ]);
    assert.equal(t.files.get(".github/workflows/wf-release.yml"), "new");
    assert.equal(t.done("git", "checkout -f admin").length, 1, "実行前のブランチに戻る");
    assert.equal(t.done("git", "merge --ff-only origin/main").length, 1, "管理者用のクローンも新しくする");
    assert.match(t.err.join("\n"), /--rollback/);
});

test("upgrade: 予行演習の失敗・確認の拒否では、どの段階も上げない（予行演習の PR とブランチは片付ける）", async () => {
    const bad = setup({ failWorkflow: "wf-validate.yml" });
    assert.equal(await runProjectUpgrade([NEW], bad.box, always("yes")), 1);
    assert.equal(bad.done("gh", "pr merge").length, 0);
    assert.equal(bad.done("gh", "pr close").length, 3);
    assert.match(bad.err.join("\n"), /予行演習が失敗しました/);
    const no = setup();
    assert.equal(await runProjectUpgrade([NEW], no.box, answers(["yes", "yes", "no"])), 1);
    assert.equal(no.rehearsals().length, 3);
    assert.equal(no.done("gh", "pr merge").length, 0);
});

test("upgrade: リリースが失敗したら、そこで止める", async () => {
    const t = setup({ failWorkflow: "wf-release.yml" });
    assert.equal(await runProjectUpgrade([NEW], t.box, always("yes")), 1);
    assert.equal(t.done("gh", "pr merge").length, 1);
    assert.match(t.err.join("\n"), /wf-release が失敗しました/);
});

test("upgrade: 続きから。上がった段階は飛ばし、作業ブランチがあれば作り直さない", async () => {
    const t = setup({ resume: true, pins: { develop: NEW } });
    assert.equal(await runProjectUpgrade([NEW], t.box, always("yes")), 0);
    assert.equal(t.done("git", "checkout").length, 0);
    assert.deepEqual(t.bases(), ["staging", "main"]);
});

test("upgrade: --rollback は、予行演習をせず、全段階を前の版に戻す", async () => {
    const t = setup({ pins: { main: NEW, staging: NEW, develop: NEW }, mainHistory: [[OLD, NEW]] });
    const asked: string[] = [];
    assert.equal(await runProjectUpgrade(["--rollback"], t.box, answers([], asked)), 0);
    assert.deepEqual(asked, ["me/force-shop で、続けますか？", "戻しますか？"]);
    assert.deepEqual(t.rehearsals(), []);
    assert.deepEqual(t.bases(), ["develop", "staging", "main"]);
    assert.equal(t.done("git", `checkout -B system-upgrade-sft-${OLD} origin/main`).length, 1);
    assert.match(t.err.join("\n"), /組織にリリースした内容は、戻りません/);
    assert.match(t.err.join("\n"), /develop: 1\.4\.0-dev\.5 に下げました/);
    assert.doesNotMatch(t.err.join("\n"), /上げ/);
});

test("upgrade: 途中で止まったあとの --rollback は、main の版にそろえる。履歴がなく版がそろっていれば止める", async () => {
    const t = setup({ pins: { develop: NEW }, known: [`system-upgrade-sft-${NEW}`] });
    assert.equal(await runProjectUpgrade(["--rollback"], t.box, always("yes")), 0);
    assert.deepEqual(t.bases(), ["develop"]);
    const branch = `checkout -B system-upgrade-sft-${OLD} origin/system-upgrade-sft-${NEW}`;
    assert.equal(t.done("git", branch).length, 1);
    assert.equal(await runProjectUpgrade(["--rollback"], setup().box, always("yes")), 1);
    assert.equal(await runProjectUpgrade(["--rollback", NEW], setup().box, always("yes")), 1);
});

test("upgrade: npm にない版・確認の拒否・確認待ち・未コミットの変更では、何も変えない", async () => {
    for (const [w, answer, code] of [
        [{ viewMissing: true }, "yes", 1],
        [{}, "no", 1],
        [{}, "need", 20],
        [{ dirty: true }, "yes", 1],
    ] as const) {
        const t = setup(w);
        // 始めの確認は通して、実行の確認で答える
        const ask: Ask = async (_name, q) => (q.includes("続けますか") ? "yes" : answer);
        assert.equal(await runProjectUpgrade([NEW], t.box, ask), code);
        assert.equal(t.done("git", "checkout").length, 0);
        assert.equal(t.done("gh", "pr create").length, 0);
    }
});

test("upgrade: 新しい版を入れられなければ、実行前のブランチに戻って止める", async () => {
    const t = setup({ installFail: true });
    assert.equal(await runProjectUpgrade([NEW], t.box, always("yes")), 1);
    assert.equal(t.done("git", "checkout -f admin").length, 1);
    assert.equal(t.done("git", "push").length, 0);
});

test("upgrade: 入力の誤りと、実行できない場所では止まる", async () => {
    const run = (args: string[], box = setup().box) => runProjectUpgrade(args, box, always("yes"));
    assert.equal(await run([]), 1);
    assert.equal(await run(["abc"]), 1);
    assert.equal(await run(["1.4.0", "1.5.0"]), 1);
    assert.equal(await run(["--bad"]), 1);
    assert.equal(await run(["1.4.0"], withOrigin(setup().box, "https://github.com/acme/shop.git")), 1);
    for (const v of ["1.0.0; x", "-g", "1.0.0 --x", "1.0.0\n2"]) assert.equal(await run([v]), 1);
    const n = setup();
    n.files.set("sf-tools/package.json", "null");
    assert.equal(await runProjectUpgrade([NEW], n.box, always("yes")), 1);
});

test("upgrade: 全段階がその版なら何もしない。古い版に下げるときは警告する", async () => {
    const same = setup({ pins: { main: NEW, staging: NEW, develop: NEW } });
    assert.equal(await runProjectUpgrade([NEW], same.box, always("yes")), 0);
    assert.equal(same.done("gh", "pr create").length, 0);
    const down = setup();
    assert.equal(await runProjectUpgrade(["1.3.0"], down.box, answers(["yes", "no"])), 1);
    assert.match(down.err.join("\n"), /古い版に下げる段階があります/);
});

test("upgrade: --check は、固定している版と札を表示する（npm 12 の配列の出力も同じ）。札を取れなければ 2", async () => {
    const t = setup();
    assert.equal(await runProjectUpgrade(["--check"], t.box, always("yes")), 0);
    assert.match(t.err.join("\n"), /固定している版: 1\.4\.0-dev\.5/);
    assert.match(t.err.join("\n"), /試験版（next） 1\.4\.0-dev\.6/);
    assert.match(t.err.join("\n"), /段階の版: develop 1\.4\.0-dev\.5 ／ staging 1\.4\.0-dev\.5 ／ main 1\.4\.0-dev\.5/);
    const npm = (r: ReturnType<typeof result>) => {
        const u = fakeToolbox((c: Call) =>
            c.command === "npm"
                ? r
                : result({ stdout: c.args[0] === "remote" ? "https://github.com/acme/force-shop.git\n" : "" }),
        );
        u.files.set("sf-tools/package.json", pkg(OLD));
        return u;
    };
    const wrapped = npm(result({ stdout: '[\n {\n  "next": "1.4.0-dev.5"\n }\n]' }));
    assert.equal(await runProjectUpgrade(["--check"], wrapped.box, always("yes")), 0);
    assert.match(wrapped.err.join("\n"), /試験版（next） 1\.4\.0-dev\.5/);
    assert.equal(await runProjectUpgrade(["--check"], npm(result({ code: 1 })).box, always("yes")), 2);
});

test("upgrade: CLAUDE.md・AGENTS.md の案内が古い形なら、警告を出す（書き換えない）", async () => {
    const t = setup();
    t.files.set("CLAUDE.md", "@~/sf-tools/doc/ai-dev-loop.md\n");
    assert.equal(await runProjectUpgrade([NEW], t.box, always("yes")), 0);
    assert.match(t.err.join("\n"), /CLAUDE\.md.*の「sf-tools の案内」の行が、古い形です/);
    assert.equal(t.files.get("CLAUDE.md"), "@~/sf-tools/doc/ai-dev-loop.md\n");
});

test("upgrade: 版を省くと、最新の安定版に上げる。下げない", async () => {
    const up = setup({ latest: "1.4.0" });
    assert.equal(await runProjectUpgrade([], up.box, always("yes")), 0);
    assert.match(up.err.join("\n"), /最新の安定版 1\.4\.0 にします/);
    assert.equal(up.done("gh", "pr merge").length, 3);

    const newer = setup({ latest: "1.3.9" });
    assert.equal(await runProjectUpgrade([], newer.box, always("yes")), 0);
    assert.match(newer.err.join("\n"), /上げる版はありません/);
    assert.equal(newer.done("gh", "pr create").length, 0);

    const mixed = setup({ latest: "1.4.0", pins: { develop: "1.4.1-dev.1" } });
    assert.equal(await runProjectUpgrade([], mixed.box, always("yes")), 1);
    assert.equal(mixed.done("gh", "pr create").length, 0);

    // latest の札がない・試験版の形なら、版の指定を求める
    for (const latest of [undefined, "1.4.0-dev.9"]) {
        const none = setup({ latest });
        assert.equal(await runProjectUpgrade([], none.box, always("yes")), 1);
        assert.match(none.err.join("\n"), /版を指定して実行してください/);
    }
});

test("upgrade: --rollback は版を上げない。戻しが途中で止まっていれば続きを戻し、決められなければ止める", async () => {
    const half = setup({ pins: { main: NEW }, mainHistory: [[OLD, NEW]] });
    assert.equal(await runProjectUpgrade(["--rollback"], half.box, always("yes")), 0);
    assert.deepEqual(half.bases(), ["main"]);
    assert.match(half.err.join("\n"), /main: 1\.4\.0-dev\.6 → 1\.4\.0-dev\.5/);

    const odd = setup({ pins: { main: NEW, develop: "1.3.0" }, mainHistory: [[OLD, NEW]] });
    assert.equal(await runProjectUpgrade(["--rollback"], odd.box, always("yes")), 1);
    assert.match(odd.err.join("\n"), /戻し先を決められません/);
    assert.equal(odd.done("gh", "pr create").length, 0);
});

test("upgrade: 作業ブランチが残り、最後のリリースが成功していなければ、済みにせず止める", async () => {
    const t = setup({
        pins: { main: NEW, staging: NEW, develop: NEW },
        known: [`system-upgrade-sft-${NEW}`],
        failWorkflow: "wf-release.yml",
    });
    assert.equal(await runProjectUpgrade([NEW], t.box, always("yes")), 1);
    assert.match(t.err.join("\n"), /前回のリリースが終わっていないか/);
});

test("upgrade: コミットするのは、版のファイルと書き換えたワークフローだけ。main より古い作業ブランチは作り直す", async () => {
    const t = setup();
    assert.equal(await runProjectUpgrade([NEW], t.box, always("yes")), 0);
    const add = t.done("git", "add")[0]?.args ?? [];
    assert.deepEqual(add.slice(1), [
        "sf-tools/package.json",
        "sf-tools/package-lock.json",
        ".github/workflows/wf-release.yml",
    ]);

    const stale = setup({ known: [`system-upgrade-sft-${NEW}`], behind: true });
    await runProjectUpgrade([NEW], stale.box, always("yes"));
    assert.match(stale.err.join("\n"), /main より古いので、作り直します/);
    assert.equal(stale.done("git", "checkout -B").length, 1);
});

test("upgrade: まだ何もマージしていない作業ブランチは、リリースの確認で止めない", async () => {
    const t = setup({
        pins: { develop: NEW },
        known: [`system-upgrade-sft-${OLD}`],
        merged: "0\n",
        failWorkflow: "wf-release.yml",
    });
    await runProjectUpgrade([OLD], t.box, always("yes"));
    assert.doesNotMatch(t.err.join("\n"), /前回のリリースが終わっていないか/);
});

test("upgrade: Actions のジョブが始まらなかったときは、無料枠・支払いの問題だと出す", async () => {
    for (const failWorkflow of ["wf-validate.yml", "wf-release.yml"]) {
        const t = setup({ failWorkflow, notStarted: true });
        assert.equal(await runProjectUpgrade([NEW], t.box, always("yes")), 1);
        assert.match(t.err.join("\n"), /無料枠の使い切りか、支払いの問題/);
        assert.doesNotMatch(t.err.join("\n"), /が失敗しました/);
    }
});

test("upgrade: 開いたままの PR の失敗した検査は、1 回だけ動かし直す", async () => {
    const t = setup({
        resume: true,
        pins: { develop: NEW },
        openPr: "7\n",
        failWorkflow: "wf-validate.yml",
        rerunFixes: true,
    });
    assert.equal(await runProjectUpgrade([NEW], t.box, always("yes")), 1, "予行演習は、動かし直さない");
    const ok = setup({ openPr: "7\n", failWorkflow: "wf-sequence.yml", rerunFixes: true });
    assert.equal(await runProjectUpgrade([NEW], ok.box, always("yes")), 0);
    assert.ok(ok.done("gh", "run rerun").length > 0);
    const still = setup({ openPr: "7\n", failWorkflow: "wf-sequence.yml" });
    assert.equal(await runProjectUpgrade([NEW], still.box, always("yes")), 1);
    assert.equal(still.done("gh", "run rerun").length, 1);
    assert.match(still.err.join("\n"), /wf-sequence\.yml が失敗しました/);
});

test("上げ終わったら、このパソコンの sft も同じ版にそろえる。すべて済みのときも。失敗・中止・--check では動かさない", async () => {
    const matched: string[] = [];
    const match = async (v: string) => void matched.push(v);
    assert.equal(await runProjectUpgrade([NEW], setup().box, always("yes"), match), 0);
    assert.deepEqual(matched, [NEW]);
    matched.length = 0;
    assert.equal(await runProjectUpgrade([NEW], setup().box, answers(["yes", "yes", "no"]), match), 1);
    assert.equal((await runProjectUpgrade(["--check"], setup().box, always("yes"), match).catch(() => 2)) >= 0, true);
    assert.deepEqual(matched, []);
});
