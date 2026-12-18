import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("apply: 大文字・小文字だけの改名（A と D）でも、新しいファイルが残る", async () => {
    const base = mkdtempSync(join(tmpdir(), "sft-apply-"));
    try {
        const dir = "force-app/main/default/classes";
        mkdirSync(join(base, "repo", dir), { recursive: true });
        mkdirSync(join(base, "fetched", dir), { recursive: true });
        writeFileSync(join(base, "repo", "sfdx-project.json"), '{"packageDirectories":[{"path":"force-app"}]}');
        writeFileSync(join(base, "repo", dir, "foo.cls"), "old");
        writeFileSync(join(base, "fetched", dir, "Foo.cls"), "new");
        writeFileSync(join(base, "plan.tsv"), `A\t${dir}/Foo.cls\t\nD\t${dir}/foo.cls\t\n`);
        const js = fileURLToPath(new URL("../../lib/metasync.js", import.meta.url));
        await promisify(execFile)(process.execPath, [
            js,
            "apply",
            "--repo",
            join(base, "repo"),
            "--fetched",
            join(base, "fetched"),
            "--plan",
            join(base, "plan.tsv"),
        ]);
        assert.deepEqual(readdirSync(join(base, "repo", dir)), ["Foo.cls"]);
        assert.equal(readFileSync(join(base, "repo", dir, "Foo.cls"), "utf8"), "new");
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});
