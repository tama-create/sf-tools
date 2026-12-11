import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { removeTree } from "../../src/io/temp-dir.ts";

test("removeTree: 中身ごと消す。ないフォルダでも止めない", () => {
    const dir = mkdtempSync(join(tmpdir(), "sft-rt-"));
    writeFileSync(join(dir, "a.txt"), "x");
    removeTree(dir);
    assert.equal(existsSync(dir), false);
    removeTree(dir);
});

test("消せなかったフォルダ: 止めずに保留にし、あとのやり直しで消えたら、警告しない。上限まで消せなくても、終了時の最後の 1 回で消えたら、警告しない", async () => {
    const { pendingCount, removeTree: rt, retryPending, sweepAtExit } = await import("../../src/io/temp-dir.ts");
    const locked = new Set(["/a", "/b"]);
    const removed: string[] = [];
    const remover = (p: string): void => {
        if (locked.has(p)) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        removed.push(p);
    };
    const before = pendingCount();
    rt("/a", remover);
    rt("/b", remover);
    rt("/c", remover);
    assert.deepEqual(removed, ["/c"]);
    assert.equal(pendingCount(), before + 2);
    retryPending(remover);
    assert.equal(pendingCount(), before + 2, "まだ、つかまれている");
    locked.delete("/a"); // 子プロセスが終わって、つかみが外れた
    retryPending(remover);
    assert.deepEqual(removed, ["/c", "/a"]);
    assert.equal(pendingCount(), before + 1);
    // 上限までやり直しても消せない → 終了時の最後の 1 回（つかみが外れていれば、消えて、警告しない）
    for (let i = 0; i < 10; i++) retryPending(remover);
    locked.delete("/b");
    const warnings: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((t: string) => {
        warnings.push(String(t));
        return true;
    }) as typeof process.stderr.write;
    try {
        sweepAtExit(remover);
    } finally {
        process.stderr.write = orig;
    }
    assert.deepEqual(removed, ["/c", "/a", "/b"]);
    assert.deepEqual(warnings, []);
    assert.equal(pendingCount(), 0);
});

test("終了時の最後の 1 回でも消せなければ、場所と原因を警告に出す", async () => {
    const { removeTree: rt, sweepAtExit } = await import("../../src/io/temp-dir.ts");
    const remover = (): void => {
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    };
    rt("/locked", remover);
    const warnings: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((t: string) => {
        warnings.push(String(t));
        return true;
    }) as typeof process.stderr.write;
    try {
        sweepAtExit(remover);
    } finally {
        process.stderr.write = orig;
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /EPERM.*手で消してください: \/locked/);
});
