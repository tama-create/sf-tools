// Windows 用: sft（node）は、拡張子のない bash の差し替え（code・sf）を起動できない。
// run.sh が、npm の起動ファイルと同じ形の <名前>.cmd と、このファイルの写し（shim-<名前>.js）を置く。
// ここでは、同じフォルダの bash の差し替え <名前> を、引数・標準入出力・終了コードそのままで動かす
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const name = path.basename(__filename).replace(/^shim-/, "").replace(/\.js$/, "");
const r = spawnSync("bash", [path.join(__dirname, name), ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
