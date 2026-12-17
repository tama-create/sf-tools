import assert from "node:assert/strict";
import { test } from "node:test";
import { createBackground } from "../../../src/core/daily/background.ts";
import { fakeToolbox, result } from "../fake-toolbox.ts";

test("裏の準備: 終わるまで何も渡さず、警告があるときだけ、まとめて 1 回渡す", async () => {
    const bg = createBackground(fakeToolbox(() => result()).box);
    let release: () => void = () => {};
    bg.start(async (box) => {
        box.output.err("[INFO] a");
        await new Promise<void>((r) => {
            release = r;
        });
        box.output.err("[WARNING] b");
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(bg.done(), false);
    assert.deepEqual(bg.take(), []);
    release();
    await bg.wait();
    assert.equal(bg.done(), true);
    assert.deepEqual(bg.take(), ["[INFO] a", "[WARNING] b"]);
    assert.deepEqual(bg.take(), []);
});

test("裏の準備: 警告がなければ何も渡さない。例外は警告にする", async () => {
    const bg = createBackground(fakeToolbox(() => result()).box);
    bg.start(async (box) => {
        box.output.out("[SUCCESS] ok");
    });
    await bg.wait();
    assert.deepEqual(bg.take(), []);
    bg.start(async () => {
        throw new Error("x");
    });
    await bg.wait();
    assert.deepEqual(bg.take(), ["[WARNING] 手元の準備に失敗しました: Error: x"]);
});
