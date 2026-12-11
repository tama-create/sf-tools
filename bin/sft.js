#!/usr/bin/env node
// sft の入口（素の JavaScript。package.json の bin が指す。場所と中身は凍結する: doc/design/rebuild-design.md 4.7）
//   1. Node の版を確かめる（24 未満なら、事実だけを出して止まる）
//   2. 組み立てた dist/launch.js の launch() を呼び、戻り値を終了コードにする
//      （プロジェクトの中の版への受け渡しは、launch の中でする。約束は src/launch.ts の冒頭）
// 古い Node でも 1 の表示まで届くように、静的な import は書かない
// （この形の await が読めない 14.8 より前の Node では、構文の誤りになる。await は受け渡しの約束に必要）
const major = Number(process.versions.node.split(".")[0]);
if (major < 24) {
    console.error(`[ERROR] Node ${process.versions.node} では動きません（24 以上が要ります）`);
    process.exitCode = 1;
} else {
    const { realpathSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const { launch } = await import(new URL("../dist/launch.js", import.meta.url).href);
    process.exitCode = await launch({
        argv: process.argv.slice(2),
        selfEntry: realpathSync(fileURLToPath(import.meta.url)),
        cwd: process.cwd(),
        env: process.env,
    });
}
