'use strict';
// ==============================================================================
// cpu-time.js - node のプロセスが使った CPU 時間（ユーザー＋システム）を、終了時にファイルへ書く（テスト専用）
// ==============================================================================
// 使い方: CPU_TIME_OUT=<ファイル> node --require <このファイル> <スクリプト> [引数...]
//   終了時（process.exitCode・process.exit のどちらでも）に、process.cpuUsage() の合計を、ミリ秒の整数で書く。
//   CPU_TIME_OUT がないときは、何もしない。
// 壁時計（bash の $SECONDS）は、ほかのテストと並べて CPU を取り合うと延びて、「遅くならない」の判定が揺れた（2026-12-02）。
// CPU 時間は、取り合いの影響をほとんど受けず、2 乗時間の退行（数十秒〜）だけを捉えられる。
// tests/test_metasync-js.sh の _sc_cpu が使う。製品のコード（lib/）は変えない。
// ==============================================================================
const fs = require('fs');

const out = process.env.CPU_TIME_OUT;
if (out) {
  process.on('exit', () => {
    const u = process.cpuUsage();
    fs.writeFileSync(out, String(Math.round((u.user + u.system) / 1000)) + '\n');
  });
}
