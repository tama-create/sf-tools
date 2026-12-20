// tests/e2e/cleanup.ts のテスト（外のコマンド・ファイルは偽物。ローカルの一覧と削除の安全ガード・Salesforce の掃除・一括の掃除）
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunResult } from "../../src/core/shared/toolbox.ts";
import {
    type CleanupCtx,
    cleanupAll,
    cleanupSalesforce,
    deleteLocal,
    type LocalFs,
    listTargetLocal,
} from "../e2e/cleanup.ts";

const URL_OK = "force://PlatformCLI::5Aep861abcdef@example.my.salesforce.com";
const res = (code: number, stdout = ""): RunResult => ({
    code,
    stdout,
    stderr: "",
    output: stdout,
    timedOut: false,
    aborted: false,
});

type Node = { kind: "dir" | "symlink" | "file"; owned?: boolean; age?: number; children?: string[] };

function fakeFs(nodes: Record<string, Node>) {
    const removed: string[] = [];
    const fs: LocalFs = {
        listDir: (p) => nodes[p]?.children ?? [],
        kind: (p) => nodes[p]?.kind ?? "missing",
        ownedByMe: (p) => nodes[p]?.owned ?? true,
        ageMinutes: (p) => nodes[p]?.age ?? 0,
        removeRecursive: (p) => void removed.push(p),
    };
    return { fs, removed };
}

const ECA = "SF_TOOLS_force_e2e_20261206_123456";
const REPO = "force-e2e-20261206-123456";
const WORK = "e2e-20261206-123456";

type Opts = {
    nodes?: Record<string, Node>;
    env?: Record<string, string>;
    handler?: (cmd: string, args: readonly string[], n: number) => RunResult;
    guardOk?: boolean;
    activeTmp?: string;
};

function world(o: Opts = {}) {
    const { fs, removed } = fakeFs(o.nodes ?? {});
    const calls: { cmd: string; args: readonly string[] }[] = [];
    const logs: string[] = [];
    const files = new Map<string, string>();
    const ctx: CleanupCtx = {
        run: async (cmd, args) => {
            calls.push({ cmd, args });
            return (o.handler ?? (() => res(0)))(cmd, args, calls.length - 1);
        },
        env: {
            E2E_OWNER: "my-org",
            E2E_HOME_ROOT: "H",
            E2E_SFDX_AUTH_URL: URL_OK,
            E2E_ADMIN_RETRY_WAIT: "0",
            ...o.env,
        },
        guardOk: o.guardOk ?? true,
        sleep: async () => {},
        log: (l, t) => void logs.push(`${l}: ${t}`),
        makeTempDir: () => "T/e2e-eca-del.abC123",
        writeFile: (p, t) => void files.set(p, t),
        removeDir: () => {},
        readFile: (p) => files.get(p) ?? null,
        removeFile: (p) => void files.delete(p),
        exists: (p) => files.has(p),
        makeTempFile: () => "T/e2e-sfdx-url.aB3dE9",
        fs,
        homeDir: "HOME",
        tmpDir: "T",
        ...(o.activeTmp === undefined ? {} : { activeTmp: o.activeTmp }),
    };
    return { ctx, calls, logs, removed, files };
}

const LOCAL: Record<string, Node> = {
    H: { kind: "dir" },
    "H/my-org": { kind: "dir", children: [WORK, "e2e-bad", "e2e-20261206-123457", "other"] },
    [`H/my-org/${WORK}`]: { kind: "dir" },
    "H/my-org/e2e-20261206-123457": { kind: "symlink" },
    "HOME/.sf-jwt": { kind: "dir", children: [REPO, "force-e2e-20261207-000001", "force-other"] },
    [`HOME/.sf-jwt/${REPO}`]: { kind: "dir", children: ["server.key", "server.crt"] },
    "HOME/.sf-jwt/force-e2e-20261207-000001": { kind: "symlink" },
    T: {
        kind: "dir",
        children: [
            "e2e-run.abC123",
            "e2e-eca-del.zzZ999",
            "e2e-sfdx-url.new111",
            "e2e-run.other1",
            "e2e-run.link01",
            "e2e-run.xx",
            "unrelated",
        ],
    },
    "T/e2e-run.abC123": { kind: "dir", age: 90 },
    "T/e2e-eca-del.zzZ999": { kind: "dir", age: 31 },
    "T/e2e-sfdx-url.new111": { kind: "file", age: 5 },
    "T/e2e-run.other1": { kind: "dir", age: 500, owned: false },
    "T/e2e-run.link01": { kind: "symlink", age: 500 },
};

test("ローカルの一覧: 作業フォルダ・JWT のフォルダ（リンクを除く）・古くて自分のものの一時フォルダだけ。実行中のもの・新しいもの・リンクは対象外", () => {
    const w = world({ nodes: LOCAL, activeTmp: "T/e2e-run.abC123" });
    assert.deepEqual(listTargetLocal(w.ctx), [`H/my-org/${WORK}`, `HOME/.sf-jwt/${REPO}`, "T/e2e-eca-del.zzZ999"]);
    const noActive = world({ nodes: LOCAL });
    assert.ok(listTargetLocal(noActive.ctx).includes("T/e2e-run.abC123"));
    assert.ok(!listTargetLocal(noActive.ctx).includes("T/e2e-run.other1"), "自分のものでないものは、対象外");
    // 新しいものとみなす分数は、E2E_TMP_MIN_AGE で変えられる
    const strict = world({ nodes: LOCAL, env: { E2E_TMP_MIN_AGE: "1000" } });
    assert.ok(!listTargetLocal(strict.ctx).some((p) => p.startsWith("T/")));
    // 空・数字でない値は、既定の 30 分（空を 0 と読むと、新しいものまで対象になってしまう）
    for (const bad of ["", "abc", "-5"]) {
        const w2 = world({ nodes: LOCAL, env: { E2E_TMP_MIN_AGE: bad } });
        assert.deepEqual(listTargetLocal(w2.ctx), listTargetLocal(noActive.ctx), `「${bad}」は既定と同じ`);
    }
    // 置き場の設定がなければ、作業フォルダは見ない
    assert.ok(
        !listTargetLocal(world({ nodes: LOCAL, env: { E2E_HOME_ROOT: "" } }).ctx).some((p) => p.startsWith("H/")),
    );
});

test("ローカルの削除: 名前と置き場所が合うものだけ。合わなければ、消さずに例外。ガードを通っていなければ動かない", async () => {
    const w = world({ nodes: LOCAL });
    assert.equal(await deleteLocal(w.ctx, `H/my-org/${WORK}`), true);
    assert.equal(await deleteLocal(w.ctx, "T/e2e-run.abC123"), true);
    assert.deepEqual(w.removed, [`H/my-org/${WORK}`, "T/e2e-run.abC123"]);
    for (const bad of [
        "H/my-org/e2e-bad", // 名前が違う
        `H/other-org/${WORK}`, // 置き場所が違う
        `/${WORK}`, // 親がない
        `H/my-org/sub/${WORK}`, // 一段深い
        "HOME/e2e-20261206-123456", // JWT の置き場ではない
        "T/e2e-run.abC123/../x", // 名前が違う
        "H/my-org", // 置き場そのもの
    ]) {
        await assert.rejects(deleteLocal(w.ctx, bad), /削除対象外/, bad);
    }
    assert.equal(w.removed.length, 2);
    await assert.rejects(
        deleteLocal(world({ nodes: LOCAL, guardOk: false }).ctx, `H/my-org/${WORK}`),
        /ガードを通っていない/,
    );
});

test("ローカルの削除: JWT のフォルダは、server.key・server.crt だけのときに限る。想定外のファイルがあれば、消さずに false", async () => {
    const w = world({ nodes: LOCAL });
    assert.equal(await deleteLocal(w.ctx, `HOME/.sf-jwt/${REPO}`), true);
    const odd = world({
        nodes: {
            ...LOCAL,
            [`HOME/.sf-jwt/${REPO}`]: { kind: "dir", children: ["server.key", ".hidden", "notes.txt"] },
        },
    });
    assert.equal(await deleteLocal(odd.ctx, `HOME/.sf-jwt/${REPO}`), false);
    assert.equal(odd.removed.length, 0);
    assert.ok(odd.logs.some((l) => l.startsWith("ERROR") && l.includes(".hidden")));
});

test("ローカルの削除: 削除に失敗したら例外", async () => {
    const w = world({ nodes: LOCAL });
    w.ctx.fs.removeRecursive = () => {
        throw new Error("EBUSY");
    };
    await assert.rejects(deleteLocal(w.ctx, `H/my-org/${WORK}`), /削除に失敗/);
});

/** 一覧・削除のコマンドの応答（remote.ts の呼び方に合わせる） */
function sfHandler(state: { ecas: string[]; apex: string[]; deployOk?: boolean; stuck?: boolean; listFail?: boolean }) {
    return (cmd: string, args: readonly string[]): RunResult => {
        const a = args.join(" ");
        if (cmd === "gh" && a.startsWith("repo list")) return res(0, `${REPO}\nforce-test-ts\n`);
        if (cmd === "gh" && a.startsWith("repo delete")) return res(0);
        if (cmd === "sf" && a.startsWith("org login")) return res(0);
        if (cmd === "sf" && a.startsWith("org list metadata")) {
            return state.listFail ? res(1) : res(0, state.ecas.map((n) => `{"fullName": "${n}"}`).join("\n"));
        }
        if (cmd === "sf" && a.startsWith("data query"))
            return res(0, state.apex.map((n) => `{"Name": "${n}"}`).join("\n"));
        if (cmd === "sf" && a.startsWith("project deploy")) {
            if (state.deployOk === false) return res(1);
            if (!state.stuck) {
                // 1 回目の削除はアプリ、2 回目は Apex クラス（掃除の順序）
                if (state.ecas.length > 0) state.ecas = [];
                else state.apex = [];
            }
            return res(0);
        }
        return res(0);
    };
}

test("Salesforce の掃除: list は何も消さない。delete は消して、一覧の再取得で消えたことを確かめる", async () => {
    const st = { ecas: [ECA], apex: ["SfToolsE2eHello", "SfToolsE2eHelloTest"] };
    const list = world({ handler: sfHandler(st) });
    assert.equal(await cleanupSalesforce(list.ctx, "list", "SfToolsE2eHello", "SfToolsE2eHelloTest"), true);
    assert.equal(
        list.calls.some((c) => c.args[0] === "project"),
        false,
    );

    const del = world({ handler: sfHandler(st) });
    assert.equal(await cleanupSalesforce(del.ctx, "delete", "SfToolsE2eHello", "SfToolsE2eHelloTest"), true);
    assert.equal(del.calls.filter((c) => c.args[0] === "project").length, 2, "アプリと Apex を、それぞれ 1 回");
});

test("Salesforce の掃除: 削除のコマンドが失敗・消えていない・一覧の取得に失敗は、すべて失敗として返す（成功と取り違えない）", async () => {
    const failDeploy = world({ handler: sfHandler({ ecas: [ECA], apex: [], deployOk: false }) });
    assert.equal(await cleanupSalesforce(failDeploy.ctx, "delete", "SfToolsE2eHello", "SfToolsE2eHelloTest"), false);
    const stuck = world({ handler: sfHandler({ ecas: [ECA], apex: ["SfToolsE2eHello"], stuck: true }) });
    assert.equal(await cleanupSalesforce(stuck.ctx, "delete", "SfToolsE2eHello", "SfToolsE2eHelloTest"), false);
    assert.ok(stuck.logs.some((l) => l.includes("を削除できませんでした")));
    const listFail = world({ handler: sfHandler({ ecas: [], apex: [], listFail: true }) });
    assert.equal(await cleanupSalesforce(listFail.ctx, "delete", "SfToolsE2eHello", "SfToolsE2eHelloTest"), false);
    assert.equal(
        listFail.calls.some((c) => c.args[0] === "project"),
        false,
        "一覧が取れなければ、消さない",
    );
});

test("一括の掃除: list は何も消さない。delete は、リポジトリ・Salesforce（main）・ローカルを消す。鍵一式にない段階は飛ばす", async () => {
    const st = { ecas: [ECA], apex: [] as string[] };
    const l = world({ nodes: LOCAL, handler: sfHandler(st) });
    assert.equal(await cleanupAll(l.ctx, "list"), true);
    assert.equal(
        l.calls.some((c) => c.args[0] === "repo" && c.args[1] === "delete"),
        false,
    );
    assert.equal(l.removed.length, 0);

    const d = world({ nodes: LOCAL, handler: sfHandler(st) });
    assert.equal(await cleanupAll(d.ctx, "delete"), true);
    assert.deepEqual(d.calls.find((c) => c.args[1] === "delete")?.args, ["repo", "delete", `my-org/${REPO}`, "--yes"]);
    assert.equal(
        d.calls.filter((c) => c.args[0] === "org" && c.args[1] === "login").length,
        1,
        "staging・develop は、鍵一式になければ飛ばす",
    );
    assert.ok(d.removed.includes(`H/my-org/${WORK}`) && d.removed.includes(`HOME/.sf-jwt/${REPO}`));
});

test("一括の掃除: staging・develop の組織が鍵一式にあれば、それぞれの別名でログインして掃除する", async () => {
    const st = { ecas: [] as string[], apex: [] as string[] };
    const w = world({
        nodes: LOCAL,
        handler: sfHandler(st),
        env: {
            E2E_SFDX_AUTH_URL_STG: URL_OK.replace("PlatformCLI", "Stg"),
            E2E_SFDX_AUTH_URL_DEV: URL_OK.replace("PlatformCLI", "Dev"),
        },
    });
    assert.equal(await cleanupAll(w.ctx, "list"), true);
    const aliases = w.calls.filter((c) => c.args[1] === "login").map((c) => c.args.at(-1));
    assert.deepEqual(aliases, ["sf-tools-e2e-admin", "sf-tools-e2e-admin-stg", "sf-tools-e2e-admin-dev"]);
    // 一覧の取得は、その段階の組織を向く
    const targets = w.calls
        .filter((c) => c.args[0] === "data" && c.args.join(" ").includes("FROM ApexClass"))
        .map((c) => c.args[c.args.indexOf("--target-org") + 1]);
    assert.deepEqual(targets, ["sf-tools-e2e-admin", "sf-tools-e2e-admin-stg", "sf-tools-e2e-admin-dev"]);
});

test("一括の掃除: 管理用ログインに失敗しても、ローカルの掃除は続け、全体は失敗で終わる。リポジトリの一覧の失敗も同じ", async () => {
    const base = sfHandler({ ecas: [], apex: [] });
    const w = world({
        nodes: LOCAL,
        handler: (c, a) => (c === "sf" && a[0] === "org" && a[1] === "login" ? res(1) : base(c, a)),
    });
    assert.equal(await cleanupAll(w.ctx, "delete"), false);
    assert.ok(w.removed.includes(`H/my-org/${WORK}`), "ローカルは、続けて消す");
    assert.ok(w.logs.some((l) => l.includes("管理用ログインに失敗したため")));

    const ghDown = world({ nodes: LOCAL, handler: (c, a) => (c === "gh" ? res(1) : base(c, a)) });
    assert.equal(await cleanupAll(ghDown.ctx, "delete"), false);
    assert.ok(ghDown.logs.some((l) => l.includes("リポジトリの一覧を取得できませんでした")));
    assert.ok(ghDown.removed.length > 0, "GitHub が失敗しても、ほかは続ける");
});

test("一括の掃除: ガードを通っていなければ、何も動かさずに例外", async () => {
    const w = world({ guardOk: false, nodes: LOCAL });
    await assert.rejects(cleanupAll(w.ctx, "delete"), /ガードを通っていない/);
    assert.equal(w.calls.length, 0);
});
