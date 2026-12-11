// tests/e2e/cleanup-cli.ts - e2e テストで作ったテスト用のものを削除する（GitHub / Salesforce / ローカル）
// tests/e2e/cleanup.sh の移し先（段階 6 の C。doc/stage6-plan.md）。部品は cleanup.ts（一括の掃除）・context.ts（実行の土台）。
// 既定では、削除対象の一覧を表示するだけで、何も削除しない。--yes を付けたときだけ削除する。
//
// 【削除の対象】（名前の形式とオーナーが一致するものだけ。他のものは絶対に消えない）
//   1. GitHub    : {E2E_OWNER}/force-e2e-YYYYMMDD-HHMMSS のリポジトリ
//   2. Salesforce: SF_TOOLS_force_e2e_YYYYMMDD_HHMMSS の外部クライアントアプリ（5 つの構成要素）
//   3. Salesforce: Hello World の Apex クラス SfToolsE2eHello / SfToolsE2eHelloTest（e2e が一度、リリースして削除する。
//                  失敗して組織に残ったときの後始末。この 2 つの名前だけ。他のクラスは絶対に消えない）
//   4. ローカル  : {E2E_HOME_ROOT}/{E2E_OWNER}/e2e-YYYYMMDD-HHMMSS と ~/.sf-jwt/force-e2e-YYYYMMDD-HHMMSS
//                  と、強制終了で残った一時ファイル・フォルダ（TMPDIR の e2e-run.* / e2e-eca-del.* / e2e-sfdx-url.*。
//                  認証 URL を含むことがある。30 分以内のものは、実行中の可能性があるため対象外）
//
// 【使い方】 node tests/e2e/cleanup-cli.ts [--yes [--no-confirm]]
//
// 【オプション】
//   --yes         : 実際に削除する（確認のため、delete と入力させる）
//   --no-confirm  : --yes のときの確認（警告・delete の入力）を省略する（run が使う）
//   -h, --help    : このヘルプを表示する
//
// 【注意】
//   ・Salesforce の一覧・削除のため、認証 URL でテスト用組織にログインし直す（組織の認証が置き換わる）
//   ・リポジトリの削除には、gh に delete_repo の権限が必要: gh auth refresh -h github.com -s delete_repo
//   ・一覧の取得に失敗したときは、数回やり直し、それでも失敗なら「対象なし」とは表示せず、エラーで終わる
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { realToolbox } from "../../src/io/toolbox.ts";
import { cleanupAll } from "./cleanup.ts";
import { fixturePath, loadFixtureEnv, passGuard, realCleanupCtx } from "./context.ts";
import { tierAlias } from "./guards.ts";

const USAGE = "使い方: node tests/e2e/cleanup-cli.ts [--yes [--no-confirm]]   （既定は、一覧の表示のみ）";

export async function main(argv: readonly string[]): Promise<number> {
    const err = (s: string): void => console.error(s);
    let doDelete = false;
    let noConfirm = false;
    for (const a of argv) {
        if (a === "-h" || a === "--help") {
            console.log(USAGE);
            return 0;
        }
        if (a === "--yes") doDelete = true;
        else if (a === "--no-confirm") noConfirm = true;
        else {
            err(`[ERROR] 不明なオプションです: ${a}`);
            return 1;
        }
    }

    const box = realToolbox();
    const file = fixturePath(process.env);
    let mode: string | null = null;
    if (process.platform !== "win32") {
        try {
            mode = (statSync(file).mode & 0o777).toString(8);
        } catch {
            mode = null;
        }
    }
    const loaded = loadFixtureEnv(box, process.env, file, mode);
    if (loaded.error !== null) {
        err(`[ERROR] ${loaded.error}`);
        return 1;
    }
    const guard = await passGuard(box, loaded.env);
    if (!guard.ok) {
        err(`[ERROR] ${guard.reason}`);
        return 1;
    }
    // 子のコマンド（sf・gh）にも、GITHUB_ACTIONS・CI を渡さない
    delete process.env.GITHUB_ACTIONS;
    delete process.env.CI;
    const sf = await box.run("sf", ["--version"], { timeoutMs: 60_000 }).catch(() => null);
    if (sf === null || sf.code !== 0) {
        err("[ERROR] sf の終了コードが 0 ではないため、処理を中断しました（npm 版の Salesforce CLI が前提です）。");
        return 1;
    }
    const ctx = realCleanupCtx(box, guard.env, true);
    let code = 0;
    try {
        err("[HEADER] e2e のテスト用リソースの削除 (cleanup-cli.ts)");
        if (!doDelete) {
            if (!(await cleanupAll(ctx, "list"))) {
                err("[ERROR] 一覧を取得できなかったものがあります。");
                return 1;
            }
            err("[INFO] 一覧の表示のみです。削除するには --yes を付けて実行してください。");
            return 0;
        }
        if (!noConfirm) {
            for (const l of [
                "!!  e2e のテスト用リソースを削除します",
                "    GitHub のリポジトリ・Salesforce のアプリ・ローカルのフォルダが対象です（名前が一致する e2e 用のものだけ）。元に戻せません。",
            ])
                err(l);
            if (!(await cleanupAll(ctx, "list"))) {
                err("[ERROR] 一覧を取得できなかったものがあります。");
                return 1;
            }
            const yes = await box.input.readKey("上の一覧を削除しますか？ [y/N] ");
            if (yes === null || !/^[yY]$/.test(yes.trim())) {
                err("[ERROR] 中断しました。");
                return 1;
            }
            const answer = await box.input.readLine("  確認のため delete と入力してください: ");
            if (answer !== "delete") {
                err("[ERROR] 中断しました。");
                return 1;
            }
        }
        if (!(await cleanupAll(ctx, "delete"))) {
            err("[ERROR] 削除に失敗したものがあります。");
            code = 1;
        } else err("[SUCCESS] 削除が完了しました。");
        return code;
    } finally {
        // 管理用ログインで付けた一時エイリアスは、終了時に外す（認証そのものは残る）
        for (const t of ["main", "staging", "develop"]) {
            const alias = tierAlias(t);
            if (alias !== null) await box.run("sf", ["alias", "unset", alias], { timeoutMs: 60_000 }).catch(() => null); // 後始末のため、エラーは無視
        }
    }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main(process.argv.slice(2)).then(
        (c) => process.exit(c),
        (e) => {
            console.error(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
            process.exit(2);
        },
    );
}
