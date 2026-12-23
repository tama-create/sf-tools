/**
 * sft metasync の計画の段階: 取得した内容と手元の差から、反映の計画（追加・変更・削除・削除の保留）を作り、
 * 指紋の影の比較と、秘密情報の検査まで行う。
 *
 * @packageDocumentation
 */
import { EXIT } from "../shared/exit-codes.ts";
import {
    COMMIT_SUBJECT_PREFIX,
    type Ctx,
    extraTablePath,
    inWork,
    METADATA_CONFIG,
    METASYNC_EXIT,
    type Mode,
    Stop,
} from "./metasync-context.ts";
import type { DetectResult } from "./metasync-detect.ts";
import type { ExtraResult } from "./metasync-retrieve.ts";

/** 計画の結果 */
export type PlanResult = {
    /** 計画の場所（plan.tsv） */
    planFile: string;
    /** 計画の作成の終了コード（0 または METASYNC_EXIT.held = 削除の保留あり） */
    planRc: number;
    /** 追加・変更・削除・削除の保留の件数の文（コミットの本文にも使う） */
    planCounts: string;
    /** 追加・変更・削除の合計 */
    planChanges: number;
};

/** 直近のマージされたファイルの一覧（S5 用）を書く。取れなければ止める（空の一覧にすると、削除の守りが黙って効かなくなる） */
async function writeRecentFiles(c: Ctx, recentFiles: string): Promise<void> {
    const recent = await c
        .git(
            "log",
            "--first-parent",
            "-m",
            "--since=24 hours ago",
            "--invert-grep",
            `--grep=^${COMMIT_SUBJECT_PREFIX}`,
            "--name-only",
            "--format=",
            "HEAD",
            "--",
            c.pkgPath,
        )
        .catch(() => null);
    if (recent === null || recent.code !== 0)
        throw new Stop(EXIT.failure, "直近の変更の一覧を取れないため、計画を作りません。");
    c.box.files.writeText(recentFiles, recent.stdout);
}

/** 計画を作り、件数を報告する。検知の見逃し・指紋の影の比較も、ここで報告する */
export async function buildPlan(
    c: Ctx,
    retrieveJson: string,
    extra: ExtraResult,
    d: DetectResult,
): Promise<PlanResult> {
    const { box, log, modes } = c;
    const planFile = inWork(c, "plan.tsv");
    const recentFiles = inWork(c, "recent.txt");
    await writeRecentFiles(c, recentFiles);

    const dirsTable = `${c.deps.configDir}/metadata-dirs.txt`;
    const planArgs = [
        "--repo",
        ".",
        "--fetched",
        c.workDir,
        "--types-file",
        METADATA_CONFIG,
        "--dirs-table",
        dirsTable,
        "--out",
        planFile,
        "--recent-files",
        recentFiles,
        "--retrieve-json",
        retrieveJson,
    ];
    if (c.opts.allowMass) planArgs.push("--allow-mass-delete");
    const extraTable = extraTablePath(c);
    if (modes.extra === "on" && !box.files.exists(extraTable)) {
        throw new Stop(
            EXIT.failure,
            `追加の取得の表が見つかりません（${extraTable}）。標準オブジェクトの部品を守れないため、計画を作りません（SF-TOOLS の更新を確認してください）。`,
        );
    }
    if (box.files.exists(extraTable)) {
        if (modes.extra === "on") {
            planArgs.push("--extra-config", extraTable, "--extra-state", extra.state);
            if (extra.json !== "") planArgs.push("--extra-json", extra.json);
            if (extra.state === "ok" && box.files.exists(extra.manifest))
                planArgs.push("--extra-manifest", extra.manifest);
        } else planArgs.push("--extra-config", extraTable, "--extra-state", "off");
    }
    const planned = await c.node("plan", planArgs);
    c.logNode(planned.stdout);
    if (planned.code !== 0 && planned.code !== METASYNC_EXIT.held)
        throw new Stop(EXIT.failure, "計画の作成に失敗しました。");
    const planRc = planned.code;
    const rows = box.files
        .readText(planFile)
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => l.split("\t"));
    const count = (k: string): number => rows.filter((r) => r[0] === k).length;
    const planCounts = `追加 ${count("A")} 件 / 変更 ${count("M")} 件 / 削除 ${count("D")} 件 / 削除の保留 ${count("H")} 件`;
    const planChanges = count("A") + count("M") + count("D");
    log("SUCCESS", `計画の作成完了（${planCounts}）`);
    if (d.detectRc === 0 && planChanges > 0) {
        log(
            "WARNING",
            `検知は「変更なし」でしたが、実際は ${planChanges} 件の変更がありました（区分 C の種類の変更を含む）。先頭 10 件:`,
        );
        for (const r of rows.filter((x) => x[0] === "A" || x[0] === "M" || x[0] === "D").slice(0, 10))
            log("WARNING", `  ${r[0]} ${r[1]}`);
    }
    if (modes.fp !== "off" && d.fpRc >= 0 && d.fpReport !== "" && box.files.exists(d.fpReport)) {
        const cmp = await c.node("fpcompare", [
            "--report",
            d.fpReport,
            "--plan",
            planFile,
            "--fp-config",
            `${c.deps.configDir}/metasync-fingerprint.txt`,
            "--dirs-table",
            dirsTable,
        ]);
        if (cmp.code !== 0) log("WARNING", "指紋の影の比較に失敗しました（同期には影響しません）。");
        if (cmp.stdout !== "") c.logNode(cmp.stdout);
    }
    return { planFile, planRc, planCounts, planChanges };
}

/** 秘密情報の検査。疑いがあれば（on のとき）、何もコミットせずに止める */
export async function secretScan(c: Ctx, mode: Mode, plan: string, report: string): Promise<void> {
    const { box, log } = c;
    const repoFull = c.repoFull;
    const allow = "./sf-tools/config/metasync-secret-allow.txt";
    const a = ["--plan", plan, "--repo", ".", "--fetched", c.workDir, "--out-report", report];
    if (box.files.exists(allow)) a.push("--allow", allow);
    const r = await c.node("scan", a);
    c.logNode(r.stdout);
    if (r.code === 0) return;
    if (r.code !== 10) {
        if (mode === "on") {
            log(
                "ERROR",
                `秘密情報の検査に失敗しました（終了コード ${r.code}）。検査していない内容はコミットしないため、何もコミット・push せずに止めます。`,
            );
            if (!c.opts.dryRun) {
                await c.notifySlack(
                    `:rotating_light: [metasync] 秘密情報の検査に失敗したため、同期を止めました: ${repoFull || "不明"}`,
                    "理由: 検査そのものが失敗しました（許可の一覧 sf-tools/config/metasync-secret-allow.txt の書式の誤りなど）。コミット・push は行っていません。",
                    "確認: 実行のログを見て、原因を直してください。",
                );
            }
            throw new Stop(METASYNC_EXIT.secret, "");
        }
        log("WARNING", `秘密情報の検査に失敗しました（終了コード ${r.code}）。shadow のため、止めません。`);
        if (!c.opts.dryRun)
            await c.notifySlack(
                `:warning: [metasync] 秘密情報の検査に失敗しました（shadow のため、同期は止めていません）: ${repoFull || "不明"}`,
                "確認: 実行のログを見て、原因（許可の一覧 sf-tools/config/metasync-secret-allow.txt の書式の誤りなど）を直してください。",
            );
        return;
    }
    if (mode === "shadow") {
        log(
            "WARNING",
            `秘密の疑いがあります（shadow のため、止めません）。誤検知なら ${allow} に「規則 パス [キー]」を足し（パスに空白があるときは * で書く）、本物なら組織側で取り除いてください（規則が scan-error のものは、検査できなかったファイル。上の行の案内を参照）。`,
        );
        if (!c.opts.dryRun)
            await c.notifySlack(
                `:warning: [metasync] 秘密の疑いがあります（shadow のため、同期は止めていません）: ${repoFull || "不明"}`,
                "確認: 実行のログを見て、本物なら組織側で取り除き、リポジトリの履歴も確かめてください。誤検知なら sf-tools/config/metasync-secret-allow.txt に足してください。",
            );
        return;
    }
    log(
        "ERROR",
        `秘密の疑いがあるため、何もコミット・push せずに止めます。本物なら組織側で取り除き、誤検知なら ${allow} に「規則 パス [キー]」を足し（パスに空白があるときは * で書く）てください（値は表示しません。規則が scan-error のものは、検査できなかったファイル。上の行の案内を参照）。`,
    );
    if (!c.opts.dryRun) {
        const lines = (box.files.exists(report) ? box.files.readText(report) : "")
            .split("\n")
            .map((l) => l.split("\t"))
            .filter((cols) => (cols[0] ?? "") !== "")
            .slice(0, 10)
            .map((cols) => `・${cols[0]}  ${cols[1] ?? ""}${cols[3] ? `（${cols[3]}）` : ""}`);
        await c.notifySlack(
            `:rotating_light: [metasync] 秘密の疑いのため、同期を止めました: ${repoFull || "不明"}`,
            "理由: 組織から取得した内容に、秘密情報の疑いがあります（コミット・push は行っていません）。",
            ...lines,
            "確認: 本物なら組織側で取り除く。誤検知なら sf-tools/config/metasync-secret-allow.txt に「規則 パス [キー]」を足す（パスの空白は * で書く）。規則が scan-error のものは、検査できなかった規則（キー）があるファイルで、中身を確かめ、問題なければ「scan-error パス キー」を足す。",
        );
    }
    throw new Stop(METASYNC_EXIT.secret, "");
}
