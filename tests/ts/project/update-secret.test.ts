import assert from "node:assert/strict";
import { test } from "node:test";
import { ghOwnerProblem, orgGuardProblem, runUpdateSecret, TEST_URL } from "../../../src/core/project/update-secret.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const CK = "3MVG9CONSUMERKEY";
const orgJson = (sandbox: boolean, type = "Enterprise Edition") =>
    JSON.stringify({
        status: 0,
        result: { records: [{ Id: "00D000000000001AAA", Name: "Acme", IsSandbox: sandbox, OrganizationType: type }] },
    });

type W = { login?: number; org?: string; user?: string };

function respond(w: W) {
    return (c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "git") return result({ stdout: "https://github.com/acme/force-shop.git\n" });
        if (c.command === "gh") {
            if (a === "api user --jq .login") return result({ stdout: `${w.user ?? "acme"}\n` });
            if (a.startsWith("api user/memberships")) return result({ code: 1 });
            if (a.startsWith("variable get")) return result({ code: 1 });
            return result();
        }
        if (c.command === "sf") {
            if (a === "--version") return result();
            if (a.startsWith("org login jwt"))
                return result({ code: w.login ?? 0, stdout: `Successfully authorized with ${CK}\n` });
            if (a.startsWith("data query")) return result({ stdout: w.org ?? orgJson(true) });
        }
        return result({ code: 1 });
    };
}

function setup(w: W, texts: string[], choices: number[], lines: string[] = [""], env: Record<string, string> = {}) {
    const t = fakeToolbox(respond(w), [], env);
    t.files.set("sf-tools/config/branches.txt", "main\nstaging\ndevelop\n");
    t.files.set("/home/u/.sf-jwt/force-shop/server.key", "-----BEGIN-----\r\nabc\r\n");
    const homes: string[] = [];
    const removed: string[] = [];
    const deps = {
        prompts: {
            text: async () => texts.shift() ?? ("quit" as const),
            secret: async () => texts.shift() ?? ("quit" as const),
            line: async () => lines.shift() ?? null,
            choose: async () => choices.shift() ?? ("quit" as const),
        },
        home: "/home/u",
        makeTempDir: () => {
            homes.push(`/tmp/h${homes.length}`);
            return homes[homes.length - 1] as string;
        },
        removeDir: (p: string) => void removed.push(p),
        platform: "linux",
        nowText: () => "2026-12-04 10:00",
    };
    return { t, deps, homes, removed };
}

const always =
    (a: Answer | "need"): Ask =>
    async () =>
        a;

test("orgGuardProblem: 本番・判定できない組織は main だけ", () => {
    assert.equal(orgGuardProblem("main", "x", "production"), null);
    assert.notEqual(orgGuardProblem("staging", "x", "production"), null);
    assert.notEqual(orgGuardProblem("develop", "x", "unknown"), null);
    assert.equal(orgGuardProblem("staging", "x", "sandbox"), null);
});

test("ghOwnerProblem: オーナーと違い、組織の管理者でもなければ止める", async () => {
    const t = fakeToolbox(respond({ user: "someone" }));
    assert.match((await ghOwnerProblem(t.box, "acme")) ?? "", /一致せず/);
    assert.equal(await ghOwnerProblem(fakeToolbox(respond({})).box, "ACME"), null);
});

test("コンシューマーキー: 一時ホームで接続テストし、伏せ字で記録して、標準入力で登録する", async () => {
    const s = setup({}, [CK, "admin@acme.stg"], [1, 1]);
    assert.equal(await runUpdateSecret([], s.t.box, { ...s.deps, folderName: "force-shop" }, always("yes")), 0);
    const login = s.t.calls.find((c) => c.args[0] === "org" && c.args[1] === "login");
    assert.equal(login?.options?.env?.HOME, "/tmp/h0");
    assert.equal(login?.options?.env?.SF_USE_GENERIC_UNIX_KEYCHAIN, "true");
    assert.ok(login?.args.includes(TEST_URL));
    assert.deepEqual(s.removed, ["/tmp/h0"]);
    const set = s.t.calls.find((c) => c.args.join(" ") === "secret set SF_CONSUMER_KEY_STG -R acme/force-shop");
    assert.equal(set?.options?.input, CK);
    assert.equal(s.t.err.join("\n").includes(CK), false);
    assert.ok(s.t.calls.some((c) => c.args.join(" ").startsWith("variable set SF_ORG_KIND_STG --body sandbox")));
});

test("本番組織を STG につなごうとしたら、登録の前に止める", async () => {
    const s = setup({ org: orgJson(false) }, [CK, "admin@acme.com"], [1, 1]);
    assert.equal(await runUpdateSecret([], s.t.box, { ...s.deps, folderName: "force-shop" }, always("yes")), 1);
    assert.equal(
        s.t.calls.some((c) => c.args[0] === "secret"),
        false,
    );
    assert.match(s.t.err.join("\n"), /本番組織は main のみです/);
});

test("接続テストが失敗したら止め、一時ホームは消す", async () => {
    const s = setup({ login: 1 }, [CK, "admin@acme.com"], [1, 0]);
    assert.equal(await runUpdateSecret([], s.t.box, { ...s.deps, folderName: "force-shop" }, always("yes")), 1);
    assert.deepEqual(s.removed, ["/tmp/h0"]);
    assert.equal(s.t.err.join("\n").includes(CK), false);
});

test("秘密鍵: CR を除いた Base64 を、標準入力で登録する", async () => {
    const s = setup({}, ["~/.sf-jwt/force-shop/server.key"], [0]);
    assert.equal(await runUpdateSecret([], s.t.box, { ...s.deps, folderName: "force-shop" }, always("yes")), 0);
    const set = s.t.calls.find((c) => c.args.join(" ") === "secret set SF_PRIVATE_KEY -R acme/force-shop");
    assert.equal(set?.options?.input, btoa("-----BEGIN-----\nabc\n"));
});

test("すべて: 3 つの組織を、環境変数のログイン先で登録する", async () => {
    const s = setup({}, [CK, "u1", CK, "u2", CK, "u3"], [3], [], {
        SF_INIT_LOGIN_URL_PROD: "login",
        SF_INIT_LOGIN_URL_STG: "test",
        SF_INIT_LOGIN_URL_DEV: "https://acme.my.salesforce.com/",
    });
    assert.equal(await runUpdateSecret([], s.t.box, { ...s.deps, folderName: "force-shop" }, always("yes")), 0);
    const urls = s.t.calls
        .filter((c) => c.args[0] === "variable" && c.args[2]?.startsWith("SF_INSTANCE_URL_"))
        .map((c) => c.args[4]);
    assert.deepEqual(urls, [
        "https://login.salesforce.com",
        "https://test.salesforce.com",
        "https://acme.my.salesforce.com",
    ]);
});

test("警告の確認で N なら、何もせず 1。AI 操作で答えがなければ 20", async () => {
    const s = setup({}, [], [0]);
    assert.equal(await runUpdateSecret([], s.t.box, { ...s.deps, folderName: "force-shop" }, always("no")), 1);
    assert.equal(s.t.calls.length, 0);
    assert.equal(
        await runUpdateSecret(
            [],
            setup({}, [], []).t.box,
            { ...setup({}, [], []).deps, folderName: "force-shop" },
            always("need"),
        ),
        20,
    );
});

test("コンシューマーキーは、伏せ字の入力で聞く。固定の場所の鍵がリンクなら、登録しない", async () => {
    const s = setup({}, ["admin@acme.stg"], [1, 1]);
    const hidden: string[] = [];
    s.deps.prompts.secret = async () => {
        hidden.push("secret");
        return CK;
    };
    await runUpdateSecret([], s.t.box, { ...s.deps, folderName: "force-shop" }, always("yes"));
    assert.equal(hidden.length, 1);
    // 手で入れたパス（//・. を含む書き方も）。親フォルダがリンクでも、登録しない
    for (const typed of ["/home/u/.sf-jwt/force-shop/server.key", "/home/u//.sf-jwt/./force-shop/server.key"]) {
        const linked = setup({}, [typed], [0]);
        linked.t.files.set(typed, "-----BEGIN-----\nabc\n");
        linked.t.box.files.isLink = (p) => p === "/home/u/.sf-jwt/force-shop";
        const d = { ...linked.deps, folderName: "force-shop" };
        assert.equal(await runUpdateSecret([], linked.t.box, d, always("yes")), 1);
        assert.match(linked.t.err.join("\n"), /リンクです/);
        assert.equal(
            linked.t.calls.some((c) => c.args.join(" ").startsWith("secret set")),
            false,
        );
    }
});

test("秘密鍵のパス: 別のリポジトリの置き場・途中のフォルダのリンクは登録しない。.. と相対パスは受け付けない", async () => {
    for (const [typed, link, message] of [
        ["/home/u/.sf-jwt/other/server.key", "/home/u/.sf-jwt/other", /リンクです/],
        ["/home/u/.sf-jwt/force-shop/sub/server.key", "/home/u/.sf-jwt/force-shop/sub", /リンクです/],
        ["/../home/u/.sf-jwt/force-shop/server.key", "", /絶対パス/],
        ["keys/server.key", "", /絶対パス/],
    ] as const) {
        const s = setup({}, [typed], [0]);
        s.t.files.set(typed, "-----BEGIN-----\nabc\n");
        s.t.box.files.isLink = (p) => p === link;
        assert.equal(await runUpdateSecret([], s.t.box, { ...s.deps, folderName: "force-shop" }, always("yes")), 1);
        assert.match(s.t.err.join("\n"), message);
    }
});
