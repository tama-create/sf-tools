/**
 * sft metasync の、段階をまたいで共有するもの（状態・道具・後始末）。metasync.ts の本体を、段階ごとの関数に分けたときの土台。
 * 状態（applied・committed・stashUsed・stateWritten・fpWritten・workDir・pkgPath・originalBranch・leaveTree・baseHead・planned・staged・stagedTree）は、後始末（cleanup）が使うため、
 * 1 つの箱（Ctx）にまとめて、各段階が書き込む。後始末は、計画にない変更・git add のあとの編集を見つけたら、ブランチを切り替えず、パッケージのフォルダを戻さない（leaveTree。状態ファイルは、編集がなければ戻す）。止める（Stop）は、いちばん外（metasync.ts）で受けて、後始末のあとに、終了コードにする。
 *
 * @packageDocumentation
 */
import { EXIT } from "../shared/exit-codes.ts";
import { maskSecrets } from "../shared/mask.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** metasync 固有の終了コード（削除の保留・秘密の検出・公開リポジトリ） */
export const METASYNC_EXIT = { held: 3, secret: 4, publicRepo: 5 } as const;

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

/** 仕組みの動かし方（off = 動かさない・shadow = 動かすが、止めない・on = 動かして、結果で止める） */
export type Mode = "off" | "shadow" | "on";

/** 止める。いちばん外で受けて、後始末のあとに、終了コードにする */
export class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

/** 同期のコミットの件名の頭（直近のマージの一覧から、自分のコミットを除くためにも使う） */
export const COMMIT_SUBJECT_PREFIX = "定期更新: Salesforce変更の自動反映";
/** 一時的な失敗とみなすエラーの文言（取得を 1 回だけやり直す） */
export const TRANSIENT =
    /MetadataTransferError|UNKNOWN_EXCEPTION|ERROR_HTTP_404|ECONNRESET|ETIMEDOUT|socket hang up|fetch failed|503|Service Unavailable/;
/** 検知の状態ファイル */
export const STATE_FILE = "sf-tools/metasync/state.json";
/** 一覧の指紋の状態ファイル */
export const FP_STATE_FILE = "sf-tools/metasync/fingerprint.json";
/** 取得する種類の設定 */
export const METADATA_CONFIG = "./sf-tools/config/metadata.txt";

/** 引数の指定 */
export type Options = {
    dryRun: boolean;
    assumeYes: boolean;
    allowMass: boolean;
    full: boolean;
    jsonEcho: boolean;
};

/** 環境変数で決まる、仕組みの動かし方 */
export type Modes = { detect: Mode; fp: Mode; scan: Mode; extra: Mode };

/** Node の部品（lib/metasync.js）の実行結果 */
export type NodeResult = { code: number; stdout: string; only: string };

/** 段階をまたいで共有する状態と道具 */
export type Ctx = {
    box: Toolbox;
    deps: MetasyncDeps;
    /** 本物の Actions か（GITHUB_ACTIONS=true だけでは外れない。org.ts の isRealGithubActions） */
    isActions: boolean;
    opts: Options;
    modes: Modes;
    /** 反映（apply）を始めた（コミット前なら、後始末で元に戻す） */
    applied: boolean;
    /** コミットした（コミット後は、元に戻さない） */
    committed: boolean;
    /** ローカルの変更を退避した（後始末で戻す） */
    stashUsed: boolean;
    /** 検知の状態ファイルを書いた */
    stateWritten: boolean;
    /** 指紋の状態ファイルを書いた */
    fpWritten: boolean;
    /** 取得先の一時フォルダ */
    workDir: string;
    /** パッケージのフォルダ（sfdx-project.json の packageDirectories） */
    pkgPath: string;
    /** 始めたときのブランチ（後始末で戻る） */
    originalBranch: string;
    /** 作業フォルダに、確かめてほしい変更を残して止まる（元のブランチへ戻らず、退避も戻さない） */
    leaveTree: boolean;
    /** main に切り替えて最新にしたときの HEAD（反映・コミットの前に、動いていないかを確かめる） */
    baseHead: string;
    /** 同期の計画にあるファイル（反映する前は null） */
    planned: Set<string> | null;
    /** git add のあとの確認が済んだ（これ以降の未ステージの変更は、ほかの人の編集） */
    staged: boolean;
    /** git add のあとのステージの中身の印（git write-tree） */
    stagedTree: string;
    /** 手元の origin の owner/repo（Actions では GITHUB_REPOSITORY） */
    repoFull: string;
    /** main の組織（sf のエイリアスかユーザー名） */
    targetOrg: string;
    log: (level: string, text: string) => void;
    git: (...a: string[]) => ReturnType<Toolbox["run"]>;
    /** git を動かし、終了コードが 0 だったか */
    gitOk: (...a: string[]) => Promise<boolean>;
    /** git を動かし、失敗なら text で止める。標準出力を返す */
    must: (text: string, ...a: string[]) => Promise<string>;
    /** Node の部品（lib/metasync.js）を動かす。only は標準出力だけ（値を受け取るときは、標準エラーを混ぜない） */
    node: (sub: string, a: string[]) => Promise<NodeResult>;
    /** Node の部品の出力を、1 行ずつ、画面に出す（先頭の [WARNING]・[ERROR] は、そのレベルで） */
    logNode: (text: string) => void;
    /** Slack に通知する（失敗は WARNING にとどめる） */
    notifySlack: (headline: string, ...lines: string[]) => Promise<void>;
    /** 確認する。yes でなければ、中断で止める */
    ask: (question: string) => Promise<void>;
};

/** 環境変数のモードを読む。許す値以外は、止める */
export function readMode(box: Toolbox, name: string, fallback: Mode, allowed: readonly Mode[]): Mode {
    const v = (box.env(name) || fallback) as Mode;
    if (!allowed.includes(v))
        throw new Stop(EXIT.failure, `${name} は ${allowed.join(" / ")} のどれかにしてください: ${v}`);
    return v;
}

/** 追加の取得の表の場所 */
export function extraTablePath(c: Ctx): string {
    return `${c.deps.configDir}/metasync-extra.txt`;
}

/** 取得先の一時フォルダの中の場所 */
export function inWork(c: Ctx, name: string): string {
    if (c.workDir === "")
        throw new Error("取得先の一時フォルダの準備の前に、inWork を呼びました（段階の順序の誤り）。");
    return `${c.workDir}/${name}`;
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

/** 共有する状態と道具を作る。引数・モードは、あとで読み込む（引数の誤りは、止めて報告するため） */
export function createContext(box: Toolbox, deps: MetasyncDeps, isActions: boolean): Ctx {
    const log = (level: string, text: string) => box.output.err(`[${level}] ${text}`);
    const git = (...a: string[]) => box.run("git", a);
    const gitOk = async (...a: string[]): Promise<boolean> => (await git(...a).catch(() => null))?.code === 0;
    const must = async (text: string, ...a: string[]): Promise<string> => {
        const r = await git(...a).catch(() => null);
        if (r === null || r.code !== 0) throw new Stop(EXIT.failure, text);
        return r.stdout;
    };
    const node = async (sub: string, a: string[]): Promise<NodeResult> => {
        const r = await box.run(box.env("SF_METASYNC_NODE") || "node", [deps.metasyncJs, sub, ...a]);
        return { code: r.code, stdout: r.output, only: r.stdout };
    };
    const logNode = (text: string): void => {
        for (const line of text.split("\n")) {
            if (line === "") continue;
            if (line.startsWith("[WARNING] ")) log("WARNING", line.slice(10));
            else if (line.startsWith("[ERROR] ")) log("ERROR", line.slice(8));
            else log("INFO", line);
        }
    };
    /** Slack に通知する。失敗は WARNING にとどめる（止める判断は、すでに済んでいる）。トークンは、引数に出さず、標準入力の設定で渡す。本文（ファイル名などの利用者の文字を含む）は、伏せ字（mask.ts）に通す */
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
                    JSON.stringify({ channel, text: slackSafe(maskSecrets(text)) }),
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
    return {
        box,
        deps,
        isActions,
        opts: { dryRun: false, assumeYes: false, allowMass: false, full: false, jsonEcho: false },
        modes: { detect: "off", fp: "off", scan: "shadow", extra: "off" },
        applied: false,
        committed: false,
        stashUsed: false,
        stateWritten: false,
        fpWritten: false,
        workDir: "",
        pkgPath: "",
        originalBranch: "",
        leaveTree: false,
        baseHead: "",
        planned: null,
        staged: false,
        stagedTree: "",
        repoFull: "",
        targetOrg: "",
        log,
        git,
        gitOk,
        must,
        node,
        logNode,
        notifySlack,
        ask,
    };
}

/** 後始末: コミット前なら反映を元に戻し・書いた状態ファイルを戻し・元のブランチへ戻って、退避を戻し・一時フォルダを消す */
export async function cleanup(c: Ctx): Promise<void> {
    const { git, log, box } = c;
    // add のあとに、ほかの人がステージや状態ファイルを変えていたら、戻さない
    // 状態ファイルは、この回に書いていなくても、編集があれば、ブランチを切り替えない
    const watched = [c.pkgPath, STATE_FILE, FP_STATE_FILE];
    let edited = false;
    if (c.staged && !c.committed) {
        const tree = await git("write-tree").catch(() => null);
        const clean = await git("diff", "--quiet", "--", ...watched).catch(() => null);
        if (tree === null || (tree.code === 0 ? tree.stdout.trim() : "?") !== c.stagedTree || clean?.code !== 0) {
            edited = true;
            c.applied = false;
            c.leaveTree = true;
        }
    }
    // 戻す・ブランチを切り替える前に、計画にないファイルと、git add のあとの編集がないかを確かめる（あれば、何も消さない）
    if (c.planned !== null && c.pkgPath !== "" && !c.leaveTree) {
        const r = await git(
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=all",
            "--no-renames",
            "--",
            ...(c.committed ? watched : [c.pkgPath]), // コミットのあとは、どんな変更も、ほかの人のもの
        ).catch(() => null);
        const paths = (r?.stdout ?? "").split("\0").filter((l) => l !== "");
        if (
            r === null ||
            r.code !== 0 ||
            paths.some((l) => !c.planned?.has(l.slice(3)) || c.committed || (c.staged && l[1] !== " "))
        ) {
            c.applied = false;
            c.leaveTree = true;
        }
    }
    if (c.applied && !c.committed && c.pkgPath !== "") {
        await git("reset", "-q", "HEAD", "--", c.pkgPath).catch(() => null);
        await git("checkout", "HEAD", "--", c.pkgPath).catch(() => null);
        await git("clean", "-fdq", "--", c.pkgPath).catch(() => null);
    }
    for (const [written, file] of [
        [c.stateWritten, STATE_FILE],
        [c.fpWritten, FP_STATE_FILE],
    ] as const) {
        if (!written || c.committed || edited) continue;
        await git("reset", "-q", "HEAD", "--", file).catch(() => null);
        const back = await git("checkout", "HEAD", "--", file).catch(() => null);
        try {
            if (back === null || back.code !== 0) box.files.removeFile(file);
        } catch {
            log("WARNING", `${file} を戻せませんでした。git status で確かめてください。`);
        }
    }
    if (c.leaveTree) {
        log(
            "WARNING",
            `作業フォルダは、ブランチを切り替えずに残しています（編集がなければ、検知・指紋の状態ファイルは戻します）。git status で確かめてから、元のブランチ（${c.originalBranch || "main"}）へ戻ってください${c.stashUsed ? "。退避した変更は git stash list に残っています" : ""}。`,
        );
        if (c.workDir !== "") c.deps.removeDir(c.workDir);
        return;
    }
    let backOnOriginal = true;
    if (c.originalBranch !== "") {
        const back = await git("checkout", c.originalBranch).catch(() => null);
        if (back === null || back.code !== 0) {
            backOnOriginal = false;
            log("WARNING", `元のブランチ ${c.originalBranch} に戻せませんでした。手元の変更は、退避したままです。`);
        }
    }
    if (c.stashUsed) {
        // 元のブランチに戻れなかったときは、別のブランチへ適用しない
        const popped = backOnOriginal ? await git("stash", "pop").catch(() => null) : null;
        if (popped === null || popped.code !== 0)
            log(
                "WARNING",
                "退避した変更を戻せませんでした。git stash list に残っています（手で git stash pop してください）。",
            );
    }
    if (c.workDir !== "") c.deps.removeDir(c.workDir);
}
