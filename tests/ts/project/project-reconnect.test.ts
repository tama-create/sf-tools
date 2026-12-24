import assert from "node:assert/strict";
import { test } from "node:test";
import { ecaMetadata, ecaName } from "../../../src/core/project/eca.ts";
import { runProjectReconnect } from "../../../src/core/project/project-reconnect.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const CK = "3MVG9SECRETKEY";
const orgJson = (id: string, sandbox: boolean, type = "Enterprise Edition") =>
    JSON.stringify({
        status: 0,
        result: { records: [{ Id: id, Name: "Acme", IsSandbox: sandbox, OrganizationType: type }] },
    });

type W = { oldId?: string; newId?: string; sandbox?: boolean; jwt?: number; user?: string; apps?: string[] | null };

function setup(w: W, env: Record<string, string> = {}) {
    const respond = (c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "git")
            return result({ stdout: a.includes("--show-prefix") ? "\n" : "https://github.com/acme/force-shop.git\n" });
        if (c.command === "gh") {
            if (a === "api user --jq .login") return result({ stdout: `${w.user ?? "acme"}\n` });
            if (a.startsWith("api user/memberships")) return result({ code: 1 });
            if (a.startsWith("variable get SF_ORG_ID_"))
                return w.oldId ? result({ stdout: `${w.oldId}\n` }) : result({ code: 1 });
            if (a.startsWith("variable get SF_INSTANCE_URL_"))
                return result({ stdout: "https://old.my.salesforce.com\n" });
            if (a.startsWith("variable get")) return result({ code: 1 });
            return result();
        }
        if (c.command === "sf") {
            if (a.startsWith("org display"))
                return result({ stdout: JSON.stringify({ result: { username: "admin@acme.com" } }) });
            if (a.includes("FROM Organization"))
                return result({ stdout: orgJson(w.newId ?? "00DNEW", w.sandbox ?? true) });
            if (a.startsWith("org list metadata"))
                return w.apps === null
                    ? result({ code: 1 })
                    : result({ stdout: JSON.stringify({ result: (w.apps ?? []).map((fullName) => ({ fullName })) }) });
            if (a.includes("Profile.Name"))
                return result({
                    stdout: JSON.stringify({ result: { records: [{ Profile: { Name: "システム管理者" } }] } }),
                });
            if (a.startsWith("project retrieve")) {
                const app = ecaName("force-shop");
                t.files.set(
                    `${c.options?.cwd}/force-app/main/default/extlClntAppGlobalOauthSets/${app}_glbloauth.ecaGlblOauth-meta.xml`,
                    `<x><consumerKey>${CK}</consumerKey></x>`,
                );
                return result();
            }
            if (a.startsWith("org login jwt")) return result({ code: w.jwt ?? 0, stdout: `failed for ${CK}\n` });
            return result();
        }
        return result({ code: 1 });
    };
    const t = fakeToolbox(respond, [], {
        SF_INIT_LOGIN_URL_PROD: "login",
        SF_INIT_LOGIN_URL_STG: "test",
        SF_INIT_JWT_RETRIES: "2",
        ...env,
    });
    t.files.set("sf-tools/config/branches.txt", "main\nstaging\n");
    t.files.set("/home/u/.sf-jwt/force-shop/server.key", "KEY");
    t.files.set(
        "/home/u/.sf-jwt/force-shop/server.crt",
        "-----BEGIN CERTIFICATE-----\nAAA\nBBB\n-----END CERTIFICATE-----\n",
    );
    let n = 0;
    const removed: string[] = [];
    const deps = {
        prompts: { text: async () => "quit" as const, line: async () => null },
        makeTempDir: () => `/tmp/w${n++}`,
        removeDir: (p: string) => void removed.push(p),
        platform: "linux",
        nowText: () => "2026-12-04 10:00",
        home: "/home/u",
    };
    return { t, deps, removed };
}

const always =
    (a: Answer | "need"): Ask =>
    async () =>
        a;

test("ecaMetadata: 証明書の BEGIN・END を除き、XML の特別な文字を逃がす", () => {
    const files = ecaMetadata(
        "SF_TOOLS_x",
        "a&b@x.com",
        "Sys<Admin>",
        "-----BEGIN-----\r\nAAA\r\nBBB\r\n-----END-----\r\n",
    );
    assert.equal(files.length, 6);
    assert.match(files[1]?.text ?? "", /<contactEmail>a&amp;b@x.com<\/contactEmail>/);
    assert.match(files[2]?.text ?? "", /<certificate>AAA\nBBB<\/certificate>/);
    assert.match(files[4]?.text ?? "", /<commaSeparatedProfile>Sys&lt;Admin&gt;<\/commaSeparatedProfile>/);
});

test("同じ組織に、別のリポジトリのアプリがあれば、確認の直前で知らせる（止めない）。自分のもの・sft 以外・読めないときは出さない", async () => {
    const run = async (apps: string[] | null) => {
        const s = setup({ apps });
        const seen: string[] = [];
        const ask: Ask = async (_name, q) => {
            seen.push(q, ...s.t.err.slice(-3));
            return "yes";
        };
        assert.equal(await runProjectReconnect(["staging"], s.t.box, s.deps, ask), 0);
        return { text: s.t.err.join("\n"), seen: seen.join("\n") };
    };
    const two = await run(["SF_TOOLS_force_shop", "SF_TOOLS_force_other", "My_App"]);
    assert.match(two.text, /別のリポジトリをつないだ跡があります: SF_TOOLS_force_other\n/);
    assert.match(two.text, /上書きします/);
    assert.match(two.seen, /組織 1 つにつき 1 つ/, "確認のすぐ前に出す");
    for (const apps of [["SF_TOOLS_force_shop", "My_App"], [], null])
        assert.doesNotMatch((await run(apps)).text, /別のリポジトリ/);
});

test("main を付け替える: アプリを作り、鍵を標準入力で登録し、古い組織のアプリを知らせる", async () => {
    const s = setup({ oldId: "00DOLD", newId: "00DNEW", sandbox: false });
    assert.equal(await runProjectReconnect(["main"], s.t.box, s.deps, always("yes")), 0);
    const dep = s.t.calls.find((c) => c.args.slice(0, 3).join(" ") === "project deploy start");
    assert.equal(dep?.options?.cwd, "/tmp/w0");
    assert.match(
        s.t.files.get(
            "/tmp/w0/force-app/main/default/extlClntAppOauthPolicies/SF_TOOLS_force_shop_oauthPlcy.ecaOauthPlcy-meta.xml",
        ) ?? "",
        /<commaSeparatedProfile>システム管理者<\/commaSeparatedProfile>/,
    );
    const jwt = s.t.calls.find((c) => c.args.join(" ").startsWith("org login jwt"));
    assert.equal(jwt?.options?.env?.HOME, "/tmp/w1");
    const secret = s.t.calls.find((c) => c.args.join(" ").startsWith("secret set SF_CONSUMER_KEY_PROD"));
    assert.equal(secret?.options?.input, CK);
    assert.ok(
        s.t.calls.some((c) => c.args.join(" ") === "variable set SF_ORG_ID_PROD --body 00DNEW -R acme/force-shop"),
    );
    assert.ok(
        s.t.calls.some(
            (c) =>
                c.args.join(" ") ===
                "variable set SF_INSTANCE_URL_PROD --body https://login.salesforce.com -R acme/force-shop",
        ),
    );
    assert.deepEqual(s.removed, ["/tmp/w0", "/tmp/w1"]);
    const text = s.t.err.join("\n");
    assert.match(text, /古い組織.*00DOLD.*SF_TOOLS_force_shop/);
    assert.match(text, /付け替えが完了しました: main/);
    assert.ok(!text.includes(CK), "コンシューマー鍵を出さない");
    // 一時エイリアスは、ログインの前と後で外す
    assert.equal(s.t.calls.filter((c) => c.args.join(" ") === "alias unset sf-tools-PROD").length, 2);
});

test("staging に本番組織はつながない（アプリを作る前に止める）", async () => {
    const s = setup({ sandbox: false });
    assert.equal(await runProjectReconnect(["staging"], s.t.box, s.deps, always("yes")), 1);
    assert.ok(!s.t.calls.some((c) => c.args.join(" ").startsWith("project deploy")));
    assert.equal(s.t.calls.filter((c) => c.args.join(" ") === "alias unset sf-tools-STG").length, 2);
});

test("止める: branches.txt にない段階・確認でいいえ・鍵がない・オーナー違い", async () => {
    let s = setup({});
    assert.equal(await runProjectReconnect(["develop"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /add-tier develop/);
    s = setup({});
    assert.equal(await runProjectReconnect(["main"], s.t.box, s.deps, always("no")), 1);
    assert.ok(!s.t.calls.some((c) => c.command === "sf"));
    // 始めの確認は「はい」、いまの接続を見て「いいえ」
    s = setup({});
    const second: Ask = async (_n, q) => (q.includes("続けますか") ? "yes" : "no");
    assert.equal(await runProjectReconnect(["main"], s.t.box, s.deps, second), 1);
    assert.match(s.t.err.join("\n"), /いまの接続[\s\S]*中断しました/);
    assert.ok(!s.t.calls.some((c) => c.command === "sf"));
    s = setup({});
    assert.equal(await runProjectReconnect(["main"], s.t.box, s.deps, always("need")), 20);
    s = setup({});
    s.t.files.delete("/home/u/.sf-jwt/force-shop/server.crt");
    assert.equal(await runProjectReconnect(["main"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /証明書が見つかりません/);
    s = setup({ user: "other" });
    assert.equal(await runProjectReconnect(["main"], s.t.box, s.deps, always("yes")), 1);
    assert.match(s.t.err.join("\n"), /一致せず/);
    s = setup({});
    assert.equal(await runProjectReconnect(["qa"], s.t.box, s.deps, always("yes")), 1);
});

test("JWT の接続テストが通らず、スキップしないなら止める（鍵は出さない）", async () => {
    const s = setup({ jwt: 1 });
    assert.equal(
        await runProjectReconnect(["main"], s.t.box, s.deps, async (_n, q) =>
            q.includes("続けますか") || q.includes("付け替え") || q.includes("反映") ? "yes" : "no",
        ),
        1,
    );
    assert.equal(s.t.calls.filter((c) => c.args.join(" ").startsWith("org login jwt")).length, 2);
    assert.ok(!s.t.calls.some((c) => c.args.join(" ").startsWith("secret set")));
    const text = s.t.err.join("\n");
    assert.match(text, /\*\*\*masked\*\*\*/);
    assert.ok(!text.includes(CK));
});
