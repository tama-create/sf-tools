// sft（引数なし）の起動の準備のテスト（src/core/daily/start.ts・src/core/project/login-url.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectedAlias, isAuthExpired, loginOrg, runStart, type StartDeps } from "../../../src/core/daily/start.ts";
import { chooseLoginUrl, TEST_URL } from "../../../src/core/project/login-url.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const display = (alias: string, id: string, status = "Connected") =>
    JSON.stringify({ status: 0, result: { alias, id, connectedStatus: status } });

function prompts(lines: (string | null)[]) {
    const asked: string[] = [];
    const queue = [...lines];
    return {
        asked,
        p: {
            text: async (q: string) => {
                asked.push(q);
                const v = queue.shift();
                return v === undefined || v === null || v === "q" ? ("quit" as const) : v;
            },
            line: async (q: string) => {
                asked.push(q);
                const v = queue.shift();
                return v === undefined ? null : v;
            },
        },
    };
}

function setup(
    respond: (c: Call) => ReturnType<typeof result>,
    lines: (string | null)[] = [],
    env: Record<string, string> = {},
) {
    const t = fakeToolbox(respond, [], env);
    const pr = prompts(lines);
    const order: string[] = [];
    const deps: StartDeps = {
        folderName: "force-x",
        prompts: pr.p,
        doctor: async () => {
            order.push("doctor");
            return 0;
        },
        launcher: async () => {
            order.push("launcher");
            return 5;
        },
    };
    return { ...t, deps, order, asked: pr.asked };
}

test("接続済みなら、ログインを省き、設定を書いて、doctor → ランチャー。終了コードは 0", async () => {
    const s = setup((c) => (c.args[1] === "display" ? result({ stdout: display("dev", "00D1") }) : result()));
    s.files.set(".sf/config.json", '{"target-org":"dev"}');
    s.files.set("CLAUDE.md", "@sf-tools/node_modules/@tama-create/sf-tools/doc/ai-dev-loop.md\n");
    s.files.set("AGENTS.md", "sf-tools/node_modules/@tama-create/sf-tools/doc/ai-dev-loop.md\n");
    assert.equal(await runStart(s.box, s.deps), 0);
    assert.deepEqual(s.order, ["doctor", "launcher"]);
    assert.equal(s.files.get(".sfdx/sfdx-config.json"), '{"defaultusername":"dev"}\n');
    assert.ok(s.calls.some((c) => c.command === "code" && c.args[0] === "."));
    const text = s.err.join("\n");
    assert.match(text, /組織 \(dev\) に接続済みです/);
    assert.doesNotMatch(text, /AI 向けの案内/);
    assert.equal(s.asked.length, 0);
});

test("設定がない → エイリアスとログイン先を聞いてログインする。AI の案内がなければ WARNING", async () => {
    const s = setup(() => result(), ["dev2", ""]);
    assert.equal(await runStart(s.box, s.deps), 0);
    const login = s.calls.find((c) => c.args[1] === "login");
    assert.deepEqual(login?.args, [
        "org",
        "login",
        "web",
        "--set-default",
        "--alias",
        "dev2",
        "--instance-url",
        TEST_URL,
    ]);
    assert.ok(s.calls.some((c) => c.args.join(" ") === "alias unset vscodeOrg --json"));
    assert.ok(s.calls.some((c) => c.args.join(" ") === "org logout --target-org dev2 --no-prompt"));
    assert.equal(s.files.get(".sf/config.json"), '{"target-org":"dev2"}\n');
    assert.match(s.err.join("\n"), /AI 向けの案内（CLAUDE\.md・AGENTS\.md/);
});

test("期限切れはログインし直す。ログインの失敗・中断は 1（設定を書かず、ランチャーも開かない）", async () => {
    const s = setup(
        (c) =>
            c.args[1] === "display"
                ? result({ stdout: display("dev", "00D1", "RefreshTokenAuthError") })
                : c.args[1] === "login"
                  ? result({ code: 1 })
                  : result(),
        ["dev"],
        { SF_INIT_LOGIN_URL_START: "login" },
    );
    s.files.set(".sf/config.json", '{"target-org":"dev"}');
    assert.equal(await runStart(s.box, s.deps), 1);
    assert.deepEqual(s.order, []);
    assert.equal(s.files.get(".sf/config.json"), '{"target-org":"dev"}');
    const text = s.err.join("\n");
    assert.match(text, /認証が切れています/);
    assert.match(text, /環境変数 SF_INIT_LOGIN_URL_START の指定/);
    assert.match(text, /ログインに失敗しました（エイリアス: dev）/);
    const q = setup(() => result(), ["q"]);
    assert.equal(await runStart(q.box, q.deps), 1);
    assert.equal(await runStart(q.box, { ...q.deps, folderName: "x" }), 1);
});

test("接続の判定・期限切れの文字", async () => {
    assert.equal(isAuthExpired("Error: invalid_grant"), true);
    assert.equal(isAuthExpired("Unable to refresh"), false);
    for (const [stdout, want] of [
        [display("dev", "00D1"), "dev"],
        [display("dev", "005x"), null],
        [display("null", "00D1"), null],
        ["壊れ", null],
    ] as const) {
        const t = fakeToolbox(() => result({ stdout }));
        assert.equal(await connectedAlias(t.box), want);
    }
});

test("ログイン先: 1・2・Enter・3（形が違えば聞き直す）・q・環境変数の誤り", async () => {
    const pick = async (lines: (string | null)[], env: Record<string, string> = {}) => {
        const t = fakeToolbox(undefined, [], env);
        return chooseLoginUrl(t.box, prompts(lines).p, { label: "組織 x", tier: "main", envName: "E" });
    };
    assert.deepEqual(await pick(["1"]), { url: "https://login.salesforce.com" });
    assert.deepEqual(await pick(["x", ""]), { url: TEST_URL });
    assert.deepEqual(await pick(["3", "http://a.com", "https://acme.my.salesforce.com/"]), {
        url: "https://acme.my.salesforce.com",
    });
    assert.deepEqual(await pick(["q"]), { quit: true });
    assert.deepEqual(await pick([null]), { quit: true });
    assert.match(String(((await pick([], { E: "nope" })) as { error: string }).error), /E の値が/);
});

test("loginOrg はエイリアスの入力からやり直す（sft switch-org が使う）", async () => {
    const t = fakeToolbox();
    assert.equal(await loginOrg(t.box, { prompts: prompts(["new", "1"]).p }), "new");
    assert.equal(t.files.get(".sf/config.json"), '{"target-org":"new"}\n');
});

test("デバッグログ: ランチャーの前に取り始め、閉じたら後始末する（ランチャーが例外でも）", async () => {
    const s = setup((c) => (c.args[1] === "display" ? result({ stdout: display("dev", "00D1") }) : result()));
    s.files.set(".sf/config.json", '{"target-org":"dev"}');
    const log = async (org: string) => {
        s.order.push(`begin ${org}`);
        return { leave: async () => void s.order.push("leave") };
    };
    assert.equal(await runStart(s.box, { ...s.deps, log }), 0);
    assert.deepEqual(s.order, ["doctor", "begin dev", "launcher", "leave"]);
    s.order.length = 0;
    const boom = async () => {
        throw new Error("x");
    };
    await assert.rejects(runStart(s.box, { ...s.deps, log, launcher: boom }));
    assert.deepEqual(s.order, ["doctor", "begin dev", "leave"]);
});

test("デバッグログ: ランチャーの中で組織を切り替えたら、前の組織を後始末して、新しい組織で取り始める", async () => {
    let current = "dev";
    const s = setup((c) => (c.args[1] === "display" ? result({ stdout: display(current, "00D1") }) : result()));
    s.files.set(".sf/config.json", '{"target-org":"dev"}');
    const log = async (org: string) => {
        s.order.push(`begin ${org}`);
        return { leave: async () => void s.order.push(`leave ${org}`) };
    };
    const launcher = async (orgSwitched: () => Promise<void>) => {
        await orgSwitched(); // 同じ組織のままなら、何もしない
        current = "uat";
        await orgSwitched();
        return 0;
    };
    assert.equal(await runStart(s.box, { ...s.deps, log, launcher }), 0);
    assert.deepEqual(s.order, ["doctor", "begin dev", "leave dev", "begin uat", "leave uat"]);
});
