// tests/e2e/doctor.ts のテスト（外のコマンド・ファイルは偽物。環境の確認の結果と、値を表示しないこと）
import assert from "node:assert/strict";
import { test } from "node:test";
import { type DoctorCtx, runDoctor } from "../e2e/doctor.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

const URL_OK = "force://PlatformCLI::5AepABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@example.my.salesforce.com";
const FIXTURE = [
    "E2E_OWNER=my-org",
    "E2E_GH_USER=my-admin",
    "E2E_HOME_ROOT=/c/home",
    "E2E_PAT_TOKEN=ghp_secretvalue",
    "E2E_SLACK_BOT_TOKEN=xoxb-slacksecret",
    "E2E_SLACK_CHANNEL_ID=C123",
    `E2E_SFDX_AUTH_URL=${URL_OK}`,
].join("\n");

type Opts = {
    fixture?: string | null;
    mode?: string | null;
    ghLogin?: string;
    missing?: string[];
    sfCode?: number;
    cred?: string;
    authorOk?: boolean;
    authStatus?: string;
    writable?: boolean;
    keyText?: string;
    branch?: string;
    head?: string;
    origin?: string;
};

function world(o: Opts = {}) {
    const logs: string[] = [];
    const handler = (c: Call) => {
        const a = c.args.join(" ");
        if ((o.missing ?? []).includes(c.command)) throw new Error("ENOENT");
        if (c.command === "sf") return result({ code: o.sfCode ?? 0, stdout: "@salesforce/cli/2.1.0" });
        if (c.command === "gh" && a.startsWith("api user"))
            return (o.ghLogin ?? "my-admin") === ""
                ? result({ code: 1 })
                : result({ stdout: `${o.ghLogin ?? "my-admin"}\n` });
        if (c.command === "gh" && a.startsWith("auth status"))
            return result({ stderr: o.authStatus ?? "Token scopes: 'delete_repo', 'repo'" });
        if (c.command === "git" && a.startsWith("config --get-regexp"))
            return o.cred === "" ? result({ code: 1 }) : result({ stdout: o.cred ?? "credential.helper manager\n" });
        if (c.command === "git" && a.startsWith("var "))
            return o.authorOk === false ? result({ code: 128 }) : result({ stdout: "x <x@y>" });
        if (c.command === "git" && a.includes("--abbrev-ref"))
            return result({ stdout: `${o.branch ?? "development"}\n` });
        if (c.command === "git" && a.includes("origin/development"))
            return result({ stdout: `${o.origin ?? "aaa"}\n` });
        if (c.command === "git" && a.includes("HEAD")) return result({ stdout: `${o.head ?? "aaa"}\n` });
        return result({ stdout: `${c.command} version 1.0\n` });
    };
    const t = fakeToolbox(handler);
    if (o.fixture !== null) t.files.set("FX/fixture.env", o.fixture ?? FIXTURE);
    const removed: string[] = [];
    const ctx: DoctorCtx = {
        box: t.box,
        fixturePath: "FX/fixture.env",
        os: { platform: "win32", arch: "x64" },
        nodeVersion: "24.14.0",
        sfToolsRoot: "ROOT",
        fileMode: () => (o.mode === undefined ? "600" : o.mode),
        isWritableDir: () => o.writable ?? true,
        makeTempDir: () => "TMP/e2e-doctor.abc123",
        removeDir: (p) => void removed.push(p),
        restrict: () => {},
        log: (l, text) => void logs.push(`${l}:${text}`),
    };
    // JWT の確認: openssl の genrsa / rsa / req / x509 を、鍵と証明書のファイルを作る偽物にする
    const base = t.box.run;
    t.box.run = async (command, args, options) => {
        if (command === "openssl") {
            if (args[0] === "genrsa") t.files.set(String(args[2]), "tmpkey");
            if (args[0] === "rsa")
                t.files.set(
                    String(args[args.indexOf("-out") + 1]),
                    o.keyText ?? "-----BEGIN RSA PRIVATE KEY-----\nxxx",
                );
            if (args[0] === "req") t.files.set(String(args[args.indexOf("-out") + 1]), "crt");
            if (args[0] === "x509") return result({ stdout: "subject=CN=sf-jwt-force-doctor\n" });
            if (args[0] === "version") return result({ stdout: "OpenSSL 3.5.0 1 Jan 2026\n" });
            return result();
        }
        return base(command, args, options);
    };
    return { ctx, logs, removed, files: t.files };
}

test("環境が整っていれば、要対応 0 件。鍵一式の値は、画面に出さない。確認用の一時フォルダは消す", async () => {
    const w = world();
    const r = await runDoctor(w.ctx);
    assert.equal(r.ng, 0, w.logs.join("\n"));
    assert.ok(r.ok >= 12);
    const shown = w.logs.join("\n");
    for (const secret of ["ghp_secretvalue", "xoxb-slacksecret", "5AepABCDEFGHIJKLMNOPQRSTUVWXYZ"])
        assert.ok(!shown.includes(secret), secret);
    assert.deepEqual(w.removed, ["TMP/e2e-doctor.abc123"]);
    assert.ok(shown.includes("e2e を動かせる環境です"));
});

test("コマンドがない・sf の終了コードが 0 でない（インストーラー版）は、要対応", async () => {
    const noGh = await runDoctor(world({ missing: ["gh"] }).ctx);
    assert.ok(noGh.ng >= 1);
    const w = world({ sfCode: 1 });
    const r = await runDoctor(w.ctx);
    assert.equal(r.ng, 1);
    assert.ok(w.logs.some((l) => l.includes("インストーラー版の可能性")));
});

test("gh: 未ログインは要対応。delete_repo がなければ注意。ログインユーザーが E2E_GH_USER と違えば要対応", async () => {
    const out = world({ ghLogin: "" });
    assert.ok((await runDoctor(out.ctx)).ng >= 1);
    const noDel = world({ authStatus: "Token scopes: 'repo'" });
    const r = await runDoctor(noDel.ctx);
    assert.equal(r.ng, 0);
    assert.equal(r.warn, 3, "staging・develop の組織がない注意 2 件と、delete_repo の注意 1 件");
    const other = world({ ghLogin: "someone-else" });
    const o = await runDoctor(other.ctx);
    assert.equal(o.ng, 1);
    assert.ok(other.logs.some((l) => l.includes("一致しません")));
});

test("git: credential helper がない・作者が決まらないは要対応", async () => {
    assert.equal((await runDoctor(world({ cred: "" }).ctx)).ng, 1);
    assert.equal((await runDoctor(world({ authorOk: false }).ctx)).ng, 1);
});

test("鍵一式: ファイルなし・権限が 600 でない・必須の項目なし・認証 URL の形式の誤り・作業フォルダなし", async () => {
    assert.equal((await runDoctor(world({ fixture: null }).ctx)).ng, 1);
    assert.equal((await runDoctor(world({ mode: "644" }).ctx)).ng, 1);
    const nomode = await runDoctor(world({ mode: null }).ctx);
    assert.equal(nomode.ng, 0, "権限を調べられない OS（Windows）では、確認しない");
    const missing = world({ fixture: FIXTURE.replace("E2E_SLACK_CHANNEL_ID=C123\n", "") });
    assert.equal((await runDoctor(missing.ctx)).ng, 1);
    assert.ok(missing.logs.some((l) => l.includes("E2E_SLACK_CHANNEL_ID")));
    const badUrl = world({ fixture: `${FIXTURE}\nE2E_SFDX_AUTH_URL_STG=[REDACTED] Use sf` });
    assert.equal((await runDoctor(badUrl.ctx)).ng, 1);
    assert.equal((await runDoctor(world({ writable: false }).ctx)).ng, 1);
    // staging・develop の組織がないのは、注意（要対応ではない）
    const none = await runDoctor(world().ctx);
    assert.equal(none.warn, 2);
});

test("JWT の鍵: PKCS#1 でなければ要対応", async () => {
    const w = world({ keyText: "-----BEGIN PRIVATE KEY-----\nxxx" });
    const r = await runDoctor(w.ctx);
    assert.equal(r.ng, 1);
    assert.ok(w.logs.some((l) => l.includes("PKCS#1 形式")));
});

test("sf-tools が development / origin/development と一致していなければ、注意（要対応ではない）", async () => {
    const w = world({ branch: "feature/x" });
    const r = await runDoctor(w.ctx);
    assert.equal(r.ng, 0);
    assert.equal(r.warn, 3);
    assert.equal((await runDoctor(world({ head: "aaa", origin: "bbb" }).ctx)).warn, 3);
});
