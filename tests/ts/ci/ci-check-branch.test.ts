// src/core/ci/ci-check-branch.ts のテスト（wf-validate.yml の tier-switch v1 と同じ動き）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    hasContent,
    loadTiers,
    runCheckBranch,
    tierEnabled,
    toolingChange,
} from "../../../src/core/ci/ci-check-branch.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

function box(opts: {
    branches?: string | null;
    fetchFails?: boolean;
    shallow?: boolean;
    env?: Record<string, string>;
    files?: Record<string, string>;
}) {
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args.join(" ");
            if (a === "rev-parse --is-shallow-repository")
                return result({ stdout: opts.shallow ? "true\n" : "false\n" });
            if (a.startsWith("fetch origin main")) return opts.fetchFails ? result({ code: 1 }) : result();
            if (a.startsWith("show FETCH_HEAD:"))
                return opts.branches == null ? result({ code: 128 }) : result({ stdout: opts.branches });
            return result({ code: 1 });
        },
        [],
        opts.env ?? {},
    );
    for (const [k, v] of Object.entries(opts.files ?? {})) t.files.set(k, v);
    return t;
}

test("段階の読み込み: 浅いなら --depth=1・行の整形・段階でない名前は警告・branches.txt なしは known=false", async () => {
    const shallow = box({ shallow: true, branches: "# c\r\n main \nstaging\nfeature\n" });
    const sw = await loadTiers(shallow.box);
    assert.deepEqual(sw?.tiers, ["main", "staging", "feature"]);
    assert.equal(sw?.warnings.length, 1);
    assert.deepEqual(shallow.calls[1]?.args, ["fetch", "origin", "main", "--depth=1", "-q"]);
    const full = box({ branches: "main\n" });
    await loadTiers(full.box);
    assert.deepEqual(full.calls[1]?.args, ["fetch", "origin", "main", "-q"]);
    const none = await loadTiers(box({ branches: null }).box);
    assert.equal(none?.known, false);
    assert.equal(await loadTiers(box({ fetchFails: true }).box), null);
});

test("段階が有効か: main は常に有効・develop は staging もあるときだけ・known=false は常に有効", () => {
    const sw = (tiers: string[]) => ({ known: true, tiers, warnings: [] });
    assert.equal(tierEnabled("main", sw([])), true);
    assert.equal(tierEnabled("staging", sw(["main", "staging"])), true);
    assert.equal(tierEnabled("staging", sw(["main"])), false);
    assert.equal(tierEnabled("develop", sw(["main", "develop"])), false);
    assert.equal(tierEnabled("develop", sw(["main", "staging", "develop"])), true);
    assert.equal(tierEnabled("feature", sw(["main", "feature"])), false);
    assert.equal(tierEnabled("develop", { known: false, tiers: [], warnings: [] }), true);
});

test("実質的な内容: コメント・空行・セクション行だけなら、なし", () => {
    const t = box({ files: { a: "# c\n\n[files]\n  [members]\n", b: "# c\nforce-app/x\n", c: "\r\n" } });
    assert.equal(hasContent(t.box, "a"), false);
    assert.equal(hasContent(t.box, "b"), true);
    assert.equal(hasContent(t.box, "c"), false);
    assert.equal(hasContent(t.box, "none"), false);
});

const OUT = "gh-output";
const TARGET = { "sf-tools/release/feat/deploy-target.txt": "force-app/x\n" };

test("対象ファイル確認: main への PR は、段階を見ず、対象があれば skip=false", async () => {
    const t = box({ env: { HEAD_REF: "feat", BASE_REF: "main", GITHUB_OUTPUT: OUT }, files: TARGET });
    assert.equal(await runCheckBranch(t.box), 0);
    assert.equal(t.files.get(OUT), "skip=false\n");
    assert.equal(t.calls.length, 0);
});

test("対象ファイル確認: 対象がなければ skip=true", async () => {
    const t = box({ env: { HEAD_REF: "feat", BASE_REF: "main", GITHUB_OUTPUT: OUT } });
    assert.equal(await runCheckBranch(t.box), 0);
    assert.equal(t.files.get(OUT), "skip=true\n");
    assert.ok(t.out[0]?.includes("デプロイ対象なし"));
});

test("対象ファイル確認: develop が無効（staging もない）なら、検証しない（skip=true・notice）", async () => {
    const t = box({
        branches: "main\n",
        env: { HEAD_REF: "feat", BASE_REF: "develop", GITHUB_OUTPUT: OUT },
        files: TARGET,
    });
    assert.equal(await runCheckBranch(t.box), 0);
    assert.equal(t.files.get(OUT), "skip=true\n");
    assert.ok(t.out.some((l) => l.startsWith("::notice title=検証しません")));
    const on = box({
        branches: "main\nstaging\ndevelop\n",
        env: { HEAD_REF: "feat", BASE_REF: "feature-x", GITHUB_OUTPUT: OUT },
        files: TARGET,
    });
    assert.equal(await runCheckBranch(on.box), 0);
    assert.equal(on.files.get(OUT), "skip=false\n");
});

test("対象ファイル確認: main を取得できなければ失敗（1）・HEAD_REF が空でも失敗", async () => {
    const t = box({
        fetchFails: true,
        env: { HEAD_REF: "feat", BASE_REF: "staging", GITHUB_OUTPUT: OUT },
        files: TARGET,
    });
    assert.equal(await runCheckBranch(t.box), 1);
    assert.ok(t.out.some((l) => l.startsWith("::error title=段階を判定できません")));
    assert.equal(await runCheckBranch(box({ env: { BASE_REF: "main" } }).box), 1);
});

test("対象が空でも、版・ワークフローを変える PR は、組織へは出さず、印だけ付ける（mark_only=true）。読めなければ付けない", async () => {
    const run = async (gh: ReturnType<typeof result> | null) => {
        const t = fakeToolbox(
            (c: Call) => {
                if (c.command === "gh") return gh ?? result();
                return c.args.join(" ").startsWith("show FETCH_HEAD:")
                    ? result({ stdout: "main\nstaging\ndevelop\n" })
                    : result();
            },
            [],
            { HEAD_REF: "f", BASE_REF: "staging", GITHUB_OUTPUT: "out", REPOSITORY: "o/force-x", PR_NUMBER: "5" },
        );
        t.files.set("sf-tools/release/f/deploy-target.txt", "# c\n");
        await runCheckBranch(t.box);
        return t.files.get("out") ?? "";
    };
    assert.equal(await run(result({ stdout: "sf-tools/package.json\n" })), "skip=true\nmark_only=true\n");
    assert.equal(await run(result({ stdout: ".github/workflows/wf-validate.yml\n" })), "skip=true\nmark_only=true\n");
    assert.equal(await run(result({ stdout: "force-app/a.cls\n" })), "skip=true\n");
    assert.equal(await run(result({ code: 1 })), "skip=true\n");
});

test("版・ワークフローの変更の確認（toolingChange）: 環境変数がなければ no（gh は呼ばない）・一覧は 3000 件で切れるので、見つからなければ unknown", async () => {
    const none = fakeToolbox(() => result(), [], {});
    assert.deepEqual(await toolingChange(none.box), { state: "no", path: "" });
    assert.equal(none.calls.length, 0);
    const env = { REPOSITORY: "o/force-x", PR_NUMBER: "5" };
    const big = Array.from({ length: 3000 }, (_, i) => `force-app/f${i}.cls`).join("\n");
    const cut = fakeToolbox(() => result({ stdout: big }), [], env);
    assert.deepEqual(await toolingChange(cut.box), { state: "unknown", path: "" });
    const found = fakeToolbox(() => result({ stdout: `${big}\nsf-tools/package.json` }), [], env);
    assert.deepEqual(await toolingChange(found.box), { state: "yes", path: "sf-tools/package.json" });
    // gh の引数: 移動の前のパスも読む
    assert.match(
        cut.calls[0]?.args.join(" ") ?? "",
        /api --paginate repos\/o\/force-x\/pulls\/5\/files\?per_page=100 --jq .*previous_filename/,
    );
    const thrown = fakeToolbox(
        () => {
            throw new Error("x");
        },
        [],
        env,
    );
    assert.deepEqual(await toolingChange(thrown.box), { state: "unknown", path: "" });
});

test("段階として無効な PR は、版・ワークフローを変えても、印だけ付けない（mark_only を出さない）", async () => {
    const t = fakeToolbox(
        (c: Call) => {
            if (c.command === "gh") return result({ stdout: "sf-tools/package.json\n" });
            return c.args.join(" ").startsWith("show FETCH_HEAD:") ? result({ stdout: "main\n" }) : result();
        },
        [],
        { HEAD_REF: "f", BASE_REF: "staging", GITHUB_OUTPUT: "out", REPOSITORY: "o/force-x", PR_NUMBER: "5" },
    );
    await runCheckBranch(t.box);
    assert.equal(t.files.get("out"), "skip=true\n");
});
