/**
 * sft metasync: 組織のメタデータを、main ブランチへ同期する（シェル版の bin/sf-metasync.sh と phases/metasync/ の移し先。
 * doc/design/rebuild-design.md 11.2 の段階 2。仕様の正本は doc/design/sf-metasync-redesign.md）。
 * 計画・反映・検知・指紋・秘密の検査の本体は、すでに Node の lib/metasync.js（そのまま引き継ぐ）。ここは、順序・Git・確認・終了コードを受け持つ。
 * 外との出入りは、道具の箱（git・sf・gh・curl・node・ファイル）と、渡された部品（一時フォルダ・確認・設定の場所）だけを通す。
 * 終了コード: 0 = 同期した・変更がなかった／ 1 = 中断／ 3 = 同期したが、削除の保留（S2・S3・S4）がある／
 *   4 = 秘密の疑いで止めた／ 5 = 公開リポジトリ（または確認できない）で止めた
 *
 * @packageDocumentation
 */
import { EXIT } from "../shared/exit-codes.ts";
import { maskSecrets } from "../shared/mask.ts";
import { isRealGithubActions } from "../shared/org.ts";
import { originRepo } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** metasync 固有の終了コード（予約名の組織・秘密の検出・公開リポジトリ） */
export const METASYNC_EXIT = { reserved: 3, secret: 4, publicRepo: 5 } as const;

/** metasync が使う部品（一時フォルダの作成と削除・確認・lib/metasync.js と config/ の場所など） */
export type MetasyncDeps = {
    /** 一時フォルダを作って、その場所を返す */
    makeTempDir: () => string;
    /** 一時フォルダを消す（なくてもよい） */
    removeDir: (path: string) => void;
    /** [Y/N/q] の確認。yes のときだけ進む */
    confirm: (question: string) => Promise<"yes" | "no" | "quit" | "interrupted">;
    /** lib/metasync.js の場所 */
    metasyncJs: string;
    /** sf-tools の config/ の場所（metadata-dirs.txt・metasync-*.txt） */
    configDir: string;
    /** 今日の日付（yyyy-MM-dd。コミットの件名に使う） */
    today: () => string;
};

type Mode = "off" | "shadow" | "on";

/** 止める（シェル版の die・exit に当たる）。いちばん外で受けて、後始末のあとに、終了コードにする */
class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

const COMMIT_SUBJECT_PREFIX = "定期更新: Salesforce変更の自動反映";
const TRANSIENT =
    /MetadataTransferError|UNKNOWN_EXCEPTION|ERROR_HTTP_404|ECONNRESET|ETIMEDOUT|socket hang up|fetch failed|503|Service Unavailable/;
const STATE_FILE = "sf-tools/metasync/state.json";
const FP_STATE_FILE = "sf-tools/metasync/fingerprint.json";
const METADATA_CONFIG = "./sf-tools/config/metadata.txt";

function readMode(box: Toolbox, name: string, fallback: Mode, allowed: readonly Mode[]): Mode {
    const v = (box.env(name) || fallback) as Mode;
    if (!allowed.includes(v))
        throw new Stop(EXIT.failure, `${name} は ${allowed.join(" / ")} のどれかにしてください: ${v}`);
    return v;
}

/** Slack の本文として安全にする（制御文字の除去（改行・タブ以外）・Slack の特殊文字 & < > の置き換え） */
function slackSafe(text: string): string {
    const kept = [...text].filter((c) => {
        const n = c.charCodeAt(0);
        return n >= 0x20 || n === 0x0a || n === 0x09;
    });
    return kept
        .join("")
        .replace(/\r/g, "")
        .replace(/\t/g, " ")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

/** sft metasync の本体。組織のメタデータを main へ同期する。終了コードを返す */
export async function runMetasync(args: readonly string[], box: Toolbox, deps: MetasyncDeps): Promise<number> {
    const log = (level: string, text: string) => box.output.err(`[${level}] ${text}`);
    // 本物の Actions だけ、管理者向けの警告・確認を省く（GITHUB_ACTIONS=true だけでは外れない。org.ts の isRealGithubActions）
    const isActions = isRealGithubActions(box);
    let dryRun = false;
    let assumeYes = false;
    let allowMass = false;
    let full = false;
    let jsonEcho = false;
    let applied = false;
    let committed = false;
    let stashUsed = false;
    let stateWritten = false;
    let fpWritten = false;
    let workDir = "";
    let pkgPath = "";
    let originalBranch = "";

    const git = (...a: string[]) => box.run("git", a);
    const gitOk = async (...a: string[]): Promise<boolean> => (await git(...a).catch(() => null))?.code === 0;
    const must = async (text: string, ...a: string[]): Promise<string> => {
        const r = await git(...a).catch(() => null);
        if (r === null || r.code !== 0) throw new Stop(EXIT.failure, text);
        return r.stdout;
    };
    /** Node の部品（lib/metasync.js）を動かす。出力は、1 行ずつ、画面に出す（先頭の [WARNING]・[ERROR] は、そのレベルで） */
    const node = async (sub: string, a: string[]): Promise<{ code: number; stdout: string; only: string }> => {
        const r = await box.run(box.env("SF_METASYNC_NODE") || "node", [deps.metasyncJs, sub, ...a]);
        return { code: r.code, stdout: r.output, only: r.stdout }; // only は標準出力だけ（値を受け取るときは、標準エラーを混ぜない）
    };
    const logNode = (text: string): void => {
        for (const line of text.split("\n")) {
            if (line === "") continue;
            if (line.startsWith("[WARNING] ")) log("WARNING", line.slice(10));
            else if (line.startsWith("[ERROR] ")) log("ERROR", line.slice(8));
            else log("INFO", line);
        }
    };

    /** Slack に通知する。失敗は WARNING にとどめる（止める判断は、すでに済んでいる）。トークンは、引数に出さず、標準入力の設定で渡す */
    const notifySlack = async (headline: string, ...lines: string[]): Promise<void> => {
        const token = box.env("SLACK_BOT_TOKEN") ?? "";
        const channel = (box.env("SLACK_CHANNEL_ID") ?? "").replace(/["\\]/g, "");
        if (token === "" || channel === "") {
            log("WARNING", "Slack に通知できません（SLACK_BOT_TOKEN・SLACK_CHANNEL_ID が未設定です）。");
            return;
        }
        let text = [headline, ...lines].join("\n");
        const runId = box.env("GITHUB_RUN_ID");
        const repo = box.env("GITHUB_REPOSITORY");
        if (runId && repo)
            text += `\n実行: ${box.env("GITHUB_SERVER_URL") || "https://github.com"}/${repo}/actions/runs/${runId}`;
        const r = await box
            .run(
                "curl",
                [
                    "-sS",
                    "--max-time",
                    "20",
                    "-K",
                    "-",
                    "-X",
                    "POST",
                    "https://slack.com/api/chat.postMessage",
                    "-H",
                    "Content-Type: application/json; charset=utf-8",
                    "--data",
                    JSON.stringify({ channel, text: slackSafe(text) }),
                ],
                { input: `header = "Authorization: Bearer ${token}"\n` },
            )
            .catch(() => null);
        const resp = r?.stdout ?? "";
        if (resp.includes('"ok":true')) {
            log("INFO", "Slack に通知しました。");
            return;
        }
        const err = /"error":"([^"]*)"/.exec(resp)?.[1];
        if (err !== undefined)
            log(
                "WARNING",
                `Slack への通知に失敗しました（${err.slice(0, 60)}）。SLACK_BOT_TOKEN・SLACK_CHANNEL_ID を確認してください。`,
            );
        else
            log(
                "WARNING",
                `Slack への通知に失敗しました（接続または応答の異常。curl の終了: ${r !== null && r.code === 0 ? "正常" : "失敗"}）。`,
            );
    };

    const ask = async (question: string): Promise<void> => {
        if ((await deps.confirm(question)) !== "yes") throw new Stop(EXIT.failure, "中断しました。");
    };

    const cleanup = async (): Promise<void> => {
        if (applied && !committed && pkgPath !== "") {
            await git("reset", "-q", "HEAD", "--", pkgPath).catch(() => null);
            await git("checkout", "HEAD", "--", pkgPath).catch(() => null);
            await git("clean", "-fdq", "--", pkgPath).catch(() => null);
        }
        for (const [written, file] of [
            [stateWritten, STATE_FILE],
            [fpWritten, FP_STATE_FILE],
        ] as const) {
            if (!written || committed) continue;
            await git("reset", "-q", "HEAD", "--", file).catch(() => null);
            const back = await git("checkout", "HEAD", "--", file).catch(() => null);
            if (back === null || back.code !== 0) box.files.removeFile(file);
        }
        let backOnOriginal = true;
        if (originalBranch !== "") {
            const back = await git("checkout", originalBranch).catch(() => null);
            if (back === null || back.code !== 0) {
                backOnOriginal = false;
                log("WARNING", `元のブランチ ${originalBranch} に戻せませんでした。手元の変更は、退避したままです。`);
            }
        }
        if (stashUsed) {
            // 元のブランチに戻れなかったときは、別のブランチへ適用しない
            const popped = backOnOriginal ? await git("stash", "pop").catch(() => null) : null;
            if (popped === null || popped.code !== 0)
                log(
                    "WARNING",
                    "退避した変更を戻せませんでした。git stash list に残っています（手で git stash pop してください）。",
                );
        }
        if (workDir !== "") deps.removeDir(workDir);
    };

    try {
        log("HEADER", "メタデータ同期（Salesforce -> Git）を開始します (sft metasync)");
        const version = await box.run("sf", ["--version"]).catch(() => null);
        if (version === null || version.code !== 0)
            throw new Stop(EXIT.failure, "sf（Salesforce CLI）を動かせません。npm 版の sf が必要です。");

        for (const a of args) {
            if (a === "--json" || a === "-j") jsonEcho = true;
            else if (a === "--dry-run" || a === "-n") dryRun = true;
            else if (a === "--yes" || a === "-y") assumeYes = true;
            else if (a === "--full") full = true;
            else if (a === "--allow-mass-delete") allowMass = true;
            else if (a === "--verbose" || a === "-v") continue;
            else
                throw new Stop(
                    EXIT.failure,
                    a.startsWith("--") ? `不明なオプションです: ${a}` : `不明な引数です: ${a}`,
                );
        }
        if (assumeYes && !dryRun) throw new Stop(EXIT.failure, "-y / --yes は --dry-run と一緒にだけ指定できます。");
        if (allowMass && isActions)
            throw new Stop(EXIT.failure, "--allow-mass-delete は GitHub Actions 上では指定できません。");
        const detectMode = readMode(box, "SF_METASYNC_DETECT", "off", ["off", "shadow", "on"]);
        const fpMode = readMode(box, "SF_METASYNC_FINGERPRINT", "off", ["off", "shadow", "on"]);
        const scanMode = readMode(box, "SF_METASYNC_SECRET_SCAN", "shadow", ["off", "shadow", "on"]);
        const extraMode = readMode(box, "SF_METASYNC_EXTRA", "off", ["off", "on"]);

        // --- 接続先の組織（main の組織） ---
        let repoFull = "";
        let targetOrg: string;
        if (isActions) {
            repoFull = box.env("GITHUB_REPOSITORY") ?? "";
            targetOrg = "prod";
            const shown = await box
                .run("sf", ["org", "display", "--target-org", targetOrg, "--json"], { input: "" })
                .catch(() => null);
            if (shown === null || shown.code !== 0)
                throw new Stop(
                    EXIT.failure,
                    `prod エイリアスの組織情報を取得できませんでした（sf org display --target-org ${targetOrg} が失敗しました）。`,
                );
            log("INFO", `接続先組織: ${targetOrg}`);
        } else {
            const o = await originRepo(box);
            if (o.kind !== "ok") throw new Stop(EXIT.failure, "origin から、GitHub の owner/repo を特定できません。");
            repoFull = `${o.owner}/${o.repo}`;
            const idRun = await box.run("gh", ["variable", "get", "SF_ORG_ID_PROD", "-R", repoFull]).catch(() => null);
            const orgId = (idRun?.code === 0 ? idRun.stdout : "").replace(/\r/g, "").trim();
            if (orgId === "")
                throw new Stop(
                    EXIT.failure,
                    `GitHub の Variable SF_ORG_ID_PROD を読み取れませんでした（${repoFull}）。`,
                );
            const found = await findUsernameByOrgId(box, orgId);
            if (found === null)
                throw new Stop(
                    EXIT.failure,
                    `この PC の sf に、組織 ID ${orgId}（SF_ORG_ID_PROD。main の組織）の組織が、ログインされていません。`,
                );
            targetOrg = found;
            const shown = await box
                .run("sf", ["org", "display", "--target-org", targetOrg, "--json"], { input: "" })
                .catch(() => null);
            if (shown === null || shown.code !== 0)
                throw new Stop(
                    EXIT.failure,
                    `接続先の組織情報を取得できませんでした（sf org display --target-org ${targetOrg} が失敗しました）。`,
                );
            log("INFO", `接続先組織: ${targetOrg}（組織 ID ${orgId}。GitHub の SF_ORG_ID_PROD と一致）`);
        }

        const head = await git("symbolic-ref", "-q", "--short", "HEAD").catch(() => null);
        if (head === null || head.code !== 0 || head.stdout.trim() === "") {
            throw new Stop(
                EXIT.failure,
                "現在の HEAD がブランチを指していません（detached HEAD）。元のブランチに戻れないため、中断します。",
            );
        }
        originalBranch = head.stdout.trim();

        if (!box.files.exists(METADATA_CONFIG))
            throw new Stop(EXIT.failure, `メタデータ設定ファイルが見つかりません: ${METADATA_CONFIG}`);
        const types = box.files
            .readText(METADATA_CONFIG)
            .split("\n")
            .map((l) => l.replace(/\r$/, ""))
            .filter((l) => !/^\s*#/.test(l) && l.trim() !== "");
        log("INFO", `対象メタデータ (${types.length} 件): ${types.join(" ")}`);

        // --- 管理者向けの警告と確認（手元のときだけ） ---
        if (!isActions) {
            for (const l of [
                "",
                "このコマンドは管理者専用です",
                "管理者以外は絶対に実行しないでください",
                "",
                "main の Salesforce 組織からメタデータを取得し",
                "main ブランチへ push します。",
            ])
                box.output.err(l);
            if (!assumeYes) await ask("続行しますか？");
        }

        // --- 公開リポジトリでは実行しない（取得の前。切り替えなし） ---
        await checkVisibility();

        // --- main へ切り替え・リモートの取り込み ---
        if (originalBranch !== "main") {
            log("INFO", `main ブランチへ切り替えます（現在: ${originalBranch}）...`);
            if (!(await gitOk("diff-index", "--quiet", "HEAD", "--"))) {
                log("INFO", "ローカルの変更を一時退避します (git stash)...");
                await must("git stash に失敗しました。", "stash");
                stashUsed = true;
            }
            await must("main ブランチへの切替に失敗しました。", "checkout", "main");
        }
        log("SUCCESS", "main ブランチへの切替完了");
        if (!(await gitOk("diff-index", "--quiet", "HEAD", "--"))) {
            throw new Stop(
                EXIT.failure,
                "main ブランチに、追跡中のファイルの未コミットの変更があります（Salesforce 組織の内容を正として同期するため、ローカルの変更は、同期に含めません）。",
            );
        }
        if (!isActions) {
            const untracked = (
                await must(
                    "追跡していないファイルを確認できません。",
                    "ls-files",
                    "--others",
                    "--exclude-standard",
                    "--",
                    ".",
                    ":!sf-tools/release",
                )
            )
                .split("\n")
                .filter((l) => l !== "")
                .slice(0, 5);
            if (untracked.length > 0)
                throw new Stop(
                    EXIT.failure,
                    `main ブランチに、追跡していないファイルがあります（同期のコミットに含まれてしまうため中止します）: ${untracked.join(" ")}`,
                );
        }
        if (!(await gitOk("fetch", "origin")))
            log("WARNING", "git fetch に失敗しました。ローカルキャッシュで続行します。");
        if (!(await gitOk("pull", "origin", "main", "--rebase"))) {
            await git("rebase", "--abort").catch(() => null);
            throw new Stop(EXIT.failure, "Git 更新に失敗しました。");
        }
        log("SUCCESS", "Git 更新完了");

        // --- 取得先の一時プロジェクト ---
        const root = await node("root", ["--repo", "."]);
        pkgPath = root.only.trim();
        if (root.code !== 0 || pkgPath === "") {
            if (root.stdout.trim() !== "") logNode(root.stdout);
            throw new Stop(EXIT.failure, "取得先の一時プロジェクトの準備に失敗しました。");
        }
        workDir = deps.makeTempDir();
        const inWork = (name: string): string => `${workDir}/${name}`;
        box.files.writeText(inWork("sfdx-project.json"), box.files.readText("sfdx-project.json"));
        if (box.files.exists(".forceignore"))
            box.files.writeText(inWork(".forceignore"), box.files.readText(".forceignore"));
        box.files.makeDir(inWork(pkgPath));
        const retrieveJson = inWork("retrieve.json");
        const planFile = inWork("plan.tsv");
        const recentFiles = inWork("recent.txt");
        log("SUCCESS", `一時プロジェクトの準備完了（パッケージのフォルダ: ${pkgPath}）`);

        // --- 変更の検知と一覧の指紋 ---
        let detectRc = -1;
        let detectStateNew = "";
        if (detectMode !== "off") {
            const table = `${deps.configDir}/metasync-detect.txt`;
            if (!box.files.exists(table))
                log("WARNING", `検知の区分の表が見つかりません（${table}）。検知は行わず、全件取得します。`);
            else {
                detectStateNew = inWork("state.new.json");
                log("INFO", `変更の検知を行います（SF_METASYNC_DETECT=${detectMode}。読み取りのみ）...`);
                const r = await node("detect", [
                    "--org",
                    targetOrg,
                    "--types-file",
                    METADATA_CONFIG,
                    "--table",
                    table,
                    "--state",
                    STATE_FILE,
                    "--out-state",
                    detectStateNew,
                ]);
                logNode(r.stdout);
                detectRc = r.code;
                if (detectRc !== 0 && detectRc !== 10) {
                    if (detectRc !== 11)
                        log(
                            "WARNING",
                            `検知が異常終了しました（終了コード ${detectRc}）。不明として扱い、全件取得します。`,
                        );
                    detectRc = 11;
                }
            }
        }
        const extraTable = `${deps.configDir}/metasync-extra.txt`;
        let fpRc = -1;
        let fpStateNew = "";
        let fpReport = "";
        if (fpMode !== "off") {
            const table = `${deps.configDir}/metasync-fingerprint.txt`;
            if (!box.files.exists(table))
                log("WARNING", `指紋の種類の表が見つかりません（${table}）。指紋は作りません。`);
            else {
                fpStateNew = inWork("fp.new.json");
                fpReport = inWork("fp.report.json");
                log("INFO", `一覧の指紋を作ります（SF_METASYNC_FINGERPRINT=${fpMode}。読み取りのみ）...`);
                const scope = ["--types-file", METADATA_CONFIG];
                if (extraMode !== "off" && box.files.exists(extraTable)) scope.push("--extra-config", extraTable);
                const r = await node("fingerprint", [
                    "--org",
                    targetOrg,
                    "--fp-config",
                    table,
                    "--repo",
                    ".",
                    ...scope,
                    "--state",
                    FP_STATE_FILE,
                    "--out-state",
                    fpStateNew,
                    "--out-report",
                    fpReport,
                ]);
                logNode(r.stdout);
                fpRc = r.code;
                if (fpRc !== 0 && fpRc !== 10) {
                    if (fpRc !== 11)
                        log(
                            "WARNING",
                            `指紋の作成が異常終了しました（終了コード ${fpRc}）。不明として扱います（取得は、省かずに行います）。`,
                        );
                    fpRc = 11;
                }
            }
        }

        // 取得を省くのは、on の仕組みが 1 つ以上あり、on の仕組みが「すべて」変更なし（0）のときだけ
        if (detectMode === "on" || fpMode === "on") {
            let skipOk = true;
            if (detectMode === "on" && detectRc !== 0) skipOk = false;
            if (fpMode === "on" && fpRc !== 0) skipOk = false;
            const by =
                detectMode === "on" && fpMode === "on"
                    ? "検知と一覧の指紋"
                    : detectMode === "on"
                      ? "検知"
                      : "一覧の指紋";
            if (!skipOk && detectMode === "on" && fpMode === "on" && (detectRc === 0 || fpRc === 0)) {
                log(
                    "INFO",
                    `検知と一覧の指紋の結果が分かれたため（検知: ${detectRc} ／ 指紋: ${fpRc}。0 = 変更なし）、全件取得します。`,
                );
            }
            if (skipOk) {
                const ahead =
                    (await git("rev-list", "--count", "origin/main..HEAD").catch(() => null))?.stdout.trim() ?? "0";
                if (full) log("INFO", `--full が指定されているため、${by}の結果にかかわらず、全件取得します。`);
                else if (dryRun)
                    log(
                        "INFO",
                        `--dry-run のため、${by}の結果にかかわらず、全件取得して計画を作ります（本番の実行では、取得を省きます）。`,
                    );
                else if (/^\d+$/.test(ahead) && Number(ahead) > 0)
                    log("INFO", `未プッシュのコミットがあるため、${by}の結果にかかわらず、全件取得します。`);
                else {
                    if (fpMode === "shadow" && fpRc === 10)
                        log(
                            "WARNING",
                            "指紋は『変更あり』ですが、検知は『変更なし』でした。検知の見逃しの可能性があります（今回は取得を省きます。毎日の --full で反映されます）。",
                        );
                    if (detectMode === "shadow" && detectRc === 10)
                        log(
                            "WARNING",
                            "検知は『変更あり』ですが、指紋は『変更なし』でした。指紋の見逃しの可能性があります（今回は取得を省きます。毎日の --full で反映されます）。",
                        );
                    log(
                        "SUCCESS",
                        `完了: ${by}の結果、Salesforce 組織側に変更はありませんでした（全件取得を省きました）。`,
                    );
                    return EXIT.ok;
                }
            }
        }

        // --- 組織から取得 ---
        const retryWait = Number(box.env("SF_METASYNC_RETRY_WAIT") || "60");
        const retrieve = async (label: string, extraArgs: string[], jsonFile: string): Promise<boolean> => {
            for (let attempt = 1; attempt <= 2; attempt++) {
                log("INFO", `${label}（試行 ${attempt}/2）...`);
                const r = await box
                    .run(
                        "sf",
                        [
                            "project",
                            "retrieve",
                            "start",
                            "--target-org",
                            targetOrg,
                            "--ignore-conflicts",
                            "--json",
                            ...extraArgs,
                        ],
                        {
                            cwd: workDir,
                        },
                    )
                    .catch(() => null);
                box.files.writeText(jsonFile, r?.stdout ?? "");
                if (jsonEcho)
                    log("INFO", `取得の応答（先頭 2000 文字）: ${maskSecrets((r?.stdout ?? "").slice(0, 2000))}`);
                if (r !== null && r.code === 0) return true;
                const detail = maskSecrets(
                    `${r?.stderr ?? ""}`.slice(0, 600) + (r?.stdout ?? "").slice(0, 600),
                ).replace(/\n/g, " ");
                log("WARNING", `取得が失敗しました（終了コード ${r?.code ?? "起動できません"}）: ${detail}`);
                if (attempt === 1 && TRANSIENT.test(`${r?.stdout ?? ""}${r?.stderr ?? ""}`)) {
                    log("WARNING", `一時的なエラーの可能性があるため、${retryWait} 秒待って 1 回だけやり直します。`);
                    await box.clock.sleep(retryWait * 1000);
                    continue;
                }
                break;
            }
            return false;
        };
        const typeArgs = types.flatMap((t) => ["--metadata", t]);
        if (
            !(await retrieve(
                `組織からメタデータを取得します（一時プロジェクトへ。種類 ${types.length} 件）`,
                typeArgs,
                retrieveJson,
            ))
        ) {
            throw new Stop(EXIT.failure, "メタデータの取得に失敗しました。");
        }
        log("SUCCESS", "メタデータ取得完了");

        // --- 追加の取得（失敗しても止めない） ---
        let extraState: "off" | "ok" | "failed" = "off";
        const extraJson = inWork("extra.retrieve.json");
        const extraManifest = inWork("extra.package.xml");
        if (extraMode === "on") {
            extraState = "failed";
            if (!box.files.exists(extraTable)) {
                log(
                    "WARNING",
                    `追加の取得の表が見つかりません（${extraTable}）。追加の取得は行いません（その種類の削除は保留します）。`,
                );
            } else {
                log("INFO", `追加の取得: 名前を集めます（SF_METASYNC_EXTRA=${extraMode}。読み取りのみ）...`);
                const m = await node("manifest", [
                    "--org",
                    targetOrg,
                    "--extra-config",
                    extraTable,
                    "--repo",
                    ".",
                    "--out",
                    extraManifest,
                ]);
                logNode(m.stdout);
                if (m.code === 12) {
                    extraState = "ok";
                    log("INFO", "追加の取得: 取る部品がありません。");
                } else if (m.code !== 0) {
                    log(
                        "WARNING",
                        "追加の取得: 名前を集められませんでした。今回は取りません（その種類と標準オブジェクトの部品の削除は保留します）。",
                    );
                } else if (
                    await retrieve(
                        "追加の取得: 組織から取得します（package.xml）",
                        ["--manifest", extraManifest],
                        extraJson,
                    )
                ) {
                    extraState = "ok";
                    log("SUCCESS", "追加の取得: 完了");
                } else {
                    log(
                        "WARNING",
                        "追加の取得は行えませんでした。その種類と標準オブジェクトの部品の削除は保留します。",
                    );
                }
            }
        }

        // --- 直近のマージされたファイル（S5 用）。失敗しても、空の一覧にして続ける ---
        const recent = await git(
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
            pkgPath,
        ).catch(() => null);
        box.files.writeText(recentFiles, recent !== null && recent.code === 0 ? recent.stdout : "");

        // --- 計画 ---
        const dirsTable = `${deps.configDir}/metadata-dirs.txt`;
        const planArgs = [
            "--repo",
            ".",
            "--fetched",
            workDir,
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
        if (allowMass) planArgs.push("--allow-mass-delete");
        if (extraMode === "on" && !box.files.exists(extraTable)) {
            throw new Stop(
                EXIT.failure,
                `追加の取得の表が見つかりません（${extraTable}）。標準オブジェクトの部品を守れないため、計画を作りません（sf-tools の更新を確認してください）。`,
            );
        }
        if (box.files.exists(extraTable)) {
            if (extraMode === "on") {
                planArgs.push("--extra-config", extraTable, "--extra-json", extraJson, "--extra-state", extraState);
                if (extraState === "ok" && box.files.exists(extraManifest))
                    planArgs.push("--extra-manifest", extraManifest);
            } else planArgs.push("--extra-config", extraTable, "--extra-state", "off");
        }
        const planned = await node("plan", planArgs);
        logNode(planned.stdout);
        if (planned.code !== 0 && planned.code !== METASYNC_EXIT.reserved)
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
        if (detectRc === 0 && planChanges > 0) {
            log(
                "WARNING",
                `検知は「変更なし」でしたが、実際は ${planChanges} 件の変更がありました（区分 C の種類の変更を含む）。先頭 10 件:`,
            );
            for (const r of rows.filter((x) => x[0] === "A" || x[0] === "M" || x[0] === "D").slice(0, 10))
                log("WARNING", `  ${r[0]} ${r[1]}`);
        }
        if (fpMode !== "off" && fpRc >= 0 && fpReport !== "" && box.files.exists(fpReport)) {
            const cmp = await node("fpcompare", [
                "--report",
                fpReport,
                "--plan",
                planFile,
                "--fp-config",
                `${deps.configDir}/metasync-fingerprint.txt`,
                "--dirs-table",
                dirsTable,
            ]);
            if (cmp.code !== 0) log("WARNING", "指紋の影の比較に失敗しました（同期には影響しません）。");
            if (cmp.stdout !== "") logNode(cmp.stdout);
        }

        // --- 秘密情報の検査 ---
        if (scanMode !== "off") await secretScan(scanMode, planFile, inWork("scan.report.tsv"));

        if (dryRun) {
            log(
                "SUCCESS",
                "完了: --dry-run のため、計画の表示までで終了します（作業ツリー・コミット・push は行いません）。",
            );
            return EXIT.ok;
        }
        if (!isActions && planChanges > 0)
            await ask("上記の計画を main に反映して、コミット&プッシュします。よろしいですか？");

        // --- 反映 ---
        applied = true;
        const ap = await node("apply", ["--plan", planFile, "--repo", ".", "--fetched", workDir]);
        if (ap.code !== 0) {
            log("ERROR", ap.stdout);
            throw new Stop(EXIT.failure, "計画の反映に失敗しました。");
        }
        log("INFO", ap.stdout);
        if (
            detectMode !== "off" &&
            (detectRc === 10 || detectRc === 11) &&
            detectStateNew !== "" &&
            box.files.exists(detectStateNew)
        ) {
            stateWritten = true;
            box.files.makeDir("sf-tools/metasync");
            box.files.writeText(STATE_FILE, box.files.readText(detectStateNew));
            log("INFO", `検知の状態を更新しました: ${STATE_FILE}`);
        }
        if (fpMode !== "off" && (fpRc === 10 || fpRc === 11) && fpStateNew !== "" && box.files.exists(fpStateNew)) {
            fpWritten = true;
            box.files.makeDir("sf-tools/metasync");
            box.files.writeText(FP_STATE_FILE, box.files.readText(fpStateNew));
            log("INFO", `指紋の状態を更新しました: ${FP_STATE_FILE}`);
        }

        // --- Git へ反映 ---
        log("INFO", "Git リポジトリへ反映中...");
        const addPaths = [pkgPath, ...(stateWritten ? [STATE_FILE] : []), ...(fpWritten ? [FP_STATE_FILE] : [])];
        await must("Git への同期中にエラーが発生しました（git add）。", "add", "-A", "--", ...addPaths);
        if (await gitOk("diff-index", "--quiet", "HEAD", "--")) {
            const ahead =
                (await git("rev-list", "--count", "origin/main..HEAD").catch(() => null))?.stdout.trim() ?? "0";
            if (/^\d+$/.test(ahead) && Number(ahead) > 0) {
                log(
                    "INFO",
                    `未プッシュのコミットが ${ahead} 件あります（前回の同期のコミットの push が、失敗した可能性があります）。push だけ行います。`,
                );
                if (!isActions) {
                    const list = await git("log", "--oneline", "origin/main..HEAD").catch(() => null);
                    if (list !== null) box.output.err(list.stdout.trimEnd());
                    await ask("上記のコミットを main にプッシュします。よろしいですか？");
                }
                await must("Git への同期中にエラーが発生しました（push）。", "push", "--no-verify", "origin", "main");
                log("SUCCESS", "完了: リポジトリを最新に更新しました。");
            } else {
                log("SUCCESS", "完了: Salesforce 組織側に変更はありませんでした。");
            }
        } else {
            let body = planCounts;
            if (stateWritten || fpWritten) {
                const label = fpWritten ? (stateWritten ? "検知・指紋の状態" : "指紋の状態") : "検知の状態";
                body += planChanges === 0 ? `（${label}の更新のみ）` : `（${label}も更新）`;
            }
            await must(
                "Git への同期中にエラーが発生しました（commit）。",
                "commit",
                "-m",
                `${COMMIT_SUBJECT_PREFIX} (${deps.today()})`,
                "-m",
                body,
            );
            committed = true;
            await must("Git への同期中にエラーが発生しました（push）。", "push", "--no-verify", "origin", "main");
            log("SUCCESS", "完了: リポジトリを最新に更新しました。");
            log(
                "INFO",
                "main の変更は、staging・develop のブランチへは伝播しません（開発のブランチが、sft push で main を取り込みます）。",
            );
        }
        if (planRc === METASYNC_EXIT.reserved) {
            log(
                "WARNING",
                "削除を保留したものがあります（ファイルは残しています）。原因を確かめてください（手元で --dry-run、必要なら --allow-mass-delete）。",
            );
            return METASYNC_EXIT.reserved;
        }
        return EXIT.ok;

        // ---- ここから、内側の関数 ----
        async function checkVisibility(): Promise<void> {
            let vis = "";
            const noToken = isActions && !box.env("GH_TOKEN") && !box.env("GITHUB_TOKEN");
            if (repoFull !== "" && !noToken) {
                for (let attempt = 1; attempt <= 3; attempt++) {
                    const r = await box
                        .run("gh", ["api", `repos/${repoFull}`, "--jq", ".visibility"])
                        .catch(() => null);
                    const v = (r?.code === 0 ? r.stdout : "").replace(/\r/g, "").trim();
                    if (v === "private" || v === "internal" || v === "public") {
                        vis = v;
                        break;
                    }
                    if (attempt < 3) await box.clock.sleep(Number(box.env("SF_METASYNC_VIS_RETRY_WAIT") || "3") * 1000);
                }
            }
            if (vis === "private" || vis === "internal") {
                log("INFO", `リポジトリの公開範囲: ${vis}（${repoFull}）`);
                return;
            }
            let why: string;
            if (vis === "public") why = "リポジトリが公開（public）です";
            else if (noToken)
                why =
                    "リポジトリの公開・非公開を確認できませんでした（GH_TOKEN が渡されていません。wf-metasync.yml が古い可能性があります。sft project update-workflows で更新してください）";
            else why = `リポジトリの公開・非公開を確認できませんでした（${repoFull || "不明"}）`;
            log(
                "ERROR",
                `${why}。Salesforce 組織の開発物を外部にさらさないため、取得せずに止めます。非公開（private）のリポジトリで実行してください。`,
            );
            if (!dryRun)
                await notifySlack(
                    `:no_entry: [metasync] 同期を止めました: ${repoFull || "不明"}`,
                    `理由: ${why}（取得は行っていません）`,
                );
            throw new Stop(METASYNC_EXIT.publicRepo, "");
        }

        async function secretScan(mode: Mode, plan: string, report: string): Promise<void> {
            const allow = "./sf-tools/config/metasync-secret-allow.txt";
            const a = ["--plan", plan, "--repo", ".", "--fetched", workDir, "--out-report", report];
            if (box.files.exists(allow)) a.push("--allow", allow);
            const r = await node("scan", a);
            logNode(r.stdout);
            if (r.code === 0) return;
            if (r.code !== 10) {
                if (mode === "on") {
                    log(
                        "ERROR",
                        `秘密情報の検査に失敗しました（終了コード ${r.code}）。検査していない内容はコミットしないため、何もコミット・push せずに止めます。`,
                    );
                    if (!dryRun) {
                        await notifySlack(
                            `:rotating_light: [metasync] 秘密情報の検査に失敗したため、同期を止めました: ${repoFull || "不明"}`,
                            "理由: 検査そのものが失敗しました（許可の一覧 sf-tools/config/metasync-secret-allow.txt の書式の誤りなど）。コミット・push は行っていません。",
                            "確認: 実行のログを見て、原因を直してください。",
                        );
                    }
                    throw new Stop(METASYNC_EXIT.secret, "");
                }
                log("WARNING", `秘密情報の検査に失敗しました（終了コード ${r.code}）。shadow のため、止めません。`);
                return;
            }
            if (mode === "shadow") {
                log(
                    "WARNING",
                    `秘密の疑いがあります（shadow のため、止めません）。誤検知なら ${allow} に「規則 パス [キー]」を足し（パスに空白があるときは * で書く）、本物なら組織側で取り除いてください（規則が scan-error のものは、検査できなかったファイル。上の行の案内を参照）。`,
                );
                return;
            }
            log(
                "ERROR",
                `秘密の疑いがあるため、何もコミット・push せずに止めます。本物なら組織側で取り除き、誤検知なら ${allow} に「規則 パス [キー]」を足し（パスに空白があるときは * で書く）てください（値は表示しません。規則が scan-error のものは、検査できなかったファイル。上の行の案内を参照）。`,
            );
            if (!dryRun) {
                const lines = (box.files.exists(report) ? box.files.readText(report) : "")
                    .split("\n")
                    .map((l) => l.split("\t"))
                    .filter((c) => (c[0] ?? "") !== "")
                    .slice(0, 10)
                    .map((c) => `・${c[0]}  ${c[1] ?? ""}${c[3] ? `（${c[3]}）` : ""}`);
                await notifySlack(
                    `:rotating_light: [metasync] 秘密の疑いのため、同期を止めました: ${repoFull || "不明"}`,
                    "理由: 組織から取得した内容に、秘密情報の疑いがあります（コミット・push は行っていません）。",
                    ...lines,
                    "確認: 本物なら組織側で取り除く。誤検知なら sf-tools/config/metasync-secret-allow.txt に「規則 パス [キー]」を足す（パスの空白は * で書く）。規則が scan-error のものは、検査できなかった規則（キー）があるファイルで、中身を確かめ、問題なければ「scan-error パス キー」を足す。",
                );
            }
            throw new Stop(METASYNC_EXIT.secret, "");
        }
    } catch (e) {
        if (e instanceof Stop) {
            if (e.message !== "") log("ERROR", e.message);
            return e.code;
        }
        throw e;
    } finally {
        await cleanup();
    }
}

/** この PC の sf にログイン済みの組織から、組織 ID（上位 15 文字）が一致するものを探して、ユーザー名を返す。なければ null */
export async function findUsernameByOrgId(box: Toolbox, orgId: string): Promise<string | null> {
    const want = orgId.slice(0, 15);
    if (want.length !== 15) return null;
    const r = await box.run("sf", ["org", "list", "--json"], { input: "" }).catch(() => null);
    if (r === null || r.code !== 0) return null;
    let data: { result?: Record<string, unknown> };
    try {
        data = JSON.parse(r.stdout) as { result?: Record<string, unknown> };
    } catch {
        return null;
    }
    for (const k of ["nonScratchOrgs", "sandboxes", "devHubs", "scratchOrgs", "other"]) {
        const list = data.result?.[k];
        if (!Array.isArray(list)) continue;
        for (const o of list as { orgId?: unknown; username?: unknown }[]) {
            if (
                typeof o.orgId === "string" &&
                typeof o.username === "string" &&
                o.orgId.slice(0, 15) === want &&
                o.username !== ""
            )
                return o.username;
        }
    }
    return null;
}
