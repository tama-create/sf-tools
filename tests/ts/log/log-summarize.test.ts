import assert from "node:assert/strict";
import { test } from "node:test";
import { runLogSummarize } from "../../../src/core/log/log-summarize.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

const ID = "07L000000000001AAA";

test("目録から要約を作り、latest.md に書く。しおりは進めない", async () => {
    const t = fakeToolbox((c) =>
        c.command === "node" ? result({ stdout: "# デバッグログの要約（1 本）\n本文\n" }) : result(),
    );
    t.files.set("logs/apex/.index", `x\t${ID}\t2026-12-04T00:00:01Z\top\n`);
    t.files.set("logs/apex/.state", "LAST_READ_LINE=0\nLAST_READ_ID=\n");
    const code = await runLogSummarize([], t.box, { apexlogJs: "apexlog.js" });
    assert.equal(code, 0);
    assert.equal(t.files.get("logs/apex/latest.md"), "# デバッグログの要約（1 本）\n本文\n");
    assert.equal(t.files.get("logs/apex/.state"), "LAST_READ_LINE=0\nLAST_READ_ID=\n");
    assert.equal(t.files.has("logs/apex/.summarize.list"), false);
    assert.equal(t.out[0], "デバッグログの要約（1 本）");
    const call = t.calls[0];
    assert.equal(call?.args[1], "summarize");
    assert.ok(call?.args.includes("--note"));
});

test("要約が失敗したら 1", async () => {
    const t = fakeToolbox(() => result({ code: 1 }));
    assert.equal(await runLogSummarize([], t.box, { apexlogJs: "apexlog.js" }), 1);
    assert.equal(t.files.has("logs/apex/latest.md"), false);
});

test("不正な引数は 1", async () => {
    const t = fakeToolbox();
    assert.equal(await runLogSummarize(["--max", "0"], t.box, { apexlogJs: "a" }), 1);
    assert.equal(await runLogSummarize(["--x"], t.box, { apexlogJs: "a" }), 1);
});

test("古い .state（LAST_READ・LAST_READ_IDS）は、新しいしおりに移して、読んだ分を除く", async () => {
    let list = "";
    const t = fakeToolbox((c) => {
        if (c.command === "node") {
            list = t.files.get(String(c.args[c.args.indexOf("--list") + 1])) ?? "";
            return result({ stdout: "# 要約\n" });
        }
        return result();
    });
    const ID2 = "07L000000000002AAA";
    t.files.set("logs/apex/.index", `x\t${ID}\t2026-12-04T00:00:01Z\top\nx\t${ID2}\t2026-12-04T00:00:01Z\top\n`);
    t.files.set("logs/apex/.state", `LAST_READ=2026-12-04T00:00:01Z\nLAST_READ_IDS=${ID}\n`);
    assert.equal(await runLogSummarize([], t.box, { apexlogJs: "apexlog.js" }), 0);
    assert.match(t.err.join("\n"), /新しい形（目録の 1 行目）に移しました/);
    assert.equal(list, `x\t${ID2}\t2026-12-04T00:00:01Z\top\n`);
});
