// src/core/daily/deploy.ts・ai-answers.ts のテスト（sf-deploy.sh と、AI 操作の答えの受け取り）
import assert from "node:assert/strict";
import { test } from "node:test";
import { runDeploy } from "../../../src/core/daily/deploy.ts";
import type { ReleaseDeps } from "../../../src/core/daily/release.ts";
import { createAsk, parseAnswers } from "../../../src/core/shared/ai-answers.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const deps: ReleaseDeps = { loadCapability: () => null, confirm: async () => "yes" };

test("答えの読み取り: 形の誤り・同じ名前が 2 つは失敗", () => {
    assert.deepEqual(
        [...(parseAnswers("deploy.force=y push.commit=n") as { items: Map<string, string> }).items],
        [
            ["deploy.force", "y"],
            ["push.commit", "n"],
        ],
    );
    assert.equal(parseAnswers("deploy=y").ok, false);
    assert.equal(parseAnswers("deploy.force=maybe").ok, false);
    assert.equal(parseAnswers("deploy.force=y deploy.force=n").ok, false);
    assert.equal(parseAnswers("").ok, true);
});

test("AI 操作: 答えがあれば使い（1 回だけ）、なければ確認待ち。自分のコマンド以外の答えは使わない", async () => {
    const t = fakeToolbox(undefined, [], { SF_TOOLS_AI: "1", SF_TOOLS_ANSWERS: "deploy.force=y push.commit=y" });
    const ask = createAsk(t.box, "deploy", async () => "no");
    assert.equal(await ask("deploy.force", "q"), "yes");
    assert.equal(await ask("deploy.force", "もう一度"), "need");
    assert.equal(await ask("push.commit", "q"), "need");
    assert.match(t.err.join("\n"), /\[確認待ち\] push\.commit: q/);
    assert.throws(() =>
        createAsk(
            fakeToolbox(undefined, [], { SF_TOOLS_AI: "1", SF_TOOLS_ANSWERS: "x" }).box,
            "deploy",
            async () => "no",
        ),
    );
});

test("AI 操作でないときは、人に聞く", async () => {
    const t = fakeToolbox();
    assert.equal(await createAsk(t.box, "deploy", async () => "quit")("deploy.force", "q"), "quit");
});

function world(opts: { branch?: string } = {}) {
    return fakeToolbox(
        (c: Call) => {
            const a = c.args.join(" ");
            if (c.command === "git" && a.startsWith("symbolic-ref"))
                return result({ stdout: `${opts.branch ?? "feat"}\n` });
            if (c.command === "sf" && a.startsWith("data query"))
                return result({
                    stdout: JSON.stringify({
                        status: 0,
                        result: {
                            records: [
                                { Id: "00D", Name: "n", IsSandbox: true, OrganizationType: "Enterprise Edition" },
                            ],
                        },
                    }),
                });
            return result();
        },
        [],
        {},
    );
}

test("deploy: 保護ブランチ・予約名の組織・不明なオプションは、確認の前に止める", async () => {
    const ask = async () => "yes" as const;
    const prot = world({ branch: "main" });
    prot.files.set("sf-tools/config/branches.txt", "main\n");
    assert.equal(await runDeploy([], prot.box, deps, ask), 1);
    assert.equal(await runDeploy(["--zzz"], world().box, deps, ask), 1);
    assert.equal(await runDeploy(["--target=x"], world().box, deps, ask), 1);
    assert.equal(await runDeploy(["-t"], world().box, deps, ask), 1);
    assert.equal(await runDeploy(["-t", "prod"], world().box, deps, ask), 1);
});

test("deploy: 確認待ち（AI で答えなし）は 20・N は 1。どちらも、リリースは動かさない", async () => {
    const t = world();
    assert.equal(await runDeploy(["-t", "mine"], t.box, deps, async () => "need"), 20);
    assert.equal(await runDeploy(["-t", "mine"], world().box, deps, async () => "no"), 1);
    assert.equal(
        t.calls.some((c) => c.command === "sf" && c.args.includes("deploy")),
        false,
    );
});
