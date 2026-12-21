// sft（引数なし）の起動の準備のテスト（src/core/daily/start.ts・src/core/project/login-url.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectedAlias, isAuthExpired, loginOrg, runStart, type StartDeps } from "../../../src/core/daily/start.ts";
import { chooseLoginUrl, TEST_URL } from "../../../src/core/project/login-url.ts";
import { type Call, fakeToolbox, orgInfo, result } from "../fake-toolbox.ts";

const display = (
    alias: string,
    id: string,
    status = "Connected",
    instanceUrl = "https://x.develop.my.salesforce.com",
) => JSON.stringify({ status: 0, result: { alias, id, connectedStatus: status, instanceUrl } });

/** 組織の種類の問い合わせには Developer Edition、ほかは空の成功 */
const dev = (c: Call) => (c.args[0] === "data" ? orgInfo("developer") : result());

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
    const s = setup(dev, ["dev2", ""]);
    assert.equal(await runStart(s.box, s.deps), 0);
    const login = s.calls.find((c) => c.args[1] === "login");
    assert.deepEqual(login?.args, ["org", "login", "web", "--alias", "dev2", "--instance-url", TEST_URL]);
    assert.ok(s.calls.some((c) => c.args.join(" ") === "alias unset vscodeOrg --json"));
    assert.ok(!s.calls.some((c) => c.args[1] === "logout"), "ログインの前に logout しない（元の認証を消さない）");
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
    const t = fakeToolbox(dev);
    assert.equal(await loginOrg(t.box, { prompts: prompts(["new", "1"]).p }), "new");
    assert.equal(t.files.get(".sf/config.json"), '{"target-org":"new"}\n');
});

/** 本番にログインしたときの sf（ログインの前と後で、エイリアスの一覧が変わる） */
function prodLogin(o: {
    oldAlias?: string;
    users?: string[] | null;
    kind?: "production" | "unknown";
    logout?: number;
}) {
    let loggedIn = false;
    const t = fakeToolbox((c) => {
        const a = c.args.join(" ");
        if (a.startsWith("org login web")) loggedIn = true;
        if (a.startsWith("data ")) return o.kind === "unknown" ? result({ code: 1 }) : orgInfo("production");
        if (a.startsWith("org logout")) return result({ code: o.logout ?? 0 });
        if (a === "org list auth --json")
            return o.users === null
                ? result({ code: 1 })
                : result({ stdout: JSON.stringify({ result: (o.users ?? []).map((username) => ({ username })) }) });
        if (a === "alias list --json") {
            const value = loggedIn ? "me@prod" : o.oldAlias;
            return result({ stdout: JSON.stringify({ result: value ? [{ alias: "x", value }] : [] }) });
        }
        return result();
    });
    const sf = () => t.calls.map((c) => c.args.join(" "));
    return { ...t, sf, go: () => loginOrg(t.box, { prompts: prompts(["x", "1"]).p }) };
}

test("本番にログインしたら断る: 設定を書かず、増えた認証を消し、エイリアスを元に戻す", async () => {
    const t = prodLogin({ users: ["me@dev"] });
    assert.equal(await t.go(), null);
    assert.equal(t.files.has(".sf/config.json"), false);
    assert.ok(t.sf().includes("org logout --target-org me@prod --no-prompt"));
    assert.ok(t.sf().includes("alias unset x"));
    assert.match(t.err.join("\n"), /本番の組織には、手元からは、つなげません/);
    assert.doesNotMatch(t.err.join("\n"), /残っているかもしれません|接続完了/);
    // エイリアスが別の組織を指していたら、戻す
    const old = prodLogin({ oldAlias: "me@dev", users: ["me@dev"] });
    assert.equal(await old.go(), null);
    assert.equal(old.sf().at(-1), "alias set x=me@dev");
});

test("本番の認証が前からあれば消さない。前の状態を読めない・消せないときは、残ったことを知らせる", async () => {
    const had = prodLogin({ users: ["me@prod"] });
    assert.equal(await had.go(), null);
    assert.ok(!had.sf().some((c) => c.startsWith("org logout")));
    assert.doesNotMatch(had.err.join("\n"), /残っているかもしれません/);
    const unread = prodLogin({ users: null });
    assert.equal(await unread.go(), null);
    assert.ok(!unread.sf().some((c) => c.startsWith("org logout")));
    assert.match(unread.err.join("\n"), /残っているかもしれません/);
    const fails = prodLogin({ logout: 1 });
    assert.equal(await fails.go(), null);
    assert.match(fails.err.join("\n"), /残っているかもしれません/);
});

test("種類を確認できない組織にも、つながない", async () => {
    const t = prodLogin({ kind: "unknown" });
    assert.equal(await t.go(), null);
    assert.equal(t.files.has(".sf/config.json"), false);
    assert.match(t.err.join("\n"), /種類を確認できないため、つなぎません/);
});

test("すでに本番につながっていたら、ログインし直す。種類を読めないだけなら進む。URL で本番でないと分かれば、本番の判定はしない", async () => {
    const at = (url: string, kind: () => ReturnType<typeof result>) => {
        const s = setup(
            (c) =>
                c.args[1] === "display"
                    ? result({ stdout: display("p", "00D1", "Connected", url) })
                    : c.args[0] === "data"
                      ? kind()
                      : result(),
            ["q"],
        );
        s.files.set(".sf/config.json", '{"target-org":"p"}');
        return s;
    };
    const prod = at("https://acme.my.salesforce.com", () => orgInfo("production"));
    assert.equal(await runStart(prod.box, prod.deps), 1);
    assert.deepEqual(prod.order, []);
    assert.match(prod.err.join("\n"), /組織 \(p\) は、本番の組織です/);
    const offline = at("https://acme.my.salesforce.com", () => result({ code: 1 }));
    assert.equal(await runStart(offline.box, offline.deps), 0);
    const sandbox = at("https://acme--uat.sandbox.my.salesforce.com", () => orgInfo("production"));
    assert.equal(await runStart(sandbox.box, sandbox.deps), 0);
});

test("すでに共有環境（組織 ID が GitHub の SF_ORG_ID_* と同じ）につながっていたら、名前に関係なく、ログインし直す", async () => {
    const stgId = "00D5g000000AbCdEAK";
    const s = setup(
        (c) => {
            if (c.command === "git") return result({ stdout: "https://github.com/o/force-a.git\n" });
            if (c.command === "gh")
                return result({ stdout: JSON.stringify([{ name: "SF_ORG_ID_STG", value: stgId }]) });
            if (c.args[1] === "display")
                return result({
                    stdout: display("my-own-name", "00D1", "Connected", "https://acme--uat.sandbox.my.salesforce.com"),
                });
            if (c.args[0] === "data")
                return result({
                    stdout: JSON.stringify({
                        status: 0,
                        result: {
                            records: [
                                {
                                    Id: stgId,
                                    Name: "x",
                                    IsSandbox: true,
                                    OrganizationType: "Enterprise Edition",
                                    TrialExpirationDate: null,
                                },
                            ],
                        },
                    }),
                });
            return result();
        },
        ["q"],
    );
    s.files.set(".sf/config.json", '{"target-org":"my-own-name"}');
    assert.equal(await runStart(s.box, s.deps), 1);
    assert.match(s.err.join("\n"), /共有環境（本番・staging・develop）の組織です/);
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
