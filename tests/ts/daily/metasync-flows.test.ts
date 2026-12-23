// src/core/daily/metasync.ts の流れのテスト（検知・指紋・再試行・追加の取得・秘密の検査・git の切り替えなど。metasync.test.ts を補う）。
// 本体を、段階ごとの関数に分けるとき、動きが変わらないことを確かめるためのもの
import assert from "node:assert/strict";
import { test } from "node:test";
import { type MetasyncDeps, runMetasync } from "../../../src/core/daily/metasync.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const ORG_ID = "00D000000000001AAA";
const SF_LIST = JSON.stringify({ result: { nonScratchOrgs: [{ orgId: ORG_ID, username: "me@prod" }] } });
const STATE = "sf-tools/metasync/state.json";
const FP_STATE = "sf-tools/metasync/fingerprint.json";
const REAL_ACTIONS: Record<string, string> = {
    GITHUB_ACTIONS: "true",
    GITHUB_RUN_ID: "1",
    GITHUB_REPOSITORY: "o/force-a",
    GITHUB_WORKFLOW: "wf",
    RUNNER_OS: "Linux",
};

function deps(answer: "yes" | "no" = "yes"): MetasyncDeps & { removed: string[]; asked: string[] } {
    const removed: string[] = [];
    const asked: string[] = [];
    return {
        makeTempDir: () => "W",
        removeDir: (p) => removed.push(p),
        confirm: async (q) => {
            asked.push(q);
            return answer;
        },
        metasyncJs: "metasync.js",
        configDir: "cfg",
        today: () => "2026-12-04",
        removed,
        asked,
    };
}

type Reply = { code?: number; stdout?: string; stderr?: string };
type Script = {
    plan?: string;
    planCode?: number;
    vis?: string;
    dirty?: boolean;
    dirtyFirst?: boolean;
    untracked?: string;
    /** git status --porcelain の応答（取得の間の変更） */
    status?: string;
    /** 反映のあとの git status（計画にない変更）。code が 0 以外なら、調べられない */
    statusAfter?: { code?: number; stdout?: string };
    diff?: boolean;
    ahead?: string;
    head?: string;
    /** git status --porcelain の応答を、呼ばれた順に（最後のものを繰り返す） */
    statusSeq?: { code?: number; stdout?: string }[];
    /** 除外の設定にかかる、追跡していないファイル */
    ignored?: string;
    /** git add が失敗する */
    addFail?: boolean;
    /** 状態ファイルを HEAD に戻せない */
    restoreFail?: boolean;
    ignoredFail?: boolean;
    /** git diff --quiet（add のあとの未ステージの変更）が、違いありを返す */
    unstaged?: boolean;
    /** この回数だけ読んだあと、ブランチが変わったことにする */
    branchMovedAfter?: number;
    /** この回数だけ読んだあと、ステージの中身が変わったことにする */
    treeMovedAfter?: number;
    commitFail?: boolean;
    /** この回数だけ読んだあと、HEAD が動いたことにする */
    headMovedAfter?: number;
    fetchFail?: boolean;
    pullFail?: boolean;
    popFail?: boolean;
    ghVariable?: string;
    /** gh のユーザー（省くと、リポジトリのオーナー本人） */
    ghUser?: string;
    orgDisplayFail?: boolean;
    /** node（lib/metasync.js）の部品ごとの応答 */
    node?: Record<string, Reply>;
    /** sf project retrieve の応答を、呼ばれた順に */
    retrieve?: Reply[];
    metadata?: string | null;
};

function world(s: Script = {}, env: Record<string, string> = {}) {
    let staged = false;
    let diffCalls = 0;
    let statusCalls = 0;
    let branch = s.head;
    let headReads = 0;
    let branchReads = 0;
    let treeReads = 0;
    const retrieve = [...(s.retrieve ?? [])];
    const sleeps: number[] = [];
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args;
            if (c.command === "sf") {
                if (a[0] === "--version") return result({ stdout: "2.0.0" });
                if (a[0] === "org" && a[1] === "list") return result({ stdout: SF_LIST });
                if (a[0] === "org" && a[1] === "display")
                    return result({ code: s.orgDisplayFail ? 1 : 0, stdout: "{}" });
                if (a[0] === "project") {
                    const r = retrieve.shift() ?? { code: 0 };
                    return result({ code: r.code ?? 0, stdout: r.stdout ?? '{"status":0}', stderr: r.stderr ?? "" });
                }
            }
            if (c.command === "gh") {
                if (a[0] === "variable") return result({ stdout: `${s.ghVariable ?? ORG_ID}\n` });
                if (a[0] === "api" && a[1] === "user") return result({ stdout: `${s.ghUser ?? "o"}\n` });
                if (a[0] === "api" && a[1]?.startsWith("user/memberships/")) return result({ code: 1 });
                if (a[0] === "api") return result({ stdout: `${s.vis ?? "private"}\n` });
            }
            if (c.command === "git") {
                if (a[0] === "remote") return result({ stdout: "https://github.com/o/force-a.git\n" });
                if (a[0] === "symbolic-ref" && s.branchMovedAfter !== undefined && branchReads++ >= s.branchMovedAfter)
                    return result({ stdout: "other\n" });
                if (a[0] === "write-tree")
                    return result({
                        stdout: s.treeMovedAfter !== undefined && treeReads++ >= s.treeMovedAfter ? "t2\n" : "t1\n",
                    });
                if (a[0] === "commit" && s.commitFail) return result({ code: 1 });
                if (a[0] === "add" && s.addFail) return result({ code: 1 });
                if (a[0] === "checkout" && a[1] === "HEAD" && s.restoreFail && a[3]?.endsWith(".json"))
                    return result({ code: 1 });
                if (a[0] === "symbolic-ref")
                    return branch === "" ? result({ code: 1 }) : result({ stdout: `${branch ?? "main"}\n` });
                if (a[0] === "checkout" && a.length === 2) branch = a[1];
                if (a[0] === "rev-parse" && a[1] === "HEAD")
                    return result({
                        stdout:
                            s.headMovedAfter !== undefined && headReads++ >= s.headMovedAfter ? "moved\n" : "base\n",
                    });
                if (a[0] === "add") staged = true;
                if (a[0] === "diff-index") {
                    diffCalls++;
                    const dirty = s.dirty || (s.dirtyFirst && diffCalls === 1) || (s.diff && staged);
                    return result({ code: dirty ? 1 : 0 });
                }
                if (a[0] === "status") {
                    statusCalls++;
                    if (s.statusSeq) {
                        const r = s.statusSeq[Math.min(statusCalls, s.statusSeq.length) - 1];
                        return result({ code: r?.code ?? 0, stdout: r?.stdout ?? "" });
                    }
                    if (statusCalls > 1 && s.statusAfter)
                        return result({ code: s.statusAfter.code ?? 0, stdout: s.statusAfter.stdout ?? "" });
                    return result({ stdout: s.status ?? "" });
                }
                if (a[0] === "ls-files" && a.includes("--ignored"))
                    return result({ code: s.ignoredFail ? 1 : 0, stdout: s.ignored ?? "" });
                if (a[0] === "diff" && s.unstaged) return result({ code: 1 });
                if (a[0] === "ls-files") return result({ stdout: s.untracked ?? "" });
                if (a[0] === "rev-list") return result({ stdout: `${s.ahead ?? "0"}\n` });
                if (a[0] === "fetch") return result({ code: s.fetchFail ? 1 : 0 });
                if (a[0] === "pull") return result({ code: s.pullFail ? 1 : 0 });
                if (a[0] === "stash" && a[1] === "pop") return result({ code: s.popFail ? 1 : 0 });
                return result();
            }
            if (c.command === "node") {
                const sub = a[1] as string;
                const r = s.node?.[sub];
                if (sub === "root") return result({ code: r?.code ?? 0, stdout: r?.stdout ?? "force-app\n" });
                if (sub === "plan") return result({ code: s.planCode ?? r?.code ?? 0, stdout: r?.stdout ?? "計画\n" });
                return result({ code: r?.code ?? 0, stdout: r?.stdout ?? "" });
            }
            return result();
        },
        [],
        { SF_METASYNC_NODE: "node", SF_METASYNC_RETRY_WAIT: "0", ...env },
    );
    if (s.metadata !== null) t.files.set("./sf-tools/config/metadata.txt", s.metadata ?? "# c\nApexClass\r\nFlow\n");
    t.files.set("sfdx-project.json", "{}");
    t.files.set("W/plan.tsv", s.plan ?? "");
    t.box.clock.sleep = async (ms: number) => {
        sleeps.push(ms);
    };
    return { ...t, sleeps };
}

type World = ReturnType<typeof world>;
const gitCalls = (t: World, ...prefix: string[]) =>
    t.calls.filter((c) => c.command === "git" && prefix.every((p, i) => c.args[i] === p));
const nodeCalls = (t: World, sub: string) => t.calls.filter((c) => c.command === "node" && c.args[1] === sub);
const retrieves = (t: World) => t.calls.filter((c) => c.command === "sf" && c.args[0] === "project");
const logs = (t: World) => t.err.join("\n");
/** 本物の Actions のふりをする。token が true なら、GH_TOKEN も渡す（公開範囲の確認に要る） */
const actionsBox = (t: World, token = true) => ({
    ...t.box,
    env: (n: string) => (token && n === "GH_TOKEN" ? "t" : (REAL_ACTIONS[n] ?? t.box.env(n))),
});
const CFG = { detect: "cfg/metasync-detect.txt", fp: "cfg/metasync-fingerprint.txt", extra: "cfg/metasync-extra.txt" };
const CHANGES = "A\ta\nM\tb\n";

test("検知 on・変更なし(0): 取得も計画も省いて、終了コード 0", async () => {
    const t = world({ node: { detect: { code: 0 } } }, { SF_METASYNC_DETECT: "on" });
    t.files.set(CFG.detect, "x");
    assert.equal(await runMetasync([], t.box, deps()), 0);
    assert.equal(retrieves(t).length, 0);
    assert.equal(nodeCalls(t, "plan").length, 0);
    assert.match(logs(t), /検知の結果、Salesforce 組織側に変更はありませんでした（全件取得を省きました）/);
});

test("検知 on・変更あり(10): 取得して計画を作る。検知の呼び出しの引数", async () => {
    const t = world({ node: { detect: { code: 10 } } }, { SF_METASYNC_DETECT: "on" });
    t.files.set(CFG.detect, "x");
    assert.equal(await runMetasync([], t.box, deps()), 0);
    assert.equal(retrieves(t).length, 1);
    assert.equal(nodeCalls(t, "plan").length, 1);
    const a = nodeCalls(t, "detect")[0]?.args.slice(2).join(" ");
    assert.equal(
        a,
        `--org me@prod --types-file ./sf-tools/config/metadata.txt --table ${CFG.detect} --state ${STATE} --out-state W/state.new.json`,
    );
});

test("検知 on・変更なしでも、--full・未プッシュのコミット・--dry-run のときは、全件取得する", async () => {
    for (const [args, script, text] of [
        [["--full"], {}, /--full が指定されているため/],
        [[], { ahead: "2" }, /未プッシュのコミットがあるため/],
        [["--dry-run", "-y"], {}, /--dry-run のため/],
    ] as const) {
        const t = world({ ...script, node: { detect: { code: 0 } } }, { SF_METASYNC_DETECT: "on" });
        t.files.set(CFG.detect, "x");
        assert.equal(await runMetasync([...args], t.box, deps()), 0, args.join(" "));
        assert.equal(retrieves(t).length, 1, args.join(" "));
        assert.match(logs(t), text);
    }
});

test("検知の異常終了は、不明として全件取得する（11 のときは警告なし）。表がなければ、警告して全件取得", async () => {
    const bad = world({ node: { detect: { code: 1 } } }, { SF_METASYNC_DETECT: "on" });
    bad.files.set(CFG.detect, "x");
    assert.equal(await runMetasync([], bad.box, deps()), 0);
    assert.equal(retrieves(bad).length, 1);
    assert.match(logs(bad), /検知が異常終了しました（終了コード 1）/);
    const eleven = world({ node: { detect: { code: 11 } } }, { SF_METASYNC_DETECT: "on" });
    eleven.files.set(CFG.detect, "x");
    assert.equal(await runMetasync([], eleven.box, deps()), 0);
    assert.doesNotMatch(logs(eleven), /検知が異常終了/);
    assert.equal(retrieves(eleven).length, 1);
    const none = world({}, { SF_METASYNC_DETECT: "on" });
    assert.equal(await runMetasync([], none.box, deps()), 0);
    assert.match(logs(none), /検知の区分の表が見つかりません/);
    assert.equal(nodeCalls(none, "detect").length, 0);
    assert.equal(retrieves(none).length, 1);
});

test("検知 on・指紋 on の結果が分かれたら、全件取得する", async () => {
    const t = world(
        { node: { detect: { code: 0 }, fingerprint: { code: 10 } } },
        {
            SF_METASYNC_DETECT: "on",
            SF_METASYNC_FINGERPRINT: "on",
        },
    );
    t.files.set(CFG.detect, "x");
    t.files.set(CFG.fp, "x");
    assert.equal(await runMetasync([], t.box, deps()), 0);
    assert.equal(retrieves(t).length, 1);
    assert.match(logs(t), /結果が分かれたため（検知: 0 ／ 指紋: 10。0 = 変更なし）/);
    // 指紋の呼び出しの引数
    const fp = nodeCalls(t, "fingerprint")[0]?.args.slice(2).join(" ");
    assert.equal(
        fp,
        `--org me@prod --fp-config ${CFG.fp} --repo . --types-file ./sf-tools/config/metadata.txt --state ${FP_STATE} --out-state W/fp.new.json --out-report W/fp.report.json`,
    );
});

test("指紋 on・変更なしなら省く。検知が shadow で『変更あり』なら、見逃しの警告を出す", async () => {
    const t = world(
        { node: { detect: { code: 10 }, fingerprint: { code: 0 } } },
        {
            SF_METASYNC_DETECT: "shadow",
            SF_METASYNC_FINGERPRINT: "on",
        },
    );
    t.files.set(CFG.detect, "x");
    t.files.set(CFG.fp, "x");
    assert.equal(await runMetasync([], t.box, deps()), 0);
    assert.equal(retrieves(t).length, 0);
    assert.match(logs(t), /検知は『変更あり』ですが、指紋は『変更なし』でした/);
    assert.match(logs(t), /一覧の指紋の結果、Salesforce 組織側に変更はありませんでした/);
});

test("検知の状態: shadow で変更(10)なら、反映のあとに保存して git add に含め、コミット本文に書く。変更なしの更新だけなら、その旨", async () => {
    const withChanges = world(
        { plan: CHANGES, diff: true, node: { detect: { code: 10 } } },
        { SF_METASYNC_DETECT: "shadow" },
    );
    withChanges.files.set(CFG.detect, "x");
    withChanges.files.set("W/state.new.json", "NEW-STATE");
    assert.equal(await runMetasync([], withChanges.box, deps()), 0);
    assert.equal(withChanges.files.get(STATE), "NEW-STATE");
    assert.deepEqual(gitCalls(withChanges, "add")[0]?.args, ["add", "-A", "--", "force-app", STATE]);
    assert.equal(
        gitCalls(withChanges, "commit")[0]?.args[4],
        "追加 1 件 / 変更 1 件 / 削除 0 件 / 削除の保留 0 件（検知の状態も更新）",
    );
    const onlyState = world({ plan: "", diff: true, node: { detect: { code: 11 } } }, { SF_METASYNC_DETECT: "shadow" });
    onlyState.files.set(CFG.detect, "x");
    onlyState.files.set("W/state.new.json", "S2");
    assert.equal(await runMetasync([], onlyState.box, deps()), 0);
    assert.match(gitCalls(onlyState, "commit")[0]?.args[4] ?? "", /（検知の状態の更新のみ）$/);
});

test("指紋の状態: 保存して git add に含める。検知の状態と両方なら『検知・指紋の状態』", async () => {
    const both = world(
        { plan: CHANGES, diff: true, node: { detect: { code: 10 }, fingerprint: { code: 10 } } },
        {
            SF_METASYNC_DETECT: "shadow",
            SF_METASYNC_FINGERPRINT: "shadow",
        },
    );
    for (const f of [CFG.detect, CFG.fp, "W/state.new.json", "W/fp.new.json", "W/fp.report.json"])
        both.files.set(f, "x");
    assert.equal(await runMetasync([], both.box, deps()), 0);
    assert.deepEqual(gitCalls(both, "add")[0]?.args, ["add", "-A", "--", "force-app", STATE, FP_STATE]);
    assert.match(gitCalls(both, "commit")[0]?.args[4] ?? "", /（検知・指紋の状態も更新）$/);
    // 指紋の影の比較（fpcompare）は、指紋の報告があれば動く。失敗は警告にとどめる
    assert.equal(nodeCalls(both, "fpcompare").length, 1);
    const cmp = world(
        { plan: CHANGES, diff: true, node: { fingerprint: { code: 10 }, fpcompare: { code: 1 } } },
        {
            SF_METASYNC_FINGERPRINT: "shadow",
        },
    );
    for (const f of [CFG.fp, "W/fp.new.json", "W/fp.report.json"]) cmp.files.set(f, "x");
    assert.equal(await runMetasync([], cmp.box, deps()), 0);
    assert.match(logs(cmp), /指紋の影の比較に失敗しました/);
    assert.match(gitCalls(cmp, "commit")[0]?.args[4] ?? "", /（指紋の状態も更新）$/);
});

test("検知は『変更なし』だったのに計画に変更があれば、警告に先頭 10 件を出す", async () => {
    const t = world({ plan: CHANGES, diff: true, node: { detect: { code: 0 } } }, { SF_METASYNC_DETECT: "shadow" });
    t.files.set(CFG.detect, "x");
    assert.equal(await runMetasync([], t.box, deps()), 0);
    assert.match(logs(t), /検知は「変更なし」でしたが、実際は 2 件の変更がありました/);
    assert.match(logs(t), /\[WARNING\] {3}A a/);
});

test("取得: 一時的なエラーなら待って 1 回だけやり直す。それ以外の失敗・2 回続けての失敗は、終了コード 1", async () => {
    const retry = world({ retrieve: [{ code: 1, stderr: "ECONNRESET" }, { code: 0 }] });
    assert.equal(await runMetasync(["--dry-run", "-y"], retry.box, deps()), 0);
    assert.equal(retrieves(retry).length, 2);
    assert.deepEqual(retry.sleeps, [0]);
    assert.match(logs(retry), /1 回だけやり直します/);
    const hard = world({ retrieve: [{ code: 1, stderr: "INVALID_LOGIN" }] });
    assert.equal(await runMetasync(["--dry-run", "-y"], hard.box, deps()), 1);
    assert.equal(retrieves(hard).length, 1);
    assert.deepEqual(hard.sleeps, []);
    const twice = world({
        retrieve: [
            { code: 1, stderr: "503" },
            { code: 1, stderr: "503" },
        ],
    });
    assert.equal(await runMetasync(["--dry-run", "-y"], twice.box, deps()), 1);
    assert.equal(retrieves(twice).length, 2);
    assert.match(logs(twice), /メタデータの取得に失敗しました/);
});

test("--json: 取得の応答（先頭 2000 文字）を出す。秘密は伏せる", async () => {
    const t = world({ retrieve: [{ code: 0, stdout: "x".repeat(2500) }] });
    assert.equal(await runMetasync(["--dry-run", "-y", "--json"], t.box, deps()), 0);
    const line = t.err.find((l) => l.includes("取得の応答（先頭 2000 文字）")) ?? "";
    assert.ok(line.length > 2000 && line.length < 2100);
});

test("追加の取得（on）: 名前を集め（12 = 取る部品なし・0 = 取る・それ以外 = 失敗）、計画へ状態を渡す", async () => {
    const planArgs = (t: World) => nodeCalls(t, "plan")[0]?.args.join(" ") ?? "";
    const run = async (manifest: Reply, retrieve: Reply[] = []) => {
        const t = world(
            { plan: "", node: { manifest }, retrieve: [{ code: 0 }, ...retrieve] },
            { SF_METASYNC_EXTRA: "on" },
        );
        t.files.set(CFG.extra, "x");
        assert.equal(await runMetasync(["--dry-run", "-y"], t.box, deps()), 0);
        return t;
    };
    const none = await run({ code: 12 });
    assert.equal(retrieves(none).length, 1);
    assert.match(planArgs(none), /--extra-config cfg\/metasync-extra\.txt --extra-state ok/);
    assert.doesNotMatch(planArgs(none), /--extra-json/); // 取得していないので、応答は渡さない
    const ok = await run({ code: 0 }, [{ code: 0 }]);
    assert.equal(retrieves(ok).length, 2);
    assert.ok(retrieves(ok)[1]?.args.includes("--manifest"));
    assert.match(planArgs(ok), /--extra-state ok --extra-json W\/extra\.retrieve\.json/);
    assert.match(logs(ok), /追加の取得: 完了/);
    const failedRetrieve = await run({ code: 0 }, [{ code: 1, stderr: "INVALID" }]);
    assert.match(planArgs(failedRetrieve), /--extra-state failed/);
    assert.match(logs(failedRetrieve), /追加の取得は行えませんでした/);
    const failedNames = await run({ code: 1 });
    assert.equal(retrieves(failedNames).length, 1);
    assert.match(planArgs(failedNames), /--extra-state failed/);
    // 表がなければ、計画を作らずに終了コード 1
    const noTable = world({ plan: "" }, { SF_METASYNC_EXTRA: "on" });
    assert.equal(await runMetasync(["--dry-run", "-y"], noTable.box, deps()), 1);
    assert.equal(nodeCalls(noTable, "plan").length, 0);
    // 追加の取得が off でも、表があれば、計画へ off を渡す
    const off = world({ plan: "" });
    off.files.set(CFG.extra, "x");
    assert.equal(await runMetasync(["--dry-run", "-y"], off.box, deps()), 0);
    assert.match(planArgs(off), /--extra-config cfg\/metasync-extra\.txt --extra-state off/);
});

test("計画: 0・3 以外は終了コード 1。--allow-mass-delete は計画へ渡す。直近のコミットの一覧を、計画へ渡す", async () => {
    assert.equal(await runMetasync(["--dry-run", "-y"], world({ planCode: 2 }).box, deps()), 1);
    const t = world({ plan: "" });
    assert.equal(await runMetasync(["--dry-run", "-y", "--allow-mass-delete"], t.box, deps()), 0);
    const plan = nodeCalls(t, "plan")[0]?.args.join(" ") ?? "";
    assert.match(plan, /--allow-mass-delete/);
    assert.match(plan, /--recent-files W\/recent\.txt --retrieve-json W\/retrieve\.json/);
    assert.equal(gitCalls(t, "log").length, 1);
});

test("秘密の検査: on で検査そのものが失敗なら 4（Slack へ通知）。shadow なら止めない。off なら動かさない", async () => {
    const notify = { SLACK_BOT_TOKEN: "tok", SLACK_CHANNEL_ID: "C1" };
    const onFail = world(
        { plan: CHANGES, diff: true, node: { scan: { code: 2 } } },
        { SF_METASYNC_SECRET_SCAN: "on", ...notify },
    );
    assert.equal(await runMetasync([], onFail.box, deps()), 4);
    assert.match(logs(onFail), /秘密情報の検査に失敗しました（終了コード 2）/);
    assert.equal(gitCalls(onFail, "commit").length, 0);
    assert.ok(onFail.calls.some((c) => c.command === "curl"));
    const shadowFail = world(
        { plan: CHANGES, diff: true, node: { scan: { code: 2 } } },
        { SF_METASYNC_SECRET_SCAN: "shadow" },
    );
    assert.equal(await runMetasync([], shadowFail.box, deps()), 0);
    assert.match(logs(shadowFail), /shadow のため、止めません/);
    const off = world({ plan: CHANGES, diff: true }, { SF_METASYNC_SECRET_SCAN: "off" });
    assert.equal(await runMetasync([], off.box, deps()), 0);
    assert.equal(nodeCalls(off, "scan").length, 0);
});

test("秘密の疑い(10): on なら 4 で止め、報告の先頭を Slack へ。許可の一覧があれば渡す。--dry-run では通知しない", async () => {
    const env = { SF_METASYNC_SECRET_SCAN: "on", SLACK_BOT_TOKEN: "tok", SLACK_CHANNEL_ID: "C1" };
    const t = world({ plan: CHANGES, diff: true, node: { scan: { code: 10 } } }, env);
    t.files.set("./sf-tools/config/metasync-secret-allow.txt", "x");
    t.files.set("W/scan.report.tsv", "rule1\tpath/a\tghp_abcdefghij0123456789\tdetail\n");
    assert.equal(await runMetasync([], t.box, deps()), 4);
    assert.ok(nodeCalls(t, "scan")[0]?.args.includes("--allow"));
    const slack = t.calls.find((c) => c.command === "curl");
    assert.match(slack?.args.join(" ") ?? "", /rule1/);
    assert.doesNotMatch(slack?.args.join(" ") ?? "", /abcdefghij0123456789/); // 本文は、伏せ字を通してから送る
    const dry = world({ plan: CHANGES, node: { scan: { code: 10 } } }, env);
    assert.equal(await runMetasync(["--dry-run", "-y"], dry.box, deps()), 4);
    assert.equal(
        dry.calls.some((c) => c.command === "curl"),
        false,
    );
});

test("未プッシュのコミットだけ: 確認してから push する（N なら 1）。Actions では確認しない", async () => {
    const t = world({ plan: "", ahead: "2" });
    const d = deps();
    assert.equal(await runMetasync([], t.box, d), 0);
    assert.equal(gitCalls(t, "commit").length, 0);
    assert.equal(gitCalls(t, "push").length, 1);
    assert.ok(d.asked.some((q) => q.includes("上記のコミットを main にプッシュします")));
    const no = world({ plan: "", ahead: "2" });
    assert.equal(await runMetasync([], no.box, deps("no")), 1);
    assert.equal(gitCalls(no, "push").length, 0);
    const actions = world({ plan: "", ahead: "2" });
    const ad = deps();
    assert.equal(await runMetasync([], actionsBox(actions), ad), 0);
    assert.equal(gitCalls(actions, "push").length, 1);
    assert.equal(ad.asked.length, 0);
});

test("元のブランチが main でないときは、退避して main へ切り替え、終わったら戻して退避を戻す", async () => {
    const t = world({ head: "feat", dirtyFirst: true, plan: "" });
    assert.equal(await runMetasync([], t.box, deps()), 0);
    const order = t.calls.filter((c) => c.command === "git").map((c) => c.args.slice(0, 2).join(" "));
    const at = (cmd: string, from = 0) => order.indexOf(cmd, from);
    assert.ok(at("stash") >= 0 && at("checkout main") > at("stash"));
    assert.ok(at("checkout feat") > at("checkout main"));
    assert.ok(at("stash pop") > at("checkout feat"));
    // 戻せなかったときは、警告（退避は残す）
    const pop = world({ head: "feat", dirtyFirst: true, popFail: true });
    assert.equal(await runMetasync([], pop.box, deps()), 0);
    assert.match(logs(pop), /退避した変更を戻せませんでした/);
});

test("git の失敗: fetch は警告で続ける・pull は rebase を中止して 1・detached HEAD は 1", async () => {
    const fetchFail = world({ fetchFail: true });
    assert.equal(await runMetasync([], fetchFail.box, deps()), 0);
    assert.match(logs(fetchFail), /git fetch に失敗しました/);
    const pullFail = world({ pullFail: true });
    assert.equal(await runMetasync([], pullFail.box, deps()), 1);
    assert.equal(gitCalls(pullFail, "rebase", "--abort").length, 1);
    assert.equal(await runMetasync([], world({ head: "" }).box, deps()), 1);
});

test("前提の失敗: メタデータ設定がない・一時プロジェクトの準備に失敗・不正なモードは 1。後始末で一時フォルダを消す", async () => {
    assert.equal(await runMetasync([], world({ metadata: null }).box, deps()), 1);
    const root = world({ node: { root: { code: 1, stdout: "" } } });
    const d = deps();
    assert.equal(await runMetasync([], root.box, d), 1);
    assert.deepEqual(d.removed, []); // 一時フォルダを作る前に失敗
    assert.equal(await runMetasync([], world({}, { SF_METASYNC_DETECT: "maybe" }).box, deps()), 1);
    const afterRetrieve = world({ retrieve: [{ code: 1, stderr: "INVALID" }] });
    const d2 = deps();
    assert.equal(await runMetasync(["--dry-run", "-y"], afterRetrieve.box, d2), 1);
    assert.deepEqual(d2.removed, ["W"]);
});

test("接続先の組織: Actions は prod。手元は GitHub の SF_ORG_ID_PROD から探す。見つからない・表示できないは 1", async () => {
    const ok = world({ plan: "" });
    assert.equal(await runMetasync([], actionsBox(ok), deps()), 0);
    assert.ok(ok.calls.some((c) => c.command === "sf" && c.args.join(" ") === "org display --target-org prod --json"));
    assert.equal(await runMetasync([], actionsBox(world({ orgDisplayFail: true })), deps()), 1);
    assert.equal(await runMetasync([], world({ ghVariable: "" }).box, deps()), 1);
    assert.equal(await runMetasync([], world({ ghVariable: "00D000000000009AAA" }).box, deps()), 1);
    assert.equal(await runMetasync([], world({ orgDisplayFail: true }).box, deps()), 1);
});

test("公開範囲: 確認できないときも 5（取得しない）。Actions でトークンがなければ、その案内。--dry-run では通知しない", async () => {
    const unknown = world({ vis: "" }, { SF_METASYNC_VIS_RETRY_WAIT: "0" });
    assert.equal(await runMetasync([], unknown.box, deps()), 5);
    assert.equal(retrieves(unknown).length, 0);
    assert.match(logs(unknown), /リポジトリの公開・非公開を確認できませんでした/);
    const noToken = world({ vis: "public" });
    assert.equal(await runMetasync([], actionsBox(noToken, false), deps()), 5);
    assert.match(logs(noToken), /GH_TOKEN が渡されていません/);
    const internal = world({ vis: "internal", plan: "" });
    assert.equal(await runMetasync([], internal.box, deps()), 0);
    const dry = world({ vis: "public" }, { SLACK_BOT_TOKEN: "tok", SLACK_CHANNEL_ID: "C1" });
    assert.equal(await runMetasync(["--dry-run", "-y"], dry.box, deps()), 5);
    assert.equal(
        dry.calls.some((c) => c.command === "curl"),
        false,
    );
});

test("管理者の警告と確認: 手元は警告を出して確認する（-y と --dry-run で省く）。Actions は省く", async () => {
    const t = world({ plan: "" });
    const d = deps();
    assert.equal(await runMetasync([], t.box, d), 0);
    assert.match(t.err.join("\n"), /このコマンドは管理者専用です/);
    assert.equal(d.asked[0], "o/force-a で、続けますか？");
    const no = world({ plan: "" });
    assert.equal(await runMetasync([], no.box, deps("no")), 1);
    assert.equal(retrieves(no).length, 0);
    const actions = world({ plan: "" });
    const ad = deps();
    assert.equal(await runMetasync([], actionsBox(actions), ad), 0);
    assert.doesNotMatch(logs(actions), /このコマンドは管理者専用です/);
});

test("手元では、gh のユーザーが管理者でなければ、-y でも、聞かず・取得せず・ブランチも変えずに止まる。Actions では確かめない", async () => {
    for (const args of [[], ["--dry-run", "-y"]]) {
        const t = world({ plan: "", ghUser: "dev", head: "feature/x" });
        const d = deps();
        assert.equal(await runMetasync(args, t.box, d), 1);
        assert.match(logs(t), /gh の認証ユーザー（dev）がリポジトリオーナー（o）と一致せず/);
        assert.deepEqual(d.asked, []);
        assert.equal(retrieves(t).length, 0);
        // main へ切り替えない（後始末の「元のブランチへ戻る」は、同じブランチなので何も変えない）
        assert.equal(gitCalls(t, "checkout", "main").length, 0);
        assert.equal(gitCalls(t, "stash").length, 0);
    }
    const actions = world({ plan: "", ghUser: "dev" });
    assert.equal(await runMetasync([], actionsBox(actions), deps()), 0);
});

test("取得の間にパッケージのフォルダが変わったら、反映もコミットもせずに止める（後始末で消さない）", async () => {
    const t = world({ plan: CHANGES, diff: true, status: "?? force-app/new.cls\n" });
    assert.equal(await runMetasync([], t.box, deps()), 1);
    assert.equal(nodeCalls(t, "apply").length, 0);
    assert.equal(gitCalls(t, "add").length, 0);
    assert.equal(gitCalls(t, "clean").length, 0);
});

test("反映のあとに計画にない変更がある・調べられないときは、add も消すこともせず、元のブランチへ戻らない", async () => {
    for (const statusAfter of [{ stdout: "?? force-app/other.cls\0" }, { code: 128 }]) {
        const t = world({ plan: CHANGES, diff: true, head: "feature/x", dirtyFirst: true, statusAfter });
        assert.equal(await runMetasync([], t.box, deps()), 1);
        assert.equal(nodeCalls(t, "apply").length, 1);
        if (statusAfter.stdout) assert.match(logs(t), /force-app\/other\.cls/);
        assert.equal(gitCalls(t, "add").length, 0);
        assert.equal(gitCalls(t, "clean").length, 0);
        assert.equal(gitCalls(t, "checkout", "feature/x").length, 0);
        assert.equal(gitCalls(t, "stash", "pop").length, 0);
    }
});

test("反映の前後に HEAD が動いていたら、コミットせず、何も戻さない", async () => {
    // 1 回読んだあと（反映の前）と、2 回読んだあと（反映のあと）
    for (const [headMovedAfter, applied] of [
        [1, 0],
        [2, 1],
    ] as const) {
        const t = world({ plan: CHANGES, diff: true, head: "feature/x", headMovedAfter });
        assert.equal(await runMetasync([], t.box, deps()), 1);
        assert.equal(nodeCalls(t, "apply").length, applied);
        assert.equal(gitCalls(t, "add").length, 0);
        assert.equal(gitCalls(t, "clean").length, 0);
        assert.equal(gitCalls(t, "checkout", "feature/x").length, 0);
    }
});

test("反映の前に状態を調べられない・add のあとに編集された: コミットも、元のブランチへ戻ることもしない", async () => {
    const edited = { stdout: " M a\0" };
    for (const [statusSeq, applied] of [
        [[{ code: 128 }], 0],
        [[{}, {}, edited], 1],
    ] as const) {
        const t = world({ plan: CHANGES, diff: true, head: "feature/x", dirtyFirst: true, statusSeq: [...statusSeq] });
        assert.equal(await runMetasync([], t.box, deps()), 1);
        assert.equal(nodeCalls(t, "apply").length, applied);
        assert.equal(gitCalls(t, "commit").length, 0);
        assert.equal(gitCalls(t, "clean").length, 0);
        assert.equal(gitCalls(t, "checkout", "feature/x").length, 0);
        assert.equal(gitCalls(t, "stash", "pop").length, 0);
    }
});

test("push だけの確認を待つあいだの編集は、後始末で消さない", async () => {
    const t = world({ plan: CHANGES, head: "feature/x", ahead: "1", statusSeq: [{}, {}, {}, { stdout: " M a\0" }] });
    assert.equal(await runMetasync([], t.box, deps()), 0);
    assert.equal(gitCalls(t, "clean").length, 0);
    assert.equal(gitCalls(t, "checkout", "HEAD").length, 0);
    assert.equal(gitCalls(t, "checkout", "feature/x").length, 0);
});

test("add のあとにブランチ・HEAD が動いたら、コミットしない", async () => {
    // 読むのは: 開始のブランチ 1 回と、確認（反映の前・コミットの前・add のあと）
    for (const moved of [{ branchMovedAfter: 3 }, { headMovedAfter: 3 }]) {
        const t = world({ plan: CHANGES, diff: true, head: "feature/x", ...moved });
        assert.equal(await runMetasync([], t.box, deps()), 1);
        assert.equal(gitCalls(t, "add").length, 1);
        assert.equal(gitCalls(t, "commit").length, 0);
        assert.equal(gitCalls(t, "clean").length, 0);
    }
});

test("add の失敗のあとに計画外のファイルがあれば、何も消さない", async () => {
    const statusSeq = [{}, {}, { stdout: "?? force-app/x\0" }];
    const t = world({ plan: CHANGES, diff: true, addFail: true, statusSeq });
    assert.equal(await runMetasync([], t.box, deps()), 1);
    assert.equal(gitCalls(t, "clean").length, 0);
});

test("コミットが失敗し、ステージが変わっていたら戻さない。変わっていなければ戻す", async () => {
    for (const [treeMovedAfter, cleaned] of [
        [1, 0],
        [9, 1],
    ] as const) {
        const t = world({ plan: CHANGES, diff: true, commitFail: true, treeMovedAfter });
        assert.equal(await runMetasync([], t.box, deps()), 1);
        assert.equal(gitCalls(t, "clean").length, cleaned);
    }
});

test("取得した中身が除外の設定にかかるとき: push のあとに知らせて終了コード 3（計画になくても）。ファイルは消さない", async () => {
    for (const plan of [CHANGES, ""]) {
        const t = world(
            { plan, diff: plan !== "", ignored: "a\0b\0" },
            { SLACK_BOT_TOKEN: "x", SLACK_CHANNEL_ID: "C1" },
        );
        t.files.set("a", "x");
        t.files.set("W/a", "x"); // 取得結果にあるもの。b は手元だけ
        assert.equal(await runMetasync([], t.box, deps()), 3);
        assert.match(logs(t), /コミットに入らないファイルが 1 件/);
        assert.match(logs(t), /main に入れ.*残ったファイルは消してから/);
        assert.equal(t.files.has("a"), true);
        const curl = t.calls.find((c) => c.command === "curl");
        assert.match(JSON.stringify([curl?.args, curl?.options]), /main に入れ/); // Slack の本文にも回復手順
        const git = t.calls.filter((c) => c.command === "git").map((c) => c.args.join(" "));
        if (plan !== "")
            assert.ok(git.findIndex((a) => a.startsWith("push")) < git.findIndex((a) => a.includes("--ignored")));
    }
});

test("除外の設定を調べられないときも、終了コード 3", async () => {
    const t = world({ plan: CHANGES, diff: true, ignoredFail: true });
    assert.equal(await runMetasync([], t.box, deps()), 3);
    assert.match(logs(t), /確かめられませんでした/);
});

test("状態ファイルを add のあとに編集したら戻さない。コミットのあとのステージ済みの編集は、元のブランチへ運ばない", async () => {
    let t = world({ plan: CHANGES, diff: true, commitFail: true, unstaged: true });
    assert.equal(await runMetasync([], t.box, deps()), 1);
    assert.equal(gitCalls(t, "clean").length, 0);
    t = world({ plan: CHANGES, diff: true, head: "feature/x", statusSeq: [{}, {}, {}, { stdout: "M  a\0" }] });
    assert.equal(await runMetasync([], t.box, deps()), 0);
    assert.equal(gitCalls(t, "checkout", "feature/x").length, 0);
});

test("コミットのあとの確認は、状態ファイルも調べる。状態ファイルを戻せなくても、後始末を続ける", async () => {
    let t = world({ plan: CHANGES, diff: true });
    assert.equal(await runMetasync([], t.box, deps()), 0);
    const last = gitCalls(t, "status").at(-1)?.args ?? [];
    assert.ok(last.includes(STATE) && last.includes(FP_STATE));
    t = world(
        { plan: CHANGES, diff: true, commitFail: true, restoreFail: true, node: { detect: { code: 10 } } },
        { SF_METASYNC_DETECT: "on" },
    );
    t.files.set(CFG.detect, "x");
    t.files.set("W/state.new.json", "{}");
    t.box.files.removeFile = () => {
        throw new Error("busy");
    };
    assert.equal(await runMetasync([], t.box, deps()), 1);
    assert.match(logs(t), /戻せませんでした/);
});

test("コミット前の確認は、状態ファイルも調べる。未追跡で止めるときは、残ったファイルの回復手順も出す", async () => {
    let t = world({ plan: CHANGES, diff: true, commitFail: true });
    assert.equal(await runMetasync([], t.box, deps()), 1);
    const diff = gitCalls(t, "diff", "--quiet").at(-1)?.args ?? [];
    assert.ok(diff.includes(STATE) && diff.includes(FP_STATE));
    t = world({ untracked: "force-app/x\n" });
    assert.equal(await runMetasync([], t.box, deps()), 1);
    assert.match(logs(t), /前の同期で残ったファイルです。消してから/);
});
