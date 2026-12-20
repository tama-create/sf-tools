/**
 * 作業フォルダ（src/io/work-root.ts）の確認。今いるフォルダを変えるので、終わりに戻す
 *
 * @packageDocumentation
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { enterWorkRoot, slashPath, workRootPath } from "../../src/io/work-root.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

test("作業フォルダは、ホームの下の sft-work。SFT_WORK_DIR で上書きできる", () => {
    assert.equal(workRootPath(undefined, "/home/u"), slashPath(join("/home/u", "sft-work")));
    assert.equal(workRootPath("", "/home/u"), slashPath(join("/home/u", "sft-work")));
    assert.equal(workRootPath(tmpdir(), "/home/u"), slashPath(join(tmpdir())));
});

test("なければ作って移り、場所を知らせる。作れなければ、false", () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "sft-work-root-")));
    const before = process.cwd();
    try {
        const root = join(tmp, "a", "sft-work");
        const ok = fakeToolbox(undefined, [], { SFT_WORK_DIR: root });
        assert.equal(enterWorkRoot(ok.box), true);
        assert.equal(realpathSync(process.cwd()), root);
        assert.match(ok.err.join("\n"), /\[INFO\] 作業フォルダ: /);

        writeFileSync(join(tmp, "file"), "");
        const ng = fakeToolbox(undefined, [], { SFT_WORK_DIR: join(tmp, "file", "x") });
        assert.equal(enterWorkRoot(ng.box), false);
        assert.match(ng.err.join("\n"), /\[ERROR\] 作業フォルダに移れません/);
        assert.equal(existsSync(join(tmp, "file", "x")), false);
    } finally {
        process.chdir(before);
        rmSync(tmp, { recursive: true, force: true });
    }
});

test("パスの区切りは、Windows だけ / にそろえる", () => {
    assert.equal(slashPath("C:\\Users\\u\\sft-work", "win32"), "C:/Users/u/sft-work");
    assert.equal(slashPath("/home/u/a\\b", "linux"), "/home/u/a\\b");
});
