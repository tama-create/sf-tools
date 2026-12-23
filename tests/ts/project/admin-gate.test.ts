// 管理者専用のコマンドの、始めの確認（src/core/project/admin-gate.ts）: 警告 → 管理者か → 続けるか。これを、診断や調査より先に通すこと
import assert from "node:assert/strict";
import { test } from "node:test";
import { runMetasync } from "../../../src/core/daily/metasync.ts";
import { adminGate } from "../../../src/core/project/admin-gate.ts";
import { runProjectReconnect } from "../../../src/core/project/project-reconnect.ts";
import { runProjectAddTier, runProjectRemoveTier } from "../../../src/core/project/project-tier.ts";
import { runProjectUpgrade } from "../../../src/core/project/project-upgrade.ts";
import { runProjectVerify } from "../../../src/core/project/project-verify.ts";
import type { Answer, Ask } from "../../../src/core/shared/ai-answers.ts";
import type { Toolbox } from "../../../src/core/shared/toolbox.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

/** gh の認証ユーザーが user の道具。ほかの応答は、すべて空で成功 */
function setup(user: string, env: Record<string, string> = {}) {
    const asked: string[] = [];
    const t = fakeToolbox(
        (c: Call) => {
            const a = c.args.join(" ");
            if (c.command === "git" && a.includes("--show-prefix")) return result({ stdout: "\n" });
            if (c.command === "git" && a.includes("get-url"))
                return result({ stdout: "https://github.com/acme/force-shop.git\n" });
            if (a === "api user --jq .login") return result({ stdout: `${user}\n` });
            if (a.startsWith("api user/memberships")) return result({ code: 1 });
            return result();
        },
        [],
        env,
    );
    t.files.set("sf-tools/package.json", '{"dependencies":{"@tama-create/sf-tools":"1.4.0"}}');
    t.files.set("sf-tools/config/branches.txt", "main\nstaging\n");
    const answer =
        (a: Answer | "need"): Ask =>
        async (_name, question) => {
            asked.push(question);
            return a;
        };
    return { ...t, asked, answer };
}

test("警告 → 管理者か → 「続けますか？」。管理者でなければ、聞かずに止める。いいえは 1、答え待ちは 20", async () => {
    const yes = setup("acme");
    assert.equal(await adminGate(yes.box, yes.answer("yes"), ["すること"], "acme/force-shop"), null);
    assert.match(yes.err.join("\n"), /このコマンドは管理者専用です[\s\S]*すること/);
    assert.deepEqual(yes.asked, ["acme/force-shop で、続けますか？"]);

    const other = setup("dev");
    const stopped = await adminGate(other.box, other.answer("yes"), ["すること"], "acme/force-shop");
    assert.equal(stopped?.code, 1);
    assert.match(stopped?.message ?? "", /一致せず/);
    assert.match(other.err.join("\n"), /このコマンドは管理者専用です/);
    assert.deepEqual(other.asked, []);

    const no = setup("acme");
    assert.equal((await adminGate(no.box, no.answer("no"), [], "acme/force-shop"))?.code, 1);
    assert.deepEqual(await adminGate(no.box, no.answer("need"), [], "acme/force-shop"), { code: 20, message: "" });
});

/** 部品に触ったら、始めの確認より先に進んでいる */
const never = new Proxy(
    {},
    {
        get: (_t, name) => {
            throw new Error(`始めの確認の前に、部品を使っている: ${String(name)}`);
        },
    },
);

type Run = (box: Toolbox, ask: Ask) => Promise<number>;
const COMMANDS: [string, Run][] = [
    [
        "verify",
        (box, ask) =>
            runProjectVerify([], box, { diag: () => Promise.reject(new Error("確認より先に診断している")) }, ask),
    ],
    ["upgrade", (box, ask) => runProjectUpgrade([], box, ask)],
    ["upgrade --rollback", (box, ask) => runProjectUpgrade(["--rollback"], box, ask)],
    ["reconnect", (box, ask) => runProjectReconnect(["main"], box, never as never, ask)],
    ["add-tier", (box, ask) => runProjectAddTier(["develop"], box, never as never, ask)],
    ["remove-tier", (box, ask) => runProjectRemoveTier(["staging"], box, never as never, ask)],
    [
        "remove-tier --purge-secrets",
        (box, ask) => runProjectRemoveTier(["staging", "--purge-secrets"], box, never as never, ask),
    ],
    [
        "metasync",
        (box, ask) =>
            runMetasync([], box, {
                makeTempDir: () => "W",
                removeDir: () => {},
                confirm: async (q) => (await ask("", q)) as Answer,
                metasyncJs: "metasync.js",
                configDir: "cfg",
                today: () => "2026-12-24",
            }),
    ],
];

test("どのコマンドも、始めの確認の前に外へ出るのは、origin と gh の認証ユーザーの確かめだけ", async () => {
    // 手元の Git の読み取り（場所・origin・今のブランチ）と、gh の認証ユーザー
    const allowed = /^(git (remote get-url|rev-parse|config|symbolic-ref) ?|gh api user)/;
    for (const [name, run] of COMMANDS)
        for (const [user, asks] of [
            ["acme", 1],
            ["dev", 0],
        ] as const) {
            const t = setup(user);
            assert.equal(await run(t.box, t.answer("no")), 1, name);
            assert.equal(t.asked.length, asks, `${name}（${user}）の質問の数`);
            assert.match(t.err.join("\n"), /このコマンドは管理者専用です/, name);
            const early = t.calls.map((c) => `${c.command} ${c.args.join(" ")}`).filter((c) => !allowed.test(c));
            assert.deepEqual(early, [], `${name}（${user}）`);
        }
});

test("何も変えない呼び方（verify --plan・upgrade --check）では、始めの警告も確認も出さない", async () => {
    for (const run of [
        (box: Toolbox, ask: Ask) => runProjectVerify(["--plan"], box, { diag: async () => 0 }, ask),
        (box: Toolbox, ask: Ask) => runProjectUpgrade(["--check"], box, ask),
    ]) {
        const t = setup("acme");
        await run(t.box, t.answer("no"));
        assert.deepEqual(t.asked, []);
        assert.doesNotMatch(t.err.join("\n"), /このコマンドは管理者専用です/);
    }
});
