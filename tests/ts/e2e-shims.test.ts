// tests/e2e/shims.ts のテスト（sf・code・git の差し替えの動き・置き場の用意）。本物のコマンドは、偽物の Runner で受ける
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { RunOptions } from "../../src/core/shared/toolbox.ts";
import {
    codeShim,
    entryScript,
    ghShim,
    gitShim,
    installShims,
    isMainPush,
    isSharedIdsQuery,
    loginWebAlias,
    pathWithout,
    posixLauncher,
    type ShimDeps,
    sfShim,
    urlFileFor,
    windowsLauncher,
} from "../e2e/shims.ts";
import { result } from "./fake-toolbox.ts";

type Call = { command: string; args: readonly string[]; options: RunOptions | undefined };

function deps(respond: (c: Call) => number = () => 0, files: Map<string, string> = new Map()) {
    const calls: Call[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const sleeps: number[] = [];
    const d: ShimDeps = {
        run: async (command, args, options) => {
            calls.push({ command, args, options });
            const code = respond({ command, args, options });
            options?.onChunk?.(`ran ${command}\n`, "stdout");
            return result({ code });
        },
        sleep: async (ms) => {
            sleeps.push(ms);
        },
        out: (t) => out.push(t),
        err: (t) => err.push(t),
        exists: (p) => files.has(p),
        writeFile: (p, t) => {
            files.set(p, t);
        },
    };
    return { d, calls, out, err, sleeps, files };
}

const same = (a: string, b: string): boolean => a === b;

test("--alias の値と、組織の認証 URL のファイルの選び方（末尾が STG・DEV・それ以外）", () => {
    assert.equal(loginWebAlias(["org", "login", "web", "--alias", "sf-tools-STG", "--x"]), "sf-tools-STG");
    assert.equal(loginWebAlias(["org", "login", "web", "-a", "x"]), "x");
    assert.equal(loginWebAlias(["org", "login", "web"]), "");
    const env = { E2E_SFDX_URL_FILE: "m", E2E_SFDX_URL_FILE_STG: "s", E2E_SFDX_URL_FILE_DEV: "d" };
    assert.equal(urlFileFor("sf-tools-STG", env), "s");
    assert.equal(urlFileFor("sf-tools-DEV", env), "d");
    assert.equal(urlFileFor("sf-tools-PROD", env), "m");
    assert.equal(urlFileFor("", env), "m");
    assert.equal(urlFileFor("sf-tools-STG", {}), "");
});

test("PATH から差し替えのフォルダを除く（空の要素も除く）", () => {
    const p = ["/a", "/shim", "", "/b"].join(delimiter);
    assert.equal(pathWithout(p, "/shim", same), ["/a", "/b"].join(delimiter));
});

test("sf の差し替え: org login web は、認証 URL でのログインに置き換える（段階の組織・エイリアスつき）。差し替えのフォルダは PATH から除く", async () => {
    const files = new Map([["U-stg", "x"]]);
    const t = deps(() => 0, files);
    const env = { E2E_SHIM_DIR: "/shim", PATH: ["/shim", "/real"].join(delimiter), E2E_SFDX_URL_FILE_STG: "U-stg" };
    const code = await sfShim(
        ["org", "login", "web", "--instance-url", "u", "--alias", "sf-tools-STG"],
        env,
        t.d,
        same,
    );
    assert.equal(code, 0);
    assert.equal(t.calls.length, 1);
    assert.deepEqual(t.calls[0]?.args, [
        "org",
        "login",
        "sfdx-url",
        "--sfdx-url-file",
        "U-stg",
        "--alias",
        "sf-tools-STG",
    ]);
    assert.equal(t.calls[0]?.options?.env?.PATH, "/real");
    assert.deepEqual(t.out, ["ran sf\n"]);
});

test("sf の差し替え: それ以外のコマンドは、そのまま本物に渡す。認証 URL のファイルがなければ、1 で終わる", async () => {
    const t = deps(() => 3);
    assert.equal(await sfShim(["org", "display", "--json"], { PATH: "/real" }, t.d, same), 3);
    assert.deepEqual(t.calls[0]?.args, ["org", "display", "--json"]);
    const none = deps();
    assert.equal(await sfShim(["org", "login", "web", "--alias", "x-PROD"], { PATH: "/r" }, none.d, same), 1);
    assert.equal(none.calls.length, 0);
    assert.match(none.err.join(""), /認証 URL のファイルがありません/);
});

test("sf の差し替え: ログインに失敗したら、待って、やり直す（回数・待ちは環境変数）。最後まで失敗なら、そのコード", async () => {
    const files = new Map([["U", "x"]]);
    let n = 0;
    const t = deps(() => (++n < 3 ? 1 : 0), files);
    const env = { E2E_SFDX_URL_FILE: "U", E2E_SHIM_LOGIN_WAIT: "2", PATH: "/r" };
    assert.equal(await sfShim(["org", "login", "web"], env, t.d, same), 0);
    assert.equal(t.calls.length, 3);
    assert.deepEqual(t.sleeps, [2000, 2000]);
    const fail = deps(() => 7, files);
    assert.equal(await sfShim(["org", "login", "web"], { ...env, E2E_SHIM_LOGIN_TRIES: "2" }, fail.d, same), 7);
    assert.equal(fail.calls.length, 2);
    assert.equal(fail.sleeps.length, 1);
});

test("code の差し替え: 拡張の一覧には Salesforce 拡張を返す。--wait とファイルには、コミットメッセージを書く。それ以外は何もしない", () => {
    const files = new Map([["MSG", "old"]]);
    const t = deps(() => 0, files);
    assert.equal(codeShim(["--list-extensions"], {}, t.d), 0);
    assert.deepEqual(t.out, ["salesforce.salesforcedx-vscode\n"]);
    assert.equal(codeShim(["--new-window", "--wait", "MSG"], { E2E_COMMIT_MSG: "e2e: x" }, t.d), 0);
    assert.equal(files.get("MSG"), "e2e: x\n");
    assert.equal(codeShim(["--wait", "NONE"], {}, t.d), 0);
    assert.equal(files.has("NONE"), false, "ないファイルは作らない");
    files.set("MSG", "keep");
    assert.equal(codeShim(["."], {}, t.d), 0);
    assert.equal(files.get("MSG"), "keep");
    assert.equal(codeShim(["--wait", "MSG"], {}, t.d), 0);
    assert.equal(files.get("MSG"), "e2e\n", "既定のメッセージ");
});

test("git の差し替え: main への push を 1 回だけ失敗させる。印がなければ作る。それ以外は、本物の git に渡す", async () => {
    assert.equal(isMainPush(["push", "-u", "origin", "refs/heads/main:refs/heads/main"]), true);
    assert.equal(isMainPush(["push", "origin", "refs/heads/admin:refs/heads/admin"]), false);
    assert.equal(isMainPush(["commit", "-m", "main"]), false);
    assert.equal(isMainPush(["push", "origin", "main"]), true);
    const t = deps(() => 0);
    const env = { E2E_REAL_GIT: "/usr/bin/git", E2E_GIT_FAIL_MARK: "MARK" };
    assert.equal(await gitShim(["push", "-u", "origin", "refs/heads/main:refs/heads/main"], env, t.d), 128);
    assert.equal(t.files.has("MARK"), true);
    assert.equal(t.calls.length, 0);
    assert.equal(
        await gitShim(["push", "-u", "origin", "refs/heads/main:refs/heads/main"], env, t.d),
        0,
        "2 回目は、本物に渡す",
    );
    assert.equal(t.calls[0]?.command, "/usr/bin/git");
    const other = deps(() => 5);
    assert.equal(await gitShim(["clone", "x"], env, other.d), 5);
    const noReal = deps();
    assert.equal(await gitShim(["status"], {}, noReal.d), 1);
    // 印の設定がなければ、失敗させない
    const noMark = deps(() => 0);
    assert.equal(
        await gitShim(["push", "origin", "refs/heads/main:refs/heads/main"], { E2E_REAL_GIT: "g" }, noMark.d),
        0,
    );
});

test("入口と起動ファイル: 入口は shimMain を呼ぶ。Windows の .cmd は、npm の起動ファイルと同じ形（dp0 と node）", () => {
    const e = entryScript("sf", "file:///x/shims.ts");
    assert.match(e, /import\("file:\/\/\/x\/shims\.ts"\)/);
    assert.match(e, /shimMain\("sf"/);
    assert.equal(posixLauncher("/t", "sf"), '#!/bin/sh\nexec node "/t/sf.js" "$@"\n');
    assert.match(windowsLauncher("sf"), /SET "dp0=%~dp0"\r\nSET "_prog=node"\r\n"%_prog%" {2}"%dp0%\\sf\.js" %\*\r\n$/);
});

test("置き場の用意: 名前ごとに、入口と起動ファイルを置く。ブラウザは Windows 以外だけ", () => {
    const root = mkdtempSync(join(tmpdir(), "e2e-shims-test."));
    try {
        installShims(join(root, "posix"), "linux", ["sf", "code", "browser"]);
        for (const f of ["sf", "sf.js", "code", "code.js", "open", "open.js", "xdg-open", "wslview"])
            assert.ok(existsSync(join(root, "posix", f)), f);
        assert.match(readFileSync(join(root, "posix", "sf.js"), "utf8"), /shimMain\("sf"/);
        installShims(join(root, "win"), "win32", ["sf", "code", "browser"]);
        for (const f of ["sf.cmd", "sf.js", "code.cmd", "code.js"]) assert.ok(existsSync(join(root, "win", f)), f);
        assert.equal(existsSync(join(root, "win", "open.js")), false);
        installShims(join(root, "git"), "linux", ["git"]);
        assert.ok(existsSync(join(root, "git", "git")));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("gh の差し替え: 共有の組織の ID の問い合わせ（--json name,value）だけを、空の一覧で答える。ほかは、本物の gh へ渡す", async () => {
    const q = ["variable", "list", "-R", "o/r", "--json", "name,value"];
    assert.equal(isSharedIdsQuery(q), true);
    assert.equal(isSharedIdsQuery(["variable", "list", "-R", "o/r", "--json", "name", "--jq", ".[].name"]), false);
    assert.equal(isSharedIdsQuery(["secret", "list"]), false);
    // add-tier の、残っている接続情報の問い合わせ（--jq 付き）は、別の用途。差し替えない
    assert.equal(
        isSharedIdsQuery([
            "variable",
            "list",
            "-R",
            "o/r",
            "--json",
            "name,value",
            "--jq",
            '.[] | "\\(.name)=\\(.value)"',
        ]),
        false,
    );
    const passed: { args: readonly string[]; path: string }[] = [];
    const mk = () => {
        const out: string[] = [];
        return {
            out,
            d: {
                out: (t: string) => out.push(t),
                pass: async (args: readonly string[], path: string) => {
                    passed.push({ args, path });
                    return 7;
                },
            },
        };
    };
    const on = { E2E_GH_NO_SHARED_IDS: "1", E2E_SHIM_DIR: "/shim", PATH: `/shim${delimiter}/real` };
    const a = mk();
    assert.equal(await ghShim(q, on, a.d, same), 0);
    assert.deepEqual(a.out, ["[]\n"]);
    assert.equal(passed.length, 0, "本物の gh は動かさない");
    // 印が 1 でなければ（シナリオ shared-org）、問い合わせも、本物の gh へ渡す（差し替えの PATH を除いて）
    const b = mk();
    assert.equal(await ghShim(q, { ...on, E2E_GH_NO_SHARED_IDS: "" }, b.d, same), 7);
    assert.deepEqual(passed[0], { args: q, path: "/real" });
    assert.equal(b.out.length, 0);
    // ほかの gh は、印があっても、本物へ
    const c = mk();
    assert.equal(await ghShim(["pr", "list"], on, c.d, same), 7);
    assert.deepEqual(passed[1], { args: ["pr", "list"], path: "/real" });
});
