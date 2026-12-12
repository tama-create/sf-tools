import assert from "node:assert/strict";
import { test } from "node:test";
import { CTRL_C } from "../../src/io/keys.ts";
import { chooseNumber, readOrQuit, readSecretValue } from "../../src/ui/prompt.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

test("readOrQuit: 空は聞き直す・q は中断・終わりは中断・Ctrl+C", async () => {
    assert.deepEqual(await readOrQuit(fakeToolbox(undefined, ["", "JOB-1"]).box.input, "? "), {
        kind: "text",
        value: "JOB-1",
    });
    assert.deepEqual(await readOrQuit(fakeToolbox(undefined, ["q"]).box.input, "? "), { kind: "quit" });
    assert.deepEqual(await readOrQuit(fakeToolbox(undefined, []).box.input, "? "), { kind: "quit" });
    assert.deepEqual(await readOrQuit(fakeToolbox(undefined, [CTRL_C]).box.input, "? "), { kind: "interrupted" });
});

test("readSecretValue: 端末でなければ受け付けない", async () => {
    assert.deepEqual(await readSecretValue(fakeToolbox(undefined, ["no-tty"]).box.input, "? "), { kind: "no-tty" });
    assert.deepEqual(await readSecretValue(fakeToolbox(undefined, ["", "s3"]).box.input, "? "), {
        kind: "secret",
        value: "s3",
    });
});

test("chooseNumber: 範囲の外は聞き直し、表示は 1 から", async () => {
    const t = fakeToolbox(undefined, ["0", "x", "2"]);
    assert.deepEqual(await chooseNumber(t.box.input, t.box.output, "どれ？", ["a", "b"]), { kind: "chosen", index: 1 });
    assert.deepEqual(t.err, ["どれ？", "  1) a", "  2) b"]);
    assert.equal(t.prompts.length, 3);
    assert.deepEqual(await chooseNumber(t.box.input, t.box.output, "どれ？", ["a"]), { kind: "quit" });
    const many = fakeToolbox(undefined, ["10"]);
    const items = Array.from({ length: 10 }, (_, i) => `i${i}`);
    assert.deepEqual(await chooseNumber(many.box.input, many.box.output, "t", items), { kind: "chosen", index: 9 });
});
