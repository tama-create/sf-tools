// src/core/daily/promote-check.ts のテスト（偽物の gh・git で、R0〜R3 の流れを通す）
import assert from "node:assert/strict";
import { test } from "node:test";
import { mapLimit, type PromoteDeps, runPromoteCheck } from "../../../src/core/daily/promote-check.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const BRANCHES = "main\nstaging\ndevelop\n";

type World = {
    head?: string;
    /** コミット → 印のある段階 */
    marks?: Record<string, string[]>;
    pr?: { branch: string; target: string; cross?: boolean; head?: string };
    merged?: { number: number; oid: string; cross: boolean }[];
    currentBranch?: string;
    originHead?: string;
    branchesTxt?: string | null;
    /** PR が、出し先から変えたファイル */
    changed?: string[];
};

function setup(world: World, files: Record<string, string> = {}, pairs: Record<string, string[] | null> = {}) {
    const head = world.head ?? HEAD;
    const t = fakeToolbox((c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "git") {
            if (a === "rev-parse --is-inside-work-tree") return result({ stdout: "true\n" });
            if (a === "remote get-url origin") return result({ stdout: "https://github.com/o/force-a.git\n" });
            if (a === "fetch --quiet origin main") return result();
            if (a.startsWith("show origin/main:"))
                return world.branchesTxt === null
                    ? result({ code: 128 })
                    : result({ stdout: world.branchesTxt ?? BRANCHES });
            if (a === "rev-parse HEAD") return result({ stdout: `${head}\n` });
            if (a === "symbolic-ref --quiet --short HEAD")
                return result({ stdout: `${world.currentBranch ?? "feat"}\n` });
            if (a.startsWith("fetch --quiet origin ")) return result();
            if (a.startsWith("rev-parse origin/")) return result({ stdout: `${world.originHead ?? head}\n` });
            if (a.startsWith("diff --name-only")) return result({ stdout: (world.changed ?? []).join("\n") });
            if (a.startsWith("cat-file -e")) return result();
            if (a.startsWith("worktree")) return result();
        }
        if (c.command === "gh") {
            if (a.startsWith("pr view")) {
                const p = world.pr as NonNullable<World["pr"]>;
                return result({
                    stdout: `${JSON.stringify({ head: p.head ?? head, branch: p.branch, target: p.target, cross: p.cross ?? false, url: `https://github.com/o/force-a/pull/7` })}\n`,
                });
            }
            if (a.startsWith("api --paginate repos/o/force-a/commits/")) {
                const sha = c.args[2]?.split("/")[4] as string;
                const lines = (world.marks?.[sha] ?? []).map((tier) =>
                    JSON.stringify({
                        context: `sf-tools/released-${tier}`,
                        createdAt: "2026-12-01T00:00:00Z",
                        state: "success",
                        creator: "github-actions[bot]",
                        targetUrl: `https://github.com/o/force-a/actions/runs/${sha.slice(0, 3).charCodeAt(0)}`,
                    }),
                );
                return result({ stdout: lines.join("\n") });
            }
            if (a.startsWith("api repos/o/force-a/actions/runs/")) {
                const sha = Object.keys(world.marks ?? {}).find(
                    (s) => String(s.slice(0, 3).charCodeAt(0)) === c.args[1]?.split("/").pop(),
                );
                return result({
                    stdout: JSON.stringify({
                        repository: "o/force-a",
                        path: ".github/workflows/wf-release.yml",
                        event: "pull_request",
                        conclusion: "success",
                        headSha: sha,
                    }),
                });
            }
            if (a.startsWith("pr list") && a.includes("--state merged"))
                return result({ stdout: (world.merged ?? []).map((m) => JSON.stringify(m)).join("\n") });
            if (a.startsWith("pr list") && a.includes("--state open")) return result({ stdout: "" });
        }
        return result({ code: 1, stderr: `想定外の呼び出し: ${c.command} ${a}` });
    });
    for (const [path, text] of Object.entries(files)) t.files.set(path, text);
    const deps: PromoteDeps = {
        makeTempDir: () => "tmp",
        removeDir: () => {},
        buildPairs: async (dir) => (dir in pairs ? (pairs[dir] ?? null) : ["ApexClass:A"]),
    };
    return { ...t, deps };
}

const TARGETS = {
    "sf-tools/release/feat/deploy-target.txt": "# c\nforce-app/x\n",
    "sf-tools/release/feat/remove-target.txt": "# c\n",
};

function violationsOf(json: Record<string, unknown> | null): { rule: string; detail: string }[] {
    return (json?.violations ?? []) as { rule: string; detail: string }[];
}

async function run(
    args: string[],
    s: ReturnType<typeof setup>,
): Promise<{ code: number; json: Record<string, unknown> | null }> {
    const code = await runPromoteCheck(args, s.box, s.deps);
    const line = s.out.find((l) => l.startsWith("{"));
    return { code, json: line ? (JSON.parse(line) as Record<string, unknown>) : null };
}

test("引数: 足りない・不正・--only の誤りは、判断できない（2）", async () => {
    const s = setup({});
    for (const args of [
        [],
        ["--pr"],
        ["--pr", "0"],
        ["--pr", "x"],
        ["--plan", "--pr", "1"],
        ["--plan", "--only", "stack"],
        ["--pr", "1", "--only", "x"],
        ["--pr", "1", "--only", "stack", "--only", "sequence"],
        ["--zzz"],
    ]) {
        assert.equal(await runPromoteCheck(args, s.box, s.deps), 2, args.join(" "));
    }
});

test("PR: develop の印があれば、staging へ出せる（0）。JSON の形", async () => {
    const s = setup({ pr: { branch: "feat", target: "staging" }, marks: { [HEAD]: ["develop"] } }, TARGETS);
    const r = await run(["--pr", "7", "--json"], s);
    assert.equal(r.code, 0);
    assert.deepEqual(r.json, {
        mode: "pr",
        ok: true,
        skipped: false,
        branch: "feat",
        head: HEAD,
        target: "staging",
        next_tier: "",
        pr_open: "",
        tiers: ["develop", "staging", "main"],
        violations: [],
        error: "",
    });
});

test("PR: develop の印がなければ、R1 を破る（1）", async () => {
    const s = setup({ pr: { branch: "feat", target: "staging" }, marks: {} }, TARGETS);
    const r = await run(["--pr", "7", "--json"], s);
    assert.equal(r.code, 1);
    assert.equal(violationsOf(r.json)[0]?.rule, "R1");
});

test("PR: develop へ出すときは、前の段階がないので、R1 は見ない（0）", async () => {
    const s = setup({ pr: { branch: "feat", target: "develop" } }, TARGETS);
    assert.equal((await run(["--pr", "7"], s)).code, 0);
});

test("PR: 環境ブランチから段階へは出せない（R3 → 1）。--only stack では R3 を見ない", async () => {
    const s = setup({ pr: { branch: "staging", target: "main" } });
    assert.equal(violationsOf((await run(["--pr", "7", "--json"], s)).json)[0]?.rule, "R3");
    assert.equal(
        await runPromoteCheck(["--pr", "7"], setup({ pr: { branch: "staging", target: "main" } }).box, setup({}).deps),
        1,
    );
    assert.equal(
        await runPromoteCheck(
            ["--pr", "7", "--only", "stack"],
            setup({ pr: { branch: "staging", target: "main" } }).box,
            setup({}).deps,
        ),
        0,
    );
});

test("PR: 対象が空ならスキップ（0）・対象のファイルがなければ判断できない（2）・段階でない出し先はスキップ", async () => {
    const empty = setup(
        { pr: { branch: "feat", target: "staging" } },
        {
            "sf-tools/release/feat/deploy-target.txt": "# なし\n[files]\n",
            "sf-tools/release/feat/remove-target.txt": "",
        },
    );
    const r = await run(["--pr", "7", "--json"], empty);
    assert.equal(r.code, 0);
    assert.equal(r.json?.skipped, true);
    assert.equal((await run(["--pr", "7"], setup({ pr: { branch: "feat", target: "staging" } }))).code, 2);
    const other = await run(["--pr", "7", "--json"], setup({ pr: { branch: "feat", target: "release-x" } }));
    assert.equal(other.code, 0);
    assert.equal(other.json?.skipped, true);
});

test("PR: フォーク・HEAD の違い・段階の構成の誤り・branches.txt が読めないは、判断できない（2）", async () => {
    assert.equal(
        (await run(["--pr", "7"], setup({ pr: { branch: "feat", target: "staging", cross: true } }, TARGETS))).code,
        2,
    );
    assert.equal(
        (await run(["--pr", "7"], setup({ pr: { branch: "feat", target: "staging", head: OLD } }, TARGETS))).code,
        2,
    );
    assert.equal(
        (
            await run(
                ["--pr", "7"],
                setup({ branchesTxt: "main\ndevelop\n", pr: { branch: "feat", target: "staging" } }, TARGETS),
            )
        ).code,
        2,
    );
    assert.equal(
        (await run(["--pr", "7"], setup({ branchesTxt: null, pr: { branch: "feat", target: "staging" } }, TARGETS)))
            .code,
        2,
    );
});

test("PR: R2 前に出したリリースの部品が、今回にないと破る（1）。1 周した・別の PR・同じコミットは見ない", async () => {
    const world: World = {
        pr: { branch: "feat", target: "staging" },
        marks: { [HEAD]: ["develop"], [OLD]: ["staging"], ["c".repeat(40)]: ["staging", "main"] },
        merged: [
            { number: 3, oid: OLD, cross: false },
            { number: 4, oid: "c".repeat(40), cross: false },
            { number: 5, oid: HEAD, cross: false },
            { number: 6, oid: "d".repeat(40), cross: true },
        ],
    };
    const s = setup(world, TARGETS, { ".": ["ApexClass:A"], "tmp/wt-3": ["ApexClass:A", "ApexClass:Gone"] });
    const r = await run(["--pr", "7", "--json"], s);
    assert.equal(r.code, 1);
    const v = violationsOf(r.json)[0];
    assert.equal(v?.rule, "R2");
    assert.match(v?.detail ?? "", /ApexClass:Gone/);
    assert.ok(
        s.calls.some((c) => c.args.join(" ").startsWith("worktree remove --force tmp/wt-3")),
        "作業ツリーを片づける",
    );
    // 今回に * があれば、含まれる
    const ok = setup(world, TARGETS, { ".": ["ApexClass:*"], "tmp/wt-3": ["ApexClass:A", "ApexClass:Gone"] });
    assert.equal((await run(["--pr", "7"], ok)).code, 0);
    // 今回のマニフェストが作れなければ、判断できない
    const none = setup(world, TARGETS, { ".": null });
    assert.equal((await run(["--pr", "7"], none)).code, 2);
});

test("PR: R2 前のリリースの部品を保存してあれば、作業ツリーも部品の作成も省く。作ったものは、コミットを渡して保存させる。判定は同じ", async () => {
    const world: World = {
        pr: { branch: "feat", target: "staging" },
        marks: { [HEAD]: ["develop"], [OLD]: ["staging"] },
        merged: [{ number: 3, oid: OLD, cross: false }],
    };
    const worktreeAdds = (s: ReturnType<typeof setup>) =>
        s.calls.filter((c) => c.args.join(" ").startsWith("worktree add")).length;
    // 保存がない: 作業ツリーを作り、部品を作って（コミットを渡す）、破りを見つける
    const miss = setup(world, TARGETS);
    const built: { dir: string; key: string | undefined }[] = [];
    miss.deps.buildPairs = async (dir, _b, key) => {
        built.push({ dir, key });
        return dir === "." ? ["ApexClass:A"] : ["ApexClass:A", "ApexClass:Gone"];
    };
    miss.deps.cachedPairs = () => null;
    assert.equal((await run(["--pr", "7", "--json"], miss)).code, 1);
    assert.equal(worktreeAdds(miss), 1);
    assert.deepEqual(built, [
        { dir: ".", key: undefined },
        { dir: "tmp/wt-3", key: OLD },
    ]);
    // 保存がある: 作業ツリーを作らず、今回の分だけ作る。破りの判定は、保存の部品で同じ
    const hit = setup(world, TARGETS);
    const hitBuilt: string[] = [];
    hit.deps.buildPairs = async (dir) => {
        hitBuilt.push(dir);
        return ["ApexClass:A"];
    };
    hit.deps.cachedPairs = (oid, branch) =>
        oid === OLD && branch === "feat" ? ["ApexClass:A", "ApexClass:Gone"] : null;
    const r = await run(["--pr", "7", "--json"], hit);
    assert.equal(r.code, 1);
    assert.match(violationsOf(r.json)[0]?.detail ?? "", /ApexClass:Gone/);
    assert.equal(worktreeAdds(hit), 0);
    assert.deepEqual(hitBuilt, ["."]);
    // 保存があり、今回に含まれていれば、通る
    const pass = setup(world, TARGETS);
    pass.deps.buildPairs = async () => ["ApexClass:A", "ApexClass:Gone"];
    pass.deps.cachedPairs = () => ["ApexClass:A"];
    assert.equal((await run(["--pr", "7"], pass)).code, 0);
});

test("--plan: 印のない最初の段階が、次の出し先", async () => {
    const s = setup({ currentBranch: "feat", marks: { [HEAD]: ["develop"] } }, TARGETS);
    const r = await run(["--plan", "--json"], s);
    assert.equal(r.code, 0);
    assert.equal(r.json?.next_tier, "staging");
    assert.equal(r.json?.target, "staging");
    const all = await run(["--plan", "--json"], setup({ marks: { [HEAD]: ["develop", "staging", "main"] } }, TARGETS));
    assert.equal(all.json?.next_tier, "none");
});

test("--plan --quick: R2（マージ済みの PR の一覧・作業ツリー）を見ずに、次の段階だけ求める。--pr とは使えない", async () => {
    const world: World = {
        currentBranch: "feat",
        marks: { [HEAD]: ["develop"] },
        merged: [{ number: 3, oid: OLD, cross: false }],
    };
    const s = setup(world, TARGETS, { ".": ["ApexClass:A"], "tmp/wt-3": ["ApexClass:A", "ApexClass:Gone"] });
    const r = await run(["--plan", "--json", "--quick"], s);
    assert.equal(r.code, 0);
    assert.equal(r.json?.next_tier, "staging");
    assert.ok(
        !s.calls.some((c) => c.args.join(" ").startsWith("pr list --repo o/force-a --state merged")),
        "R2 の一覧を取らない",
    );
    assert.ok(!s.calls.some((c) => c.args[0] === "worktree"), "作業ツリーを作らない");
    assert.equal(
        (await run(["--pr", "7", "--quick"], setup({ pr: { branch: "feat", target: "staging" } }, TARGETS))).code,
        2,
    );
});

test("--plan: 環境ブランチの上は R3（1）・push していない・飛ばした印は判断できない（2）", async () => {
    assert.equal((await run(["--plan"], setup({ currentBranch: "main" }, TARGETS))).code, 1);
    assert.equal((await run(["--plan"], setup({ originHead: OLD }, TARGETS))).code, 2);
    assert.equal((await run(["--plan"], setup({ marks: { [HEAD]: ["staging"] } }, TARGETS))).code, 2);
});

test("PR: 対象が空でも、sf-tools の版・ワークフローを変える PR は、前の段階の印を求める（R1）。config だけなら求めない", async () => {
    const empty = {
        "sf-tools/release/feat/deploy-target.txt": "# なし\n",
        "sf-tools/release/feat/remove-target.txt": "",
    };
    const noMark = await run(
        ["--pr", "7", "--json"],
        setup({ pr: { branch: "feat", target: "staging" }, changed: [".github/workflows/wf-release.yml"] }, empty),
    );
    assert.equal(noMark.code, 1);
    assert.deepEqual(
        violationsOf(noMark.json).map((v) => v.rule),
        ["R1"],
    );
    const marked = await run(
        ["--pr", "7", "--json"],
        setup(
            {
                pr: { branch: "feat", target: "staging" },
                marks: { [HEAD]: ["develop"] },
                changed: ["sf-tools/package-lock.json"],
            },
            empty,
        ),
    );
    assert.equal(marked.code, 0);
    assert.equal(marked.json?.skipped, false);
    const configOnly = await run(
        ["--pr", "7", "--json"],
        setup(
            { pr: { branch: "feat", target: "staging" }, changed: ["sf-tools/config/branches.txt", "README.md"] },
            empty,
        ),
    );
    assert.equal(configOnly.code, 0);
    assert.equal(configOnly.json?.skipped, true);
    // マージ後（先端が出し先の祖先で、差分が空）でも、--tooling なら、前の段階の印を求める
    const afterMerge = await run(
        ["--pr", "7", "--tooling", "--json"],
        setup({ pr: { branch: "feat", target: "staging" }, changed: [] }, empty),
    );
    assert.equal(afterMerge.code, 1);
    assert.deepEqual(
        violationsOf(afterMerge.json).map((v) => v.rule),
        ["R1"],
    );
});

test("PR: 対象のファイルがなくても、版・ワークフローを変える PR は「空」として扱い、前の段階の印を求める。それ以外は、判断できない（2）", async () => {
    // --tooling（マージ後）・差分に版やワークフローがある（マージ前）のどちらでも、ファイルがないことで止まらない
    const afterMerge = await run(
        ["--pr", "7", "--tooling", "--json"],
        setup({ pr: { branch: "feat", target: "staging" }, changed: [] }),
    );
    assert.equal(afterMerge.code, 1);
    assert.deepEqual(
        violationsOf(afterMerge.json).map((v) => v.rule),
        ["R1"],
    );
    const marked = await run(
        ["--pr", "7", "--tooling", "--json"],
        setup({ pr: { branch: "feat", target: "staging" }, marks: { [HEAD]: ["develop"] }, changed: [] }),
    );
    assert.equal(marked.code, 0);
    const beforeMerge = await run(
        ["--pr", "7", "--json"],
        setup({ pr: { branch: "feat", target: "staging" }, changed: ["sf-tools/package-lock.json"] }),
    );
    assert.equal(beforeMerge.code, 1);
    assert.deepEqual(
        violationsOf(beforeMerge.json).map((v) => v.rule),
        ["R1"],
    );
    // 版・ワークフローの変更がなければ、ファイルがないままは、判断できない
    assert.equal(
        (await run(["--pr", "7"], setup({ pr: { branch: "feat", target: "staging" }, changed: ["README.md"] }))).code,
        2,
    );
});

test("PR: 対象のファイルの片方だけがなくても、あるほうで数える（check-branch と同じ）。あるほうに行があれば、空ではない（R2 を見る）", async () => {
    const onlyDeploy = { "sf-tools/release/feat/deploy-target.txt": "# c\nforce-app/x\n" };
    const r = await run(
        ["--pr", "7", "--json"],
        setup({ pr: { branch: "feat", target: "staging" }, marks: { [HEAD]: ["develop"] } }, onlyDeploy),
    );
    assert.equal(r.code, 0);
    assert.equal(r.json?.skipped, false);
    const onlyEmpty = { "sf-tools/release/feat/remove-target.txt": "# なし\n" };
    const e = await run(
        ["--pr", "7", "--json"],
        setup({ pr: { branch: "feat", target: "staging" }, changed: ["README.md"] }, onlyEmpty),
    );
    assert.equal(e.code, 0);
    assert.equal(e.json?.skipped, true);
});

test("--plan --quick: 直近 60 秒以内に取得していたら、git fetch を省く（--quick でないときは、必ず取得する）", async () => {
    const s = setup({ currentBranch: "feat", marks: { [HEAD]: ["develop"] } }, TARGETS);
    const fetches = () => s.calls.filter((c) => c.command === "git" && c.args[0] === "fetch").length;
    assert.equal((await run(["--plan", "--json", "--quick"], s)).code, 0);
    assert.equal(fetches(), 2); // main と、手元のブランチ
    // 書き込みの形（実ファイルでも読めるよう、改行は本物の改行）: 「時刻（ミリ秒）」「ブランチ」の 2 行
    assert.match(s.files.get("./sf-tools/logs/last-fetch.txt") ?? "", /^\d+\nfeat\n$/);
    assert.equal((await run(["--plan", "--json", "--quick"], s)).code, 0);
    assert.equal(fetches(), 2); // 省いた
    assert.equal((await run(["--plan", "--json"], s)).code, 0);
    assert.equal(fetches(), 4); // 表示用でなければ、必ず取得する
    // 古い印・別のブランチでは省かない
    s.files.set("./sf-tools/logs/last-fetch.txt", "1\nfeat\n");
    assert.equal((await run(["--plan", "--json", "--quick"], s)).code, 0);
    assert.equal(fetches(), 6);
});

test("mapLimit: 並びの順に返す。同時に動く数は limit まで", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running -= 1;
        return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, 40, 50, 60]);
    assert.equal(peak, 2);
});

test("mapLimit: 1 つ失敗したら、その失敗を投げ、まだ始めていない item は始めない", async () => {
    const started: number[] = [];
    await assert.rejects(
        mapLimit([1, 2, 3, 4, 5, 6, 7, 8], 2, async (n) => {
            started.push(n);
            await new Promise((r) => setTimeout(r, 5));
            if (n === 2) throw new Error("失敗しました");
            return n;
        }),
        /失敗しました/,
    );
    await new Promise((r) => setTimeout(r, 40));
    // 始めたのは、最初の同時の 2 つと、片方が終わって次を取った分だけ（8 個全部は始めない）
    assert.ok(started.length < 8, `始めた数: ${started.length}`);
    assert.ok(!started.includes(8));
});
