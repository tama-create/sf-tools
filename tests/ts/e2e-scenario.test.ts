// tests/e2e/scenario.ts・scenario-core.ts・scn-github.ts のテスト（オプションの解釈・元に戻す仕組み・状態の比較・シナリオの判定。GitHub は偽物で受ける）
import assert from "node:assert/strict";
import { test } from "node:test";
import { VerifyGh } from "../../src/core/project/verify-gh.ts";
import { RepoState } from "../e2e/repo-state.ts";
import { Checker } from "../e2e/run-core.ts";
import { parseScenarioArgs, SCENARIOS } from "../e2e/scenario.ts";
import { Restorer, repoSnapshot, snapshotDiff } from "../e2e/scenario-core.ts";
import { logSecrets, putHello } from "../e2e/scn-github.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

test("オプション: 一覧・名前・-y・--repo。不明なシナリオ・オプション・--repo の値なしは誤り", () => {
    const known = ["a", "b"];
    assert.deepEqual(parseScenarioArgs(["--list"], known), { kind: "list" });
    assert.deepEqual(parseScenarioArgs(["a", "-y", "--repo", "force-e2e-20261207-101500", "b"], known), {
        kind: "run",
        names: ["a", "b"],
        yes: true,
        repo: "force-e2e-20261207-101500",
    });
    assert.deepEqual(parseScenarioArgs([], known), { kind: "run", names: [], yes: false, repo: "" });
    const msg = (a: string[]): string => {
        const r = parseScenarioArgs(a, known);
        return r.kind === "error" ? r.message : "";
    };
    assert.match(msg(["zzz"]), /不明なシナリオ/);
    assert.match(msg(["--bad"]), /不明なオプション/);
    assert.match(msg(["--repo"]), /リポジトリ名/);
    assert.match(msg(["--repo", "-y"]), /リポジトリ名/);
    assert.equal(parseScenarioArgs(["-h"], known).kind, "help");
});

test("シナリオの一覧: 名前が重ならず、書き込みのあるものは、内容を書いている", () => {
    const names = SCENARIOS.map((s) => s.name);
    assert.equal(new Set(names).size, names.length);
    for (const s of SCENARIOS) assert.ok(s.desc.length > 0, s.name);
    assert.ok(SCENARIOS.find((s) => s.name === "log-secrets")?.writes === "");
    assert.ok((SCENARIOS.find((s) => s.name === "validate-fail")?.writes ?? "").includes("e2e-vf-"));
});

test("元に戻す: 後に登録したものから先に戻す。1 つが失敗しても残りは戻す。その場で戻したものは、二重に戻さない", async () => {
    const logs: string[] = [];
    const order: string[] = [];
    const r = new Restorer((l, t) => logs.push(`${l} ${t}`));
    const a = r.add("A", async () => {
        order.push("A");
        return true;
    });
    r.add("B", async () => {
        order.push("B");
        return false;
    });
    r.add("C", async () => {
        order.push("C");
        throw new Error("boom");
    });
    assert.equal(await a.now(), true);
    assert.equal(await a.now(), true, "二重に戻さない");
    assert.deepEqual(order, ["A"]);
    assert.equal(await r.runAll(), false);
    assert.deepEqual(order, ["A", "C", "B"], "後に登録した C → B の順。A は戻し済み");
    assert.equal(r.pending, 2);
    assert.ok(logs.some((l) => l.includes("元に戻しました: A")));
    assert.ok(logs.some((l) => l.includes("元に戻せませんでした（C）: boom")));
});

test("状態の比較: main の SHA・ブランチ・開いている PR の数。allowMainCommits のときは、main を比べない", () => {
    const before = "main=aaa\nbranches=admin,main,\nopen_prs=0";
    assert.deepEqual(snapshotDiff(before, before, false), []);
    assert.deepEqual(snapshotDiff(before, "main=bbb\nbranches=admin,main,\nopen_prs=0", false), ["main: aaa → bbb"]);
    assert.deepEqual(snapshotDiff(before, "main=bbb\nbranches=admin,main,\nopen_prs=0", true), []);
    assert.deepEqual(snapshotDiff(before, "main=aaa\nbranches=admin,e2e-x,main,\nopen_prs=1", false), [
        "branches: admin,main, → admin,e2e-x,main,",
        "open_prs: 0 → 1",
    ]);
});

function fakeEnv(respond: (a: string) => { code?: number; stdout?: string }, extra: Record<string, string> = {}) {
    const logs: string[] = [];
    const t = fakeToolbox((call) => {
        const r = respond(call.args.join(" "));
        return result({ code: r.code ?? 0, stdout: r.stdout ?? "" });
    });
    const timing = {
        pollMs: 1,
        ghTimeoutMs: 1000,
        waitTimeoutMs: 1,
        findTries: 1,
        conclusionTries: 1,
        logTries: 1,
        dispatchTries: 1,
    };
    const gh = new VerifyGh(t.box, "o/force-e2e-1", timing as never);
    const repo = { repo: "o/force-e2e-1", gh } as never;
    const state = new RepoState(gh);
    const chk = new Checker((l, s) => logs.push(`${l} ${s}`));
    const rc = {
        env: { E2E_PAT_TOKEN: "ghp_secretvalue", ...extra },
        log: (l: string, s: string) => logs.push(`${l} ${s}`),
    } as never;
    return { s: { rc, repo, state, chk } as never, chk, logs, state, repo: repo as never };
}

test("状態の記録: main の SHA・ブランチ（並べ替え）・開いている PR の数。取れなければ null", async () => {
    const ok = fakeEnv((a) => {
        if (a.includes("git/ref/heads/main")) return { stdout: "abc123\n" };
        if (a.includes("/branches")) return { stdout: "staging\nmain\nadmin\n" };
        if (a.startsWith("pr list")) return { stdout: "2\n" };
        return { code: 1 };
    });
    assert.equal(await repoSnapshot(ok.repo, ok.state), "main=abc123\nbranches=admin,main,staging,\nopen_prs=2");
    const ng = fakeEnv(() => ({ code: 1 }));
    assert.equal(await repoSnapshot(ng.repo, ng.state), null);
});

test("log-secrets: ログと PR に秘密がなければ成功。見つかれば失敗（種類だけ）。検査できるログがなければ、実行できない", async () => {
    const mk = (runLog: string) =>
        fakeEnv((a) => {
            if (a.startsWith("run list")) return { stdout: "11\n12\n" };
            if (a.startsWith("pr list")) return { stdout: "1\n" };
            if (a.startsWith("run view")) return { stdout: runLog };
            if (a.startsWith("pr view")) return { stdout: "コメントです" };
            return { code: 1 };
        });
    const clean = mk("ふつうのログ");
    assert.equal(await logSecrets(clean.s), null);
    assert.equal(clean.chk.fail, 0);
    assert.equal(clean.chk.pass, 3);
    const dirty = mk("token ghp_secretvalue");
    assert.equal(await logSecrets(dirty.s), null);
    assert.equal(dirty.chk.fail, 2);
    assert.ok(dirty.logs.some((l) => l.includes("E2E_PAT_TOKEN の値")));
    assert.ok(!dirty.logs.join("\n").includes("ghp_secretvalue"));
    const empty = mk("");
    assert.match((await logSecrets(empty.s)) ?? "", /検査できる Actions のログがありません/);
    const noList = fakeEnv(() => ({ code: 1 }));
    assert.match((await logSecrets(noList.s)) ?? "", /取得できません/);
});

test("Hello World の追加: リリース対象・空の remove-target・4 ファイルを、ブランチに入れる。broken なら、クラスに文法の誤りを入れる", async () => {
    const puts: { path: string; body: string }[] = [];
    const t = fakeToolbox((call) => {
        const a = call.args.join(" ");
        if (a.includes("-X PUT") || a.includes("--method PUT")) puts.push({ path: a, body: call.args.join(" ") });
        return result({ stdout: "{}" });
    });
    const timing = {
        pollMs: 1,
        ghTimeoutMs: 1000,
        waitTimeoutMs: 1,
        findTries: 1,
        conclusionTries: 1,
        logTries: 1,
        dispatchTries: 1,
    };
    const gh = new VerifyGh(t.box, "o/force-e2e-1", timing as never);
    const s = { repo: { repo: "o/force-e2e-1", gh } } as never;
    const calls: string[] = [];
    const orig = gh.filePut.bind(gh);
    gh.filePut = async (branch: string, path: string, text: string, message: string) => {
        calls.push(`${branch}|${path}|${text.includes("Integer broken = ;")}`);
        return orig(branch, path, text, message);
    };
    assert.equal(await putHello(s, "e2e-vf-101500", true), true);
    assert.equal(calls.length, 6);
    assert.ok(calls.some((c) => c.includes("sf-tools/release/e2e-vf-101500/deploy-target.txt")));
    assert.ok(
        calls.some((c) => c.endsWith("SfToolsE2eHello.cls|true")),
        "壊れたクラス",
    );
    assert.equal(calls.filter((c) => c.endsWith("|true")).length, 1);
});

test("管理者用のクローンがなければ、update-secret・sync-wf・manual-delete は、実行できないと返す（書き込まない）", async () => {
    const { updateSecret, syncWf } = await import("../e2e/scn-admin.ts");
    const { manualDelete } = await import("../e2e/scn-github.ts");
    const e = fakeEnv(() => ({ code: 1 }));
    const s = {
        ...(e.s as object),
        info: { work: "/c/home/o/e2e-1", repoName: "force-e2e-1", project: "e2e-1" },
        rc: { fs: { kind: () => "missing" }, exists: () => false, homeDir: "/h", env: {} },
        restore: new Restorer(() => {}),
    } as never;
    assert.match((await updateSecret(s)) ?? "", /管理者用のクローン/);
    assert.match((await syncWf(s)) ?? "", /管理者用のクローン/);
    assert.match((await manualDelete(s)) ?? "", /管理者用のクローン/);
});

test("シナリオの順番: 読み取り → 管理 → 書き込みの大きいもの（実行の順番どおり）", () => {
    assert.deepEqual(
        SCENARIOS.map((x) => x.name),
        [
            "log-secrets",
            "manual-delete",
            "cross-os",
            "update-secret",
            "sync-wf",
            "restart-org",
            "shared-org",
            "metasync-diff",
            "one-way",
            "validate-fail",
            "pull",
            "upgrade",
            "tier-switch",
        ],
    );
});

test("restart-org: staging の組織がない・接続済みのジョブのクローンがなければ、実行できないと返す（書き込まない）", async () => {
    const { restartOrg } = await import("../e2e/scn-org.ts");
    const info = { work: "/c/home/o/e2e-1", repoName: "force-e2e-1", project: "e2e-1" };
    const base = { info, restore: new Restorer(() => {}) };
    const noStg = { ...base, rc: { env: {}, fs: { listDir: () => [], kind: () => "missing" } } } as never;
    assert.match((await restartOrg(noStg)) ?? "", /staging の組織がありません/);
    const noClone = {
        ...base,
        rc: {
            env: { E2E_SFDX_AUTH_URL_STG: "force://x" },
            fs: { listDir: () => ["e2e-hello-delete-151424", "admin"], kind: () => "missing" },
        },
    } as never;
    assert.match((await restartOrg(noClone)) ?? "", /接続済みのジョブのクローン/);
});

test("cross-os: 作業フォルダの外なら、何も作らず、実行できないと返す", async () => {
    const { crossOs } = await import("../e2e/scn-org.ts");
    const restore = new Restorer(() => {});
    const s = {
        rc: { env: {}, log: () => {} },
        info: { work: "/elsewhere/e2e-1", repoName: "force-e2e-1", project: "e2e-1" },
        restore,
    } as never;
    assert.match((await crossOs(s)) ?? "", /作業フォルダの外/);
    assert.equal(restore.pending, 0, "何も登録しない");
});

test("元に戻す: 同じものを、同時に 2 回頼まれても、1 回だけ動かす（終了シグナルの後始末と、通常の後始末が重なるとき）", async () => {
    const r = new Restorer(() => {});
    let n = 0;
    r.add("A", async () => {
        n++;
        await new Promise((x) => setTimeout(x, 20));
        return true;
    });
    const [a, b] = await Promise.all([r.runAll(), r.runAll()]);
    assert.equal(a, true);
    assert.equal(b, true);
    assert.equal(n, 1);
});

test("pull・upgrade: 前提がそろわなければ、何も書き込まず、実行できないと返す", async () => {
    const { pullFromOrg, upgradeProject } = await import("../e2e/scn-update.ts");
    const info = { work: "/c/home/o/e2e-1", repoName: "force-e2e-1", project: "e2e-1" };
    const e = fakeEnv(() => ({ code: 1 }));
    const outside = { ...(e.s as object), info, rc: { env: {} }, restore: new Restorer(() => {}) } as never;
    assert.match((await pullFromOrg(outside)) ?? "", /作業フォルダの外です/);
    const noClone = { ...(e.s as object), info, rc: { fs: { kind: () => "missing" } } } as never;
    assert.match((await upgradeProject(noClone)) ?? "", /管理者用のクローン/);
});

test("upgrade: 1 つ前の版は、公開した版のうち、試す版より前で最も新しいもの", async () => {
    const { previousPublished } = await import("../e2e/scn-update.ts");
    const versions = ["1.4.2", "1.4.3-dev.9", "1.4.3-dev.14", "1.4.3-dev.15", "1.4.3"];
    const s = { rc: { run: async () => result({ stdout: JSON.stringify(versions) }) } } as never;
    assert.equal(await previousPublished(s, "1.4.3-dev.15"), "1.4.3-dev.14");
    assert.equal(await previousPublished(s, "1.4.3"), "1.4.3-dev.15");
    assert.equal(await previousPublished(s, "1.4.2"), null);
});

test("pull の確認用のページは、決まった形の名前だけを作る・消す", async () => {
    const { isTargetPage } = await import("../e2e/guards.ts");
    const { deletePage, deployPage } = await import("../e2e/remote.ts");
    assert.ok(isTargetPage("SftE2ePull101500"));
    for (const bad of ["SftE2ePull", "SftE2ePull101500x", "Home"]) assert.ok(!isTargetPage(bad), bad);
    const ctx = { guardOk: true } as never;
    await assert.rejects(deletePage(ctx, "Home"), /対象外/);
    await assert.rejects(deployPage(ctx, "Home"), /対象外/);
});
