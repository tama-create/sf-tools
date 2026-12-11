import assert from "node:assert/strict";
import { test } from "node:test";
import { cliUpdateNotice, sfVersionOf } from "../../../src/core/shared/cli-update-notice.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const make = (
    npmOut: string | null,
    sfOut = "@salesforce/cli/2.1.0 linux-x64 node-v24\n",
    env: Record<string, string> = {},
) =>
    fakeToolbox(
        (c: Call) => {
            if (c.command === "npm") return npmOut === null ? result({ code: 1 }) : result({ stdout: `${npmOut}\n` });
            if (c.command === "sf") return result({ stdout: sfOut });
            return result();
        },
        [],
        env,
    );

test("sf --version の出力から版を取り出す", () => {
    assert.equal(sfVersionOf("@salesforce/cli/2.1.3 win32-x64 node-v22.1.0"), "2.1.3");
    assert.equal(sfVersionOf("なにか"), null);
});

test("新しい版があれば知らせる。記録があれば、24 時間は npm に聞かない", async () => {
    const t = make("2.2.0");
    assert.match((await cliUpdateNotice(t.box, "/s")) ?? "", /今 2\.1\.0 → 2\.2\.0.*sft update-cli/);
    const n = t.calls.filter((c) => c.command === "npm").length;
    await cliUpdateNotice(t.box, "/s");
    assert.equal(t.calls.filter((c) => c.command === "npm").length, n);
});

test("同じ版・古い版・読めない版・npm の失敗・Actions では、黙る（失敗のあと 1 時間は聞き直さない）", async () => {
    assert.equal(await cliUpdateNotice(make("2.1.0").box, "/s"), null);
    assert.equal(await cliUpdateNotice(make("2.0.0").box, "/s"), null);
    assert.equal(await cliUpdateNotice(make("2.2.0", "x").box, "/s"), null);
    const f = make(null);
    assert.equal(await cliUpdateNotice(f.box, "/s"), null);
    await cliUpdateNotice(f.box, "/s");
    assert.equal(f.calls.filter((c) => c.command === "npm").length, 1);
    const a = make("2.2.0", undefined, { GITHUB_ACTIONS: "true" });
    assert.equal(await cliUpdateNotice(a.box, "/s"), null);
    assert.equal(a.calls.length, 0);
});
