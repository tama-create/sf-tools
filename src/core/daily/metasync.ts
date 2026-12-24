/**
 * sft metasync: 組織のメタデータを、main ブランチへ同期する（設計と考え方は doc/design/sf-metasync-redesign.md。実際の動きの正本は、このコメントとコード）。
 * 計画・反映・検知・指紋・秘密の検査の本体は、すでに Node の lib/metasync.js（そのまま引き継ぐ）。ここは、順序・Git・確認・終了コードを受け持つ。
 * 外との出入りは、道具の箱（git・sf・gh・curl・node・ファイル）と、渡された部品（一時フォルダ・確認・設定の場所）だけを通す。
 *
 * 本体（このファイル）は、段階を順に呼ぶだけ。段階ごとの中身は、次のファイルにある:
 *   metasync-context.ts（共有する状態・道具・後始末）／ metasync-source.ts（引数・接続先・公開範囲・main への切り替え・一時プロジェクト）／
 *   metasync-detect.ts（変更の検知・一覧の指紋・取得を省く判断）／ metasync-retrieve.ts（取得・追加の取得）／
 *   metasync-plan.ts（計画・指紋の影の比較・秘密情報の検査）／ metasync-sync.ts（反映・コミット・push）
 * 終了コード: 0 = 同期した・変更がなかった・--dry-run の計画を表示した（保留があっても 0）／
 *   1 = 中断（追加の取得が on なのに、その表がないときも、計画を作らずに止まる）／
 *   3 = 同期したが、削除の保留（S2・S3・S4）か、除外の設定でコミットに入らないファイルがある（除外を確かめられないときも 3）／
 *   4 = 秘密の検査が on で、疑いがある（または検査そのものが失敗した）ため止めた。既定は on。shadow にすると、警告と Slack の通知だけで、止めない／
 *   5 = 公開リポジトリ（または確認できない）で止めた
 *
 * @packageDocumentation
 */
import { EXIT } from "../shared/exit-codes.ts";
import { isRealGithubActions } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { cleanup, createContext, inWork, type MetasyncDeps, Stop } from "./metasync-context.ts";
import { runDetection, shouldSkipRetrieve } from "./metasync-detect.ts";
import { buildPlan, secretScan } from "./metasync-plan.ts";
import { retrieveExtra, retrieveMetadata } from "./metasync-retrieve.ts";
import {
    checkVisibility,
    confirmAdmin,
    parseArgs,
    prepareWorkDir,
    readOriginalBranch,
    readTypes,
    resolveTargetOrg,
    switchToMainAndUpdate,
} from "./metasync-source.ts";
import { applyPlan, commitAndPush } from "./metasync-sync.ts";

export { METASYNC_EXIT, type MetasyncDeps } from "./metasync-context.ts";
export { findUsernameByOrgId } from "./metasync-source.ts";

/** sft metasync の本体。組織のメタデータを main へ同期する。終了コードを返す */
export async function runMetasync(args: readonly string[], box: Toolbox, deps: MetasyncDeps): Promise<number> {
    // 本物の Actions だけ、管理者向けの警告・確認を省く（GITHUB_ACTIONS=true だけでは外れない。org.ts の isRealGithubActions）
    const c = createContext(box, deps, isRealGithubActions(box));
    try {
        c.log("HEADER", "メタデータ同期（Salesforce -> Git）を開始します (sft metasync)");
        parseArgs(c, args);
        await confirmAdmin(c);
        const version = await box.run("sf", ["--version"]).catch(() => null);
        if (version === null || version.code !== 0)
            throw new Stop(EXIT.failure, "sf（Salesforce CLI）を動かせません。npm 版の sf が必要です。");

        await resolveTargetOrg(c);
        await readOriginalBranch(c);
        const types = readTypes(c);
        // 公開リポジトリでは実行しない（取得の前。切り替えなし）
        await checkVisibility(c);
        await switchToMainAndUpdate(c);
        await prepareWorkDir(c);

        const detected = await runDetection(c);
        if (await shouldSkipRetrieve(c, detected)) return EXIT.ok;

        const retrieveJson = await retrieveMetadata(c, types);
        const extra = await retrieveExtra(c);
        const plan = await buildPlan(c, retrieveJson, extra, detected);
        if (c.modes.scan !== "off") await secretScan(c, c.modes.scan, plan.planFile, inWork(c, "scan.report.tsv"));

        if (c.opts.dryRun) {
            c.log(
                "SUCCESS",
                "完了: --dry-run のため、計画の表示までで終了します（反映・コミット・push はしていません。main への切り替えと取り込みは行いました）。",
            );
            return EXIT.ok;
        }
        if (!c.isActions && plan.planChanges > 0)
            await c.ask("上記の計画を main に反映して、コミット&プッシュします。よろしいですか？");

        await applyPlan(c, plan, detected);
        return await commitAndPush(c, plan);
    } catch (e) {
        if (e instanceof Stop) {
            if (e.message !== "") c.log("ERROR", e.message);
            return e.code;
        }
        throw e;
    } finally {
        await cleanup(c);
    }
}
