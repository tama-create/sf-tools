// 実機の端末で、キー入力を確かめる手動の確認（doc/design/rebuild-design.md 6.2・15 章の 2）。自動のテストには入れない。
// 使い方（sf-tools のフォルダで）: node tests/ts/manual/key-check.ts
//   案内の順にキーを押す。本物の src/io/keys.ts を使う。最後に「結果:」の行が出る
import { CTRL_C, terminalInput } from "../../../src/io/keys.ts";

const esc = String.fromCharCode(27);
const steps: [string, string][] = [
    ["y", "y"],
    ["Enter", "\r"],
    ["Esc", esc],
    ["上の矢印（↑）", `${esc}[A`],
    ["数字の 3", "3"],
    ["Ctrl+C（終了しないで、次の行に進めば正しい）", CTRL_C],
];

const input = terminalInput();
console.log(`端末か（isTTY）: ${process.stdin.isTTY === true} / OS: ${process.platform} / Node: ${process.version}`);
if (!process.stdin.isTTY) console.log("端末ではないので、打って Enter の形で読みます（この場合、下の NG は当然です）");
const failed: string[] = [];
for (const [name, expected] of steps) {
    const key = await input.readKey(`「${name}」を押してください: `);
    const shown = key === null ? "入力の終わり" : Buffer.from(key, "utf8").toString("hex");
    const ok = key === expected;
    if (!ok) failed.push(name);
    console.log(`  ${ok ? "OK" : "NG"}（届いた値: ${shown}）`);
}
console.log(failed.length === 0 ? `結果: ${steps.length} 個すべて OK` : `結果: NG ${failed.join("・")}`);
