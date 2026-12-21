// tests/e2e/scenario.ts - e2e のシナリオ方式（実環境の L2。シナリオを 1 つずつ、短く動かす）
// 部品: scenario-core.ts（元に戻す仕組み・状態の記録）・scn-*.ts（シナリオ）・
// run-context.ts（鍵一式・ガード・本物の ctx）。
// run.ts（sft の通し検証）が前回残したテスト用リポジトリを使い、名前で選んだシナリオだけを実行する。通常のテスト（npm test）には含まれない。
//
// 【使い方】
//   node tests/e2e/scenario.ts --list              # シナリオの一覧（実環境に接続しない）
//   node tests/e2e/scenario.ts log-secrets         # 名前で選んで実行する（複数指定可。名前なしは、何も実行しない）
//
// 【処理の流れ】
//   1. 前提の確認  : 鍵一式・gh のログインユーザー（既存のガード）。前回残したテスト用リポジトリ（最新の 1 つ。名前の形式とオーナーが一致するものだけ）が、
//                    GitHub にあること。なければ、run.ts で作るよう案内して終わる（シナリオ側では、リポジトリを、黙って作らない）
//   2. 状態の記録  : 実行の前に、main の SHA・ブランチの一覧・開いている PR の数を記録する
//   3. 実行        : シナリオごとに、確認して、結果（成功 / 失敗 / 実行できない）と所要時間を表示する
//   4. 状態の確認  : 実行のあとに、2 と比べる。差があれば、報告して、後続のシナリオを実行しない
//   5. 結果        : 1 シナリオ = 1 行。失敗があれば、終了コード 1。「実行できない」は、成功に数えない
//
// 【安全】
//   ・既存の安全ガード（テスト用リポジトリの名前の形式・オーナーの一致）を、必ず通す。削除の経路は、持たない
//   ・書き込みを行うシナリオは、冒頭の警告に、書き込む内容を明記する。書き込んだものは、終了時（中断・異常終了を含む）に、必ず元に戻す
//   ・秘密の値は、表示しない（見つかった「種類」だけを表示する）
//
// 【オプション】
//   --list        : シナリオの一覧を表示して終わる
//   -y, --yes     : 開始の確認を省略する
//   --repo NAME   : 対象のリポジトリを指定する（force-e2e-日時）。省略すると、run.ts が前回残した最新のもの
//   -h, --help    : このヘルプを表示する
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { realToolbox } from "../../src/io/toolbox.ts";
import { E2eRepo } from "./github.ts";
import { isTargetRepo } from "./guards.ts";
import { RepoState } from "./repo-state.ts";
import { findLatestProject } from "./report.ts";
import { checkSf, loadGuardedEnv, makeRunCtx } from "./run-context.ts";
import { Checker, formatElapsed, onTermination, settled } from "./run-core.ts";
import { projectInfo } from "./run-project.ts";
import { Restorer, repoSnapshot, type Scenario, type ScnEnv, snapshotDiff } from "./scenario-core.ts";
import { ADMIN_SCENARIOS } from "./scn-admin.ts";
import { GITHUB_SCENARIOS } from "./scn-github.ts";
import { ONEWAY_SCENARIOS } from "./scn-oneway.ts";
import { ORG_SCENARIOS } from "./scn-org.ts";
import { TIER_SCENARIOS } from "./scn-tier.ts";
import { UPDATE_SCENARIOS } from "./scn-update.ts";

/** シナリオの一覧（実行の順番どおり）。tier-switch は段階を変えるため、最後 */
export const SCENARIOS: readonly Scenario[] = [
    GITHUB_SCENARIOS[0] as Scenario,
    GITHUB_SCENARIOS[1] as Scenario,
    ORG_SCENARIOS[0] as Scenario,
    ...ADMIN_SCENARIOS,
    ORG_SCENARIOS[1] as Scenario,
    ORG_SCENARIOS[3] as Scenario,
    ORG_SCENARIOS[2] as Scenario,
    ...ONEWAY_SCENARIOS,
    GITHUB_SCENARIOS[2] as Scenario,
    ...UPDATE_SCENARIOS,
    ...TIER_SCENARIOS,
];

const USAGE =
    "使い方: node tests/e2e/scenario.ts [--list] [-y] [--repo force-e2e-日時] <シナリオ名>...（詳細は、ファイル冒頭のコメント）";

export type ScnArgs =
    | { kind: "run"; names: string[]; yes: boolean; repo: string }
    | { kind: "list" }
    | { kind: "help" }
    | { kind: "error"; message: string };

/** コマンドラインの解釈 */
export function parseScenarioArgs(
    argv: readonly string[],
    known: readonly string[] = SCENARIOS.map((s) => s.name),
): ScnArgs {
    const names: string[] = [];
    let yes = false;
    let list = false;
    let repo = "";
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i] as string;
        if (a === "-h" || a === "--help") return { kind: "help" };
        if (a === "--list") list = true;
        else if (a === "-y" || a === "--yes") yes = true;
        else if (a === "--repo") {
            const v = argv[++i];
            if (v === undefined || v === "" || v.startsWith("-"))
                return { kind: "error", message: "--repo には、リポジトリ名（force-e2e-日時）を指定してください。" };
            repo = v;
        } else if (a.startsWith("-")) return { kind: "error", message: `不明なオプションです: ${a}` };
        else if (!known.includes(a))
            return { kind: "error", message: `不明なシナリオです: ${a}（--list で一覧を表示できます）` };
        else names.push(a);
    }
    return list ? { kind: "list" } : { kind: "run", names, yes, repo };
}

const listLines = (): string[] => SCENARIOS.map((s) => `  ${s.name.padEnd(14)} ${s.desc}`);

export async function main(argv: readonly string[]): Promise<number> {
    const err = (s: string): void => console.error(s);
    const parsed = parseScenarioArgs(argv);
    if (parsed.kind === "help") {
        console.log(USAGE);
        return 0;
    }
    if (parsed.kind === "error") {
        err(`[ERROR] ${parsed.message}`);
        return 1;
    }
    if (parsed.kind === "list") {
        console.log("シナリオ（run.ts が前回残したテスト用リポジトリに対して、実行します）:");
        for (const l of listLines()) console.log(l);
        return 0;
    }
    if (parsed.names.length === 0) {
        console.log("シナリオ名を指定してください（何も実行していません）。一覧:");
        for (const l of listLines()) console.log(l);
        return 0;
    }

    const box = realToolbox();
    const guarded = await loadGuardedEnv(box);
    if (!guarded.ok) {
        err(`[ERROR] ${guarded.reason}`);
        return 1;
    }
    const env = guarded.env;
    const sfProblem = await checkSf(box);
    if (sfProblem !== null) {
        err(`[ERROR] ${sfProblem}`);
        return 1;
    }
    const rc = makeRunCtx(box, env);
    const log = (l: string, t: string): void => err(`[${l}] ${t}`);
    const restore = new Restorer(log);
    let fails = 0;
    // Ctrl-C・キャンセルでも、書き込んだものを元に戻す（戻す処理は、書き込む前に登録してある）
    const stopWatching = onTermination(async () => {
        await settled();
        await restore.runAll();
        rc.removeDir(rc.tmp);
    }, log);
    try {
        err(`[HEADER] e2e のシナリオを開始します (scenario.ts): ${parsed.names.join(" ")}`);
        let project: string;
        if (parsed.repo !== "") {
            if (!isTargetRepo(parsed.repo))
                throw new Error(
                    `--repo に指定できるのは、テスト用のリポジトリ名（force-e2e-YYYYMMDD-HHMMSS）だけです: ${parsed.repo}`,
                );
            project = parsed.repo.replace(/^force-/, "");
        } else {
            const latest = findLatestProject(rc.fs.listDir(`${env.E2E_HOME_ROOT ?? ""}/${env.E2E_OWNER ?? ""}`));
            if (latest === null)
                throw new Error(
                    `シナリオを実行できるテスト用の作業フォルダがありません（${env.E2E_HOME_ROOT ?? ""}/${env.E2E_OWNER ?? ""}/e2e-日時）。先に、node tests/e2e/run.ts --no-add-tier で、テスト用リポジトリを作ってください。`,
                );
            project = latest;
        }
        const info = projectInfo(env, false, project);
        const repo = new E2eRepo(rc.box, true, info.repoFull);
        const state = new RepoState(repo.gh);
        if ((await repo.gh.gh(["repo", "view", info.repoFull, "--json", "name"])) === null)
            throw new Error(
                `テスト用のリポジトリが GitHub にありません: ${info.repoFull}（先に、node tests/e2e/run.ts --no-add-tier で作ってください）`,
            );

        const selected = parsed.names.map((n) => SCENARIOS.find((s) => s.name === n) as Scenario);
        if (!parsed.yes) {
            const writes = selected.filter((s) => s.writes !== "").map((s) => `    書き込み（${s.name}）: ${s.writes}`);
            err(
                "[WARNING] !!  実際の GitHub に、書き込みます".replace(
                    "書き込みます",
                    writes.length > 0 ? "書き込みます" : "を操作します（読み取りのみ）",
                ),
            );
            err(`    対象: ${info.repoFull}（テスト用。名前の形式・オーナーを確認済み）`);
            for (const w of writes) err(w);
            if (writes.length > 0) err("    終了時（中断を含む）に、必ず元に戻します");
            if (!(await rc.askYn("続行しますか？"))) throw new Error("中断しました。");
        }

        const results: { name: string; status: string; sec: number }[] = [];
        let before = await repoSnapshot(repo, state);
        if (before === null)
            throw new Error("リポジトリの状態を記録できません（GitHub に接続できないか、権限がありません）。");
        const startAll = Date.now();
        for (const scn of selected) {
            const t0 = Date.now();
            err(`[HEADER] シナリオ: ${scn.name}`);
            const chk = new Checker(log);
            const allowMainCommits = { value: false };
            const env2: ScnEnv = { rc, repo, state, info, chk, restore, allowMainCommits };
            let skip: string | null = null;
            try {
                skip = await scn.run(env2);
            } catch (e) {
                log("ERROR", `  シナリオが、例外で止まりました: ${e instanceof Error ? e.message : String(e)}`);
                chk.fail++;
            }
            // 元に戻す（このシナリオが書き込んだもの）。戻せなければ、失敗
            if (!(await restore.runAll())) chk.fail++;
            const status = chk.fail > 0 ? "失敗" : skip !== null ? "実行できない" : "成功";
            if (skip !== null) log("WARNING", `  実行できない: ${skip}`);
            results.push({ name: scn.name, status, sec: Math.round((Date.now() - t0) / 1000) });
            if (chk.fail > 0) fails++;
            // 状態の確認: 実行の前と、同じこと（差があれば、報告して、後続のシナリオを実行しない）
            const after = await repoSnapshot(repo, state);
            if (before !== null && after !== null) {
                const diffs = snapshotDiff(before, after, allowMainCommits.value);
                if (diffs.length > 0) {
                    log("ERROR", `  ${scn.name}: 実行の前後で、リポジトリの状態が変わりました: ${diffs.join(" / ")}`);
                    fails++;
                    log("ERROR", "  後続のシナリオは、実行しません。");
                    break;
                }
                before = after;
            }
        }
        err("");
        err("[HEADER] 結果");
        for (const r of results) err(`[INFO]   ${r.name.padEnd(14)} ${r.status}（${r.sec} 秒）`);
        err(`[INFO]   経過時間: ${formatElapsed(Date.now() - startAll)}`);
        if (results.some((r) => r.status === "実行できない"))
            err("[WARNING]   「実行できない」は、成功に数えていません。");
    } catch (e) {
        err(`[ERROR] ${e instanceof Error ? e.message : String(e)}`);
        fails++;
    } finally {
        stopWatching();
        if (!(await restore.runAll())) {
            err("[ERROR] 元に戻せなかったものがあります。上の表示を確認してください。");
            fails++;
        }
        try {
            rc.removeDir(rc.tmp);
        } catch {
            // 一時フォルダの後始末の失敗は、結果に影響させない
        }
    }
    if (fails === 0) {
        err("[SUCCESS] e2e のシナリオ: すべて成功しました。");
        return 0;
    }
    err("[ERROR] e2e のシナリオ: 失敗・実行できないものがあります。");
    return 1;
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
