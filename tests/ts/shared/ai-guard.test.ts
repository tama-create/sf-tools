import assert from "node:assert/strict";
import { test } from "node:test";
import { main } from "../../../src/cli.ts";
import { createAsk } from "../../../src/core/shared/ai-answers.ts";
import { aiBlocked } from "../../../src/core/shared/ai-guard.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

test("AI が動かさないコマンドと指定", () => {
    for (const [sub, ...args] of [
        ["switch-org"],
        ["doctor"],
        ["update-cli"],
        ["admin", "test-types", "-y"],
        ["project", "create"],
        ["metasync"],
        ["release", "-r"],
        ["ci", "release-run"],
        ["hook", "install"],
        ["hook", "remove"],
        ["log", "stop"],
        ["log", "auto", "on"],
        ["log", "auto", "off"],
        ["log", "start", "-y"],
    ])
        assert.notEqual(aiBlocked(sub, args), null, [sub, ...args].join(" "));
    for (const [sub, ...args] of [
        ["check"],
        ["deploy"],
        ["push"],
        ["pr"],
        ["job"],
        ["hook", "run", "pre-push"],
        ["log", "pull"],
        ["log", "status"],
        ["log", "auto"],
        ["log", "start"],
    ])
        assert.equal(aiBlocked(sub, args), null, [sub, ...args].join(" "));
});

test("入口: AI 操作では、区分 C・D は始めずに 20。何も動かさない", async () => {
    const t = fakeToolbox(() => result(), [], { SF_TOOLS_AI: "1" });
    assert.equal(await main(["doctor"], t.box), 20);
    assert.equal(await main(["metasync"], t.box), 20);
    assert.deepEqual(t.calls, []);
});

test("AI の答えは、同じ入力の部品では 1 回だけ（コマンドを作り直しても、使い回さない）", async () => {
    const t = fakeToolbox(() => result(), [], { SF_TOOLS_AI: "1", SF_TOOLS_ANSWERS: "deploy.force=y" });
    const human = async () => "yes" as const;
    assert.equal(await createAsk(t.box, "deploy", human)("deploy.force", "?"), "yes");
    assert.equal(await createAsk(t.box, "deploy", human)("deploy.force", "?"), "need");
});
