#!/usr/bin/env node
// sft の入口（素の JavaScript。package.json の bin が指す。場所は凍結する: doc/rebuild-design.md 4.7）
//   1. Node の版を確かめる（24 未満なら、事実だけを出して止まる）
//   2. 組み立てた dist/cli.js の main(argv) を呼び、戻り値を終了コードにする
// 古い Node でも 1 の表示まで届くように、静的な import は書かない。
// プロジェクトの中の版への受け渡し（4.2）は、段階 0 の 4 回目で足す
const major = Number(process.versions.node.split(".")[0]);
if (major < 24) {
  console.error(`[ERROR] Node ${process.versions.node} では動きません（24 以上が要ります）`);
  process.exitCode = 1;
} else {
  const { main } = await import(new URL("../dist/cli.js", import.meta.url).href);
  process.exitCode = await main(process.argv.slice(2));
}
