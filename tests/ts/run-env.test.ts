import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../../src/io/run.ts";

test("AI 操作の答え（SF_TOOLS_ANSWERS）は、子のプロセスに渡らない", async () => {
    const before = process.env.SF_TOOLS_ANSWERS;
    process.env.SF_TOOLS_ANSWERS = "deploy.force=y";
    try {
        const r = await run(process.execPath, ["-e", "console.log(process.env.SF_TOOLS_ANSWERS ?? 'none')"]);
        assert.equal(r.stdout.trim(), "none");
    } finally {
        if (before === undefined) delete process.env.SF_TOOLS_ANSWERS;
        else process.env.SF_TOOLS_ANSWERS = before;
    }
});
