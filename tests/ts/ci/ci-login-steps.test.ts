// src/core/ci/ci-login-steps.ts のテスト（yml の「接続先組織を選択」「Salesforce 組織にログイン」と同じ動き。秘密は、画面に出さず、鍵は必ず消す）
import assert from "node:assert/strict";
import { test } from "node:test";
import { type KeyFileDeps, runLogin, runSelectOrg } from "../../../src/core/ci/ci-login-steps.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

const KEY = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n";
const ENCODED = Buffer.from(KEY).toString("base64");

function keyDeps() {
    const written: string[] = [];
    const removed: string[] = [];
    const deps: KeyFileDeps = {
        write: (text) => {
            written.push(text);
            return "/tmp/k/server.key";
        },
        remove: (p) => removed.push(p),
    };
    return { deps, written, removed };
}

const ORG_ENV = {
    SF_CONSUMER_KEY_PROD: "kp",
    SF_USERNAME_PROD: "up",
    SF_INSTANCE_URL_PROD: "ip",
    SF_CONSUMER_KEY_STG: "ks",
    SF_USERNAME_STG: "us",
    SF_INSTANCE_URL_STG: "is",
    SF_CONSUMER_KEY_DEV: "kd",
    SF_USERNAME_DEV: "ud",
    SF_INSTANCE_URL_DEV: "id",
    GITHUB_ENV: "genv",
};

test("接続先の選択: main → PROD・staging → STG・それ以外 → DEV", () => {
    for (const [base, key, label] of [
        ["main", "kp", "main"],
        ["staging", "ks", "staging"],
        ["feature/x", "kd", "develop"],
    ] as const) {
        const t = fakeToolbox(undefined, [], { ...ORG_ENV, BASE_REF: base });
        assert.equal(runSelectOrg(t.box), 0);
        assert.match(t.files.get("genv") ?? "", new RegExp(`^SF_CONSUMER_KEY=${key}$`, "m"));
        assert.equal(t.out[0], `接続先: ${label} の組織`);
    }
    const none = fakeToolbox(undefined, [], { BASE_REF: "main" });
    assert.equal(runSelectOrg(none.box), 1);
});

test("ログイン: 鍵を作って sf org login jwt を動かし、成功しても鍵を消す", async () => {
    const k = keyDeps();
    const t = fakeToolbox(() => result(), [], {
        SF_PRIVATE_KEY: ENCODED,
        SF_CONSUMER_KEY: "ck",
        SF_USERNAME: "u",
        SF_INSTANCE_URL: "https://x",
    });
    assert.equal(await runLogin(t.box, k.deps), 0);
    assert.equal(k.written[0], KEY);
    assert.deepEqual(k.removed, ["/tmp/k/server.key"]);
    const args = t.calls[0]?.args ?? [];
    assert.deepEqual(args.slice(0, 3), ["org", "login", "jwt"]);
    assert.equal(args[args.indexOf("--alias") + 1], "ci-org");
    assert.equal(args[args.indexOf("--jwt-key-file") + 1], "/tmp/k/server.key");
});

test("ログイン: 失敗しても、鍵を消す。別名は ORG_ALIAS で変えられ、鍵は画面に出ない", async () => {
    const k = keyDeps();
    const t = fakeToolbox(() => result({ code: 1, stderr: `error ${KEY}` }), [], {
        SF_PRIVATE_KEY: ENCODED,
        ORG_ALIAS: "prod",
    });
    assert.equal(await runLogin(t.box, k.deps), 1);
    assert.equal(k.removed.length, 1);
    assert.equal(t.calls[0]?.args[t.calls[0].args.indexOf("--alias") + 1], "prod");
    assert.doesNotMatch([...t.out, ...t.err].join("\n"), /abc/);
});

test("ログイン: sf を起動できなくても（例外）、鍵を消す。鍵が空ならログインを試みない", async () => {
    const k = keyDeps();
    const t = fakeToolbox(
        () => {
            throw new Error("sf がない");
        },
        [],
        { SF_PRIVATE_KEY: ENCODED },
    );
    assert.equal(await runLogin(t.box, k.deps), 1);
    assert.equal(k.removed.length, 1);
    const empty = fakeToolbox(undefined, [], {});
    assert.equal(await runLogin(empty.box, keyDeps().deps), 1);
    assert.equal(empty.calls.length, 0);
});
