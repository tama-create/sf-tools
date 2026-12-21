/**
 * sft pull: 接続中の組織で自分が作った・直した部品を、手元のジョブのブランチに取り込み、deploy-target.txt に追記する。
 * 組織は読み取りだけ（一覧と取得）。コミット・push はしない。判定は pull-select.ts
 *
 * 【流れ】
 *   1. force-* の、段階でないブランチで、本番の組織でないことを確かめる（本番・種類を確認できない組織からは、取り込まない）
 *   2. 期間の始まり = `--since`、なければ、sft job がブランチを作ったときの記録（git config の branch.\<名前>.sftStarted と sftStartCommit）。どちらもなければ、人は直近 3 日分で進み、AI 操作は止まる。`--type` は、その種類を日時で絞らず調べる
 *   3. git fetch origin（失敗したら止まる）→ lib/metasync.js list で、組織の一覧と接続中のユーザーの ID を取る
 *   4. 候補と、表示だけのものを表示して、確認する（Enter = * の付いた選択中のものを取り込む・番号 = その番号だけを取り込む（複数は
 *      1,3 のようにカンマか空白で区切る）・q = 中止。VS Code ではチェックボックス。`--dry-run` はここまで）
 *   5. 一時のプロジェクトに取得し、部品ごとに扱いを決める（pull-select.ts の judge）。手元で直していても、組織の内容で上書きする
 *      （「デプロイ → 組織の画面で直す → 取り込む」を繰り返せるように）。ただし、組織が前回の取り込みから変わっていなければ、手元を残す
 *   6. 書く内容に秘密の疑いがないか調べる（lib/metasync.js scan。疑いのある部品は、コピーも追記もしない）
 *   7. まだコミットしていない手元の直しを上書きするときは、控えを sf-tools/logs/pull-backup/<日時>/ に残す → コピー → deploy-target.txt の [files] に追記 → sft check と同じ検査。書いた内容の印は、sf-tools/logs/pull-state.json に残す
 * 部品のフォルダ（LWC など）の中の、.forceignore に当たるファイルと __tests__ などは、上書きも削除もしない
 * 【安全】手元では別の場所にあるもの・手元で消したもの・取得できないものは、上書きも追記もせず、理由を表示する。手元の直しや、main から来たほかの人の変更を
 *   置き換えたときは、部品の名前を出して、差分を確かめるよう知らせる
 * 【終了コード】0 = 成功（取得できない・秘密の疑いで飛ばした部品があっても）／ 1 = 失敗（取り込み後の検査の失敗は、衝突より優先）／
 *   6 = 衝突があった（手元で別の場所にあるもの・手元で消したもの）／ 20 = AI 操作の確認待ち（pull.select）
 *
 * 設計: doc/design/sft-pull-design.md
 *
 * @packageDocumentation
 */
import type { Ask } from "../shared/ai-answers.ts";
import { branchList, contentLines } from "../shared/branches.ts";
import { EVENTS_ENV } from "../shared/events.ts";
import { EXIT } from "../shared/exit-codes.ts";
import { maskSecrets } from "../shared/mask.ts";
import { getTargetOrg, orgLocalReleaseCheck } from "../shared/org.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { checkTargets } from "./check-targets.ts";
import { type CapabilityRow, parseMetadataDirs } from "./metadata-types.ts";
import {
    appendTargets,
    bundleFolder,
    type Candidate,
    classify,
    type Entry,
    flowStatus,
    ignoreMatcher,
    judge,
    label,
    lineDiff,
    overwrittenByOthers,
    pullTypes,
    replaced,
    tailOf,
    targetPaths,
    type Versions,
} from "./pull-select.ts";

/** 衝突（手元では別の場所にある・手元で消したため、取り込まなかった部品がある） */
export const PULL_CONFLICT = 6;

/** sft pull が使う部品（一時フォルダ・中身の印・コピー） */
export type PullDeps = {
    makeTempDir: () => string;
    removeDir: (path: string) => void;
    metasyncJs: string;
    configDir: string;
    /** 作業ツリー（や一時フォルダ）のファイルの中身の印。テキストは改行コードの違いを無視する。なければ null */
    digestFile: (path: string) => string | null;
    /** コミット（ref）のファイルの中身の印（digestFile と同じ作り方）。なければ null */
    digestBlob: (ref: string, path: string) => Promise<string | null>;
    /** バイト単位で写す（親のフォルダは作る） */
    copyFile: (from: string, to: string) => void;
    ask: Ask;
    capability: () => ReadonlyMap<string, CapabilityRow> | null;
};

const STATE_FILE = "sf-tools/logs/pull-state.json";
/** コミットしていない手元の直しの控え（Git の管理外） */
const BACKUP_DIR = "sf-tools/logs/pull-backup";
const ALLOW_FILE = "./sf-tools/config/metasync-secret-allow.txt";
/** 新しく作ったときだけ取り込む種類（ほかは、複数の人の設定や、配下の他人の部品が混ざる） */
const NEW_ONLY = new Set(["PermissionSet", "CustomObject"]);

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message = "") {
        super(message);
        this.code = code;
    }
}

type Options = { since: string; type: string; org: string; dryRun: boolean };

function parseArgs(args: readonly string[]): Options {
    const o: Options = { since: "", type: "", org: "", dryRun: false };
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        if (a === "-v" || a === "--verbose") continue;
        if (a === "--dry-run") {
            o.dryRun = true;
            continue;
        }
        const key = a === "--since" ? "since" : a === "--type" ? "type" : a === "--org" ? "org" : null;
        if (key === null) throw new Stop(EXIT.failure, `不明なオプションです: ${a}`);
        const v = args[i + 1] ?? "";
        if (v === "" || v.startsWith("-")) throw new Stop(EXIT.failure, `${a} に値を指定してください。`);
        o[key] = v;
        i++;
    }
    if (o.type !== "" && !/^[A-Za-z0-9_]+$/.test(o.type))
        throw new Stop(EXIT.failure, `--type の形が正しくありません: ${o.type}`);
    return o;
}

/** 日付だけ（YYYY-MM-DD）は、手元の時刻の 0 時。読めなければ NaN */
export function parseSince(text: string): number {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime();
    return Date.parse(text);
}

/** 控えのフォルダの名前（手元の時刻。YYYYMMDD-HHMMSS） */
function stamp(d: Date): string {
    const two = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

type Ctx = { box: Toolbox; deps: PullDeps; log: (level: string, text: string) => void };

async function git(c: Ctx, args: string[]): Promise<{ code: number; stdout: string }> {
    const r = await c.box.run("git", args).catch(() => null);
    return r ?? { code: 1, stdout: "" };
}
const gitLine = async (c: Ctx, args: string[]) => {
    const r = await git(c, args);
    return r.code === 0 ? r.stdout.trim() : "";
};
const gitList = async (c: Ctx, args: string[]) => {
    const r = await git(c, args);
    if (r.code !== 0) throw new Stop(EXIT.failure, `git ${args[0]} が失敗しました。`);
    return r.stdout.split("\0").filter((p) => p !== "");
};

const readIf = (box: Toolbox, path: string): string => (box.files.exists(path) ? box.files.readText(path) : "");

/** sfdx-project.json のパッケージのフォルダ（既定のものが先頭）と、API の版 */
function readProject(box: Toolbox): { text: string; packages: string[]; api: string; splitPermissionSets: boolean } {
    const text = readIf(box, "sfdx-project.json");
    try {
        const json = JSON.parse(text) as {
            packageDirectories?: { path?: string; default?: boolean }[];
            sourceApiVersion?: string;
            sourceBehaviorOptions?: string[];
        };
        const dirs = [...(json.packageDirectories ?? [])].sort((a, b) => Number(!!b.default) - Number(!!a.default));
        const packages = dirs
            .map((d) =>
                String(d.path ?? "")
                    .replace(/\\/g, "/")
                    .replace(/\/+$/, ""),
            )
            .filter(Boolean);
        if (packages.length > 0 && packages.every((p) => !p.startsWith("..") && !/^([A-Za-z]:|\/)/.test(p)))
            return {
                text,
                packages,
                api: /^\d+\.\d$/.test(json.sourceApiVersion ?? "") ? String(json.sourceApiVersion) : "64.0",
                splitPermissionSets: (json.sourceBehaviorOptions ?? []).some((o) =>
                    String(o).startsWith("decomposePermissionSet"),
                ),
            };
    } catch {
        // 下で止める
    }
    throw new Stop(EXIT.failure, "sfdx-project.json が読めません（force-* のフォルダで実行してください）。");
}

/** 開始の記録がなく、--since もないときに、人に対して使う、さかのぼる日数 */
const FALLBACK_DAYS = 3;

type Start = { since: number; base: string; recorded: boolean };

async function resolveStart(c: Ctx, branch: string, sinceOption: string): Promise<Start> {
    const started = await gitLine(c, ["config", "--get", `branch.${branch}.sftStarted`]);
    const commit = await gitLine(c, ["config", "--get", `branch.${branch}.sftStartCommit`]);
    const recorded =
        commit !== "" && (await git(c, ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`])).code === 0;
    let since: number;
    const text = sinceOption !== "" ? sinceOption : started;
    if (text === "") {
        const missing = "このブランチには、ジョブを始めた日時の記録がありません。";
        // AI 操作は、期間を自分で決めて指定する（コミットの日時から推測すると、遅すぎて漏れる）
        if (c.box.env("SF_TOOLS_AI") === "1")
            throw new Stop(
                EXIT.failure,
                `${missing}対象にする期間の始まりを --since で指定してください（例: sft pull --since 2026-12-01）。`,
            );
        // 人（ランチャー・VS Code を含む。オプションが付かない）には、日付を聞かず、直近 FALLBACK_DAYS 日分で進める。
        // 期間は候補を出す範囲だけで、上書きしてよいかは部品ごとに判定する（5.1）ので、広めでも安全。足りなければ --since
        const now = c.box.clock.now();
        since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - FALLBACK_DAYS).getTime();
        c.box.output.err(
            `[INFO] ${missing}直近 ${FALLBACK_DAYS} 日分（${shortDate(new Date(since).toISOString())} 以降）を探します。変えるときは sft pull --since 2026-12-01 のように指定します。`,
        );
    } else {
        since = parseSince(text);
        if (Number.isNaN(since)) throw new Stop(EXIT.failure, `--since が日時として読めません: ${text}`);
    }
    const base = recorded ? commit : await gitLine(c, ["merge-base", "HEAD", "origin/main"]);
    if (base === "") throw new Stop(EXIT.failure, "origin/main との共通のコミットが見つかりません。");
    return { since, base, recorded };
}

type Listed = {
    userName?: string;
    userId: string;
    entries: Entry[];
    unavailable: string[];
    failed: { type: string; reason: string }[];
};

async function listOrg(c: Ctx, work: string, org: string, types: string[]): Promise<Listed> {
    const typesFile = `${work}/types.txt`;
    const out = `${work}/list.json`;
    c.box.files.writeText(typesFile, `${types.join("\n")}\n`);
    c.log("INFO", `組織の一覧を取っています（${types.length} 種類。1〜2 分かかります）...`);
    const r = await c.box.run("node", [
        c.deps.metasyncJs,
        "list",
        "--org",
        org,
        "--types-file",
        typesFile,
        "--repo",
        ".",
        "--out",
        out,
    ]);
    if (r.code !== 0) {
        c.box.output.err(maskSecrets(r.stderr.trim()));
        throw new Stop(EXIT.failure, "組織の一覧を取得できませんでした。");
    }
    return JSON.parse(c.box.files.readText(out)) as Listed;
}

const shortDate = (date: string): string => {
    const d = new Date(date);
    if (Number.isNaN(d.getTime()) || d.getFullYear() < 2000) return "日時なし";
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function showCandidates(c: Ctx, list: readonly Candidate[]): void {
    c.box.output.out(`取り込む候補（${list.length} 件。* = 選択中）:`);
    for (const [i, x] of list.entries()) {
        const mark = x.selected ? "*" : " ";
        c.box.output.out(`  ${String(i + 1).padStart(3)} ${mark} ${label(x.entry)}  ${shortDate(x.entry.date)}`);
    }
}

/**
 * VS Code（--events）の、チェックボックスの問い文。1 行目は題、続く行は `番号. [x] 名前  日時`（[x] = 選択中、[ ] = 未選択）。
 * 拡張機能は、この形（vscode/src/menu-model.ts の checkItems）を読んで、複数選択の画面にする。答えは `=1,3`（選んだ番号。空は「なし」）
 */
function checkPrompt(list: readonly Candidate[]): string {
    const rows = list.map(
        (x, i) => `${i + 1}. [${x.selected ? "x" : " "}] ${label(x.entry)}  ${shortDate(x.entry.date)}`,
    );
    return `取り込む部品にチェックを入れてください（${list.length} 件）\n${rows.join("\n")}`;
}

/** 選択を確定する。AI 操作は、選択中の全部を取り込むかを聞く */
async function choose(c: Ctx, list: Candidate[]): Promise<Candidate[]> {
    const picked = () => list.filter((x) => x.selected);
    if (c.box.env("SF_TOOLS_AI") === "1") {
        const n = picked().length;
        if (n === 0) return [];
        const a = await c.deps.ask("pull.select", `選択中の ${n} 件を取り込みますか？`);
        if (a === "need") throw new Stop(EXIT.needAnswer);
        if (a !== "yes") throw new Stop(EXIT.failure, "中止しました。");
        return picked();
    }
    const inEvents = c.box.env(EVENTS_ENV) === "1";
    const allSelected = list.every((x) => x.selected);
    for (;;) {
        // VS Code（--events）は、チェックボックスの画面。端末は、Enter = 全部（* の付いたもの）・番号 = その番号だけ
        const line = await c.box.input.readLine(
            inEvents
                ? checkPrompt(list)
                : `取り込む部品を選びます（${list.length} 件）\n  Enter = ${allSelected ? "全部" : "* の付いたもの"}を取り込む / 番号 = その番号だけ取り込む（複数は 1,3 のように、カンマか空白で区切る） / q = 中止 > `,
        );
        if (line === null || line.toLowerCase() === "q" || line === "\u0003")
            throw new Stop(EXIT.failure, "中止しました。");
        if (line === "") return picked();
        // 画面のチェックボックスの答え（=1,3）か、端末の番号: 選んだ番号の全部で、選択を置き換える
        const chosen = line
            .replace(/^=/, "")
            .split(/[\s,]+/)
            .filter((t) => t !== "")
            .map(Number);
        if (!chosen.every((n) => Number.isInteger(n) && n >= 1 && n <= list.length)) {
            c.box.output.err(`[WARNING] 1〜${list.length} の番号を、カンマか空白で区切って入れてください: ${line}`);
            continue;
        }
        for (const [i, x] of list.entries()) x.selected = chosen.includes(i + 1);
        return picked();
    }
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function manifest(entries: readonly Entry[], api: string): string {
    const byType = new Map<string, string[]>();
    for (const e of entries) byType.set(e.type, [...(byType.get(e.type) ?? []), e.fullName]);
    const types = [...byType].map(
        ([type, names]) =>
            `    <types>\n${names.map((n) => `        <members>${xml(n)}</members>\n`).join("")}        <name>${xml(type)}</name>\n    </types>\n`,
    );
    return `<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n${types.join("")}    <version>${api}</version>\n</Package>\n`;
}

/** 一時のプロジェクトに取得して、部品ごとのファイル（プロジェクトのルートからの相対パス）を返す */
async function retrieve(
    c: Ctx,
    project: string,
    org: string,
    packages: readonly string[],
    entries: readonly Entry[],
    api: string,
): Promise<Map<string, string[]>> {
    c.box.files.writeText(`${project}/package.xml`, manifest(entries, api));
    c.log("INFO", `${entries.length} 件を、組織から取得しています...`);
    const r = await c.box.run(
        "sf",
        [
            "project",
            "retrieve",
            "start",
            "--manifest",
            "package.xml",
            "--target-org",
            org,
            "--ignore-conflicts",
            "--json",
        ],
        { cwd: project },
    );
    let files: { type?: string; fullName?: string; state?: string; filePath?: string }[] = [];
    try {
        const json = JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))) as {
            status?: number;
            result?: { files?: typeof files };
        };
        if (r.code !== 0 || json.status !== 0) throw new Error("status");
        files = json.result?.files ?? [];
    } catch {
        c.box.output.err(maskSecrets(`${r.stderr}${r.stdout}`.slice(0, 600)));
        throw new Stop(EXIT.failure, "組織からの取得に失敗しました。");
    }
    const found = new Map<string, string[]>();
    const failed: string[] = [];
    for (const f of files) {
        if (f.state === "Failed") {
            // どの部品か分からない失敗があれば、全体を止める（取れなかったファイルを、手元から消さないため）
            if (!f.type || !f.fullName)
                throw new Stop(
                    EXIT.failure,
                    "取得に失敗したファイルがあります（部品を特定できないため、何も取り込みません）。",
                );
            failed.push(`${f.type}:${f.fullName}`);
            continue;
        }
        if (!f.filePath || !f.type || !f.fullName) continue;
        const path = f.filePath.replace(/\\/g, "/");
        const at = path.startsWith(`${packages[0]}/`) ? 0 : path.lastIndexOf(`/${packages[0]}/main/default/`) + 1;
        if (at === 0 && !path.startsWith(`${packages[0]}/`)) continue;
        const rel = path.slice(at);
        if (rel.split("/").includes("..")) continue;
        const key = `${f.type}:${f.fullName}`;
        found.set(key, [...(found.get(key) ?? []), rel]);
    }
    // 一部のファイルが取れなかった部品は、丸ごと取り込まない（取れなかったファイルを、手元から消さないため）
    for (const key of [...found.keys()])
        if (failed.some((bad) => bad === key || bad.startsWith(`${key}/`))) {
            found.delete(key);
            c.log("WARNING", `${key}: 一部のファイルを取得できなかったため、取り込みません。`);
        }
    return found;
}

type Unit = {
    entry: Entry;
    /** 取得したファイル（相対パス） */
    fetched: string[];
    folder: string | null;
    /** 判定の対象のすべてのファイル */
    files: string[];
    versions: Versions[];
};

type State = Record<string, Record<string, Record<string, string | null>>>;

function readState(box: Toolbox): State {
    try {
        const data = JSON.parse(readIf(box, STATE_FILE) || "{}");
        return typeof data === "object" && data !== null ? (data as State) : {};
    } catch {
        return {};
    }
}

async function unitOf(
    c: Ctx,
    entry: Entry,
    rels: string[],
    project: string,
    start: Start,
    local: readonly string[],
    ignored: (path: string) => boolean,
): Promise<Unit> {
    const folder = folderOf(entry.type, rels);
    const files = new Set(rels);
    if (folder !== null) {
        const prefix = `${folder}/`;
        for (const f of local) if (f.startsWith(prefix) && !ignored(f)) files.add(f);
        for (const ref of ["origin/main", start.base, "HEAD"])
            for (const f of await gitList(c, ["ls-tree", "-r", "-z", "--name-only", ref, "--", prefix]))
                if (!ignored(f)) files.add(f);
    }
    const sorted = [...files].sort();
    const versions: Versions[] = [];
    for (const path of sorted) {
        versions.push({
            fetched: rels.includes(path) ? c.deps.digestFile(`${project}/${path}`) : null,
            worktree: c.deps.digestFile(path),
            head: await c.deps.digestBlob("HEAD", path),
            main: await c.deps.digestBlob("origin/main", path),
            base: await c.deps.digestBlob(start.base, path),
            history: start.recorded || (await gitLine(c, ["log", "-1", "--format=%H", "HEAD", "--", path])) !== "",
        });
    }
    return { entry, fetched: rels, folder, files: sorted, versions };
}

/** 部品のフォルダ（取得の応答の順番に頼らず、どれかがフォルダの形なら、フォルダ） */
function folderOf(type: string, rels: readonly string[]): string | null {
    for (const rel of rels) {
        const folder = bundleFolder(type, rel);
        if (folder !== null) return folder;
    }
    return null;
}

/** 手元で、同じ部品が別の場所にあるか（あれば、その場所） */
function elsewhere(rels: readonly string[], folder: string | null, local: readonly string[]): string | null {
    for (const rel of rels) {
        const tail = tailOf(folder ?? rel);
        const hit = local.find((f) =>
            folder === null
                ? f !== rel && f.endsWith(`/${tail}`)
                : f.includes(`/${tail}/`) && !f.startsWith(`${folder}/`),
        );
        if (hit !== undefined && !local.includes(rel)) return hit;
    }
    return null;
}

/** 書く内容に秘密の疑いがあるパス。検査できなければ止める */
async function scanSecrets(c: Ctx, work: string, project: string, units: readonly Unit[]): Promise<Set<string>> {
    const rows: string[] = [];
    for (const u of units)
        u.files.forEach((path, i) => {
            const v = u.versions[i] as Versions;
            // 手元と同じファイルも調べる（ターゲットファイルに足して、リリースするため）。
            // M（手元にある疑わしい文字列を除く）にできるのは、コミット済みの内容のままのファイルだけ（未コミットの秘密を通さない）
            if (v.fetched !== null) rows.push(`${v.worktree !== null && v.worktree === v.head ? "M" : "A"}\t${path}\t`);
        });
    if (rows.length === 0) return new Set();
    c.box.files.writeText(`${work}/plan.tsv`, `${rows.join("\n")}\n`);
    const args = [
        c.deps.metasyncJs,
        "scan",
        "--plan",
        `${work}/plan.tsv`,
        "--repo",
        ".",
        "--fetched",
        project,
        "--out-report",
        `${work}/scan.tsv`,
    ];
    if (c.box.files.exists(ALLOW_FILE)) args.push("--allow", ALLOW_FILE);
    const r = await c.box.run("node", args);
    if (r.code !== 0 && r.code !== 10) {
        c.box.output.err(maskSecrets(r.stderr.trim()));
        throw new Stop(EXIT.failure, "秘密情報の検査に失敗しました。何も取り込んでいません。");
    }
    if (r.code === 0) return new Set();
    c.box.output.out(maskSecrets(r.stdout.trim()));
    return new Set(
        readIf(c.box, `${work}/scan.tsv`)
            .split("\n")
            .filter(Boolean)
            .map((l) => l.split("\t")[1] ?? ""),
    );
}

async function pull(c: Ctx, o: Options, work: string): Promise<number> {
    const { box, log } = c;
    const { out } = box.output;
    if (!box.files.isDir("sf-tools")) throw new Stop(EXIT.failure, "force-* のフォルダで実行してください。");
    const project = readProject(box);
    // 秘密の検査（lib/metasync.js scan）と置き場所の判断が、パッケージのフォルダ 1 つを前提にする
    if (project.packages.length > 1)
        throw new Stop(
            EXIT.failure,
            "sfdx-project.json のパッケージのフォルダが 2 つ以上あるプロジェクトは、sft pull の対象外です。",
        );
    const branch = await gitLine(c, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const protectedBranches = branchList(readIf(box, "sf-tools/config/branches.txt") || null).branches;
    if (branch === "" || branch === "HEAD" || ["main", "staging", "develop", ...protectedBranches].includes(branch))
        throw new Stop(EXIT.failure, `ジョブのブランチで実行してください（今のブランチ: ${branch || "不明"}）。`);
    const org = await getTargetOrg(box, o.org);
    if (org === null) throw new Stop(EXIT.failure, "接続先の組織エイリアスを特定できません。");
    const kind = await orgLocalReleaseCheck(box, org);
    if (kind === 1)
        throw new Stop(
            EXIT.failure,
            `${org} は本番組織のため、取り込みません（本番の変更は、GitHub 側の定期の処理が main に取り込みます）。`,
        );
    if (kind === 3)
        throw new Stop(
            EXIT.failure,
            `${org} は共有環境（本番・staging・develop）の組織のため、取り込みません（共有環境の変更は、GitHub 側の定期の処理が main に取り込みます）。`,
        );
    if (kind === 2) throw new Stop(EXIT.failure, `${org} の組織の種類を確認できないため、取り込みません。`);
    log("INFO", `接続先組織: ${org}・ブランチ: ${branch}`);
    log("INFO", "origin の最新を取り込んでいます（git fetch）...");
    if ((await git(c, ["fetch", "origin"])).code !== 0)
        throw new Stop(EXIT.failure, "git fetch origin が失敗しました。最新の main と比べられないため、止めます。");
    const start = await resolveStart(c, branch, o.since);
    log("INFO", `対象の期間: ${shortDate(new Date(start.since).toISOString())} 以降`);

    const metadata = readIf(box, "sf-tools/config/metadata.txt");
    if (metadata === "" && o.type === "") throw new Stop(EXIT.failure, "sf-tools/config/metadata.txt がありません。");
    const types = pullTypes(
        metadata,
        box.files.readText(`${c.deps.configDir}/pull-children.txt`),
        readIf(box, "sf-tools/config/pull-exclude.txt"),
        o.type,
    );
    if (types.length === 0) throw new Stop(EXIT.failure, "調べる種類がありません。");
    const listed = await listOrg(c, work, org, types);
    if (listed.userName) log("INFO", `接続中のユーザー: ${listed.userName}`);
    if (listed.failed.length > 0)
        log("WARNING", `調べられなかった種類: ${listed.failed.map((f) => f.type).join("、")}`);

    const sorted = classify(listed.entries, listed.userId, start.since, o.type !== "");
    const { older } = sorted;
    const displayOnly = [...sorted.displayOnly];
    const candidates = sorted.candidates.filter((x) => {
        if (!project.splitPermissionSets || x.entry.type !== "PermissionSet") return true;
        displayOnly.push({ entry: x.entry, reason: "分解の設定で複数のファイルになるため、手で取り込んでください" });
        return false;
    });
    if (displayOnly.length > 0) {
        out(`表示だけ（取り込みません。${displayOnly.length} 件）:`);
        for (const d of displayOnly) out(`  - ${label(d.entry)}: ${d.reason}`);
    }
    if (older > 0)
        out(`期間より前に、あなたが更新した部品が ${older} 件あります。含めるには --since を指定してください。`);
    const targetFile = `sf-tools/release/${branch}/deploy-target.txt`;
    const mine = [
        ...contentLines(readIf(box, targetFile)).map((l) => l.trim()),
        ...(await gitList(c, ["diff", "--name-only", "-z", "origin/main...HEAD"])),
    ];
    const dirs = parseMetadataDirs(box.files.readText(`${c.deps.configDir}/metadata-dirs.txt`));
    for (const e of overwrittenByOthers(listed.entries, listed.userId, start.since, mine, dirs))
        log("WARNING", `他の人が後から保存しています: ${label(e)}`);
    out(
        "日時で見分けられないもの: カスタムメタデータのレコード（--type CustomMetadata）・権限セット（--type PermissionSet）。まとめの種類と翻訳は、手で取り込みます。",
    );
    if (candidates.length === 0) {
        log("INFO", "取り込む候補はありません。組織で保存したユーザーと、接続中のユーザーが同じかを確かめてください。");
        return EXIT.ok;
    }
    showCandidates(c, candidates);
    if (o.dryRun) return EXIT.ok;
    const chosen = (await choose(c, candidates)).map((x) => x.entry);
    if (chosen.length === 0) {
        log("INFO", "何も選ばれていないので、終わります。");
        return EXIT.ok;
    }

    const temp = `${work}/project`;
    box.files.makeDir(temp);
    for (const p of project.packages) box.files.makeDir(`${temp}/${p}`);
    box.files.writeText(`${temp}/sfdx-project.json`, project.text);
    const found = await retrieve(c, temp, org, project.packages, chosen, project.api);
    const local = await gitList(c, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    const state = readState(box);
    const ignored = ignoreMatcher(readIf(box, ".forceignore"));

    const skipped: string[] = [];
    const conflicts: string[] = [];
    const copies: Unit[] = [];
    const appends: Unit[] = [];
    let same = 0;
    for (const entry of chosen) {
        let rels = found.get(label(entry)) ?? [];
        if (entry.type === "CustomObject") rels = rels.filter((r) => r.endsWith(".object-meta.xml"));
        if (rels.length === 0) {
            skipped.push(`${label(entry)}: 組織から取得できませんでした`);
            continue;
        }
        rels = rels.filter((r) => !ignored(r));
        if (rels.length === 0) {
            skipped.push(`${label(entry)}: .forceignore で除外しています`);
            continue;
        }
        const other = elsewhere(rels, folderOf(entry.type, rels), local);
        if (other !== null) {
            conflicts.push(`${label(entry)}: 手元では別の場所にあります（${other}）`);
            continue;
        }
        const unit = await unitOf(c, entry, rels, temp, start, local, ignored);
        const existing = unit.versions.some((v) => v.main !== null || v.base !== null);
        const record = state[branch]?.[label(entry)];
        const unchangedInOrg =
            record !== undefined &&
            unit.files.every((path, i) => (unit.versions[i] as Versions).fetched === (record[path] ?? null));
        const verdict = judge(unit.versions, start.recorded, unchangedInOrg);
        if (verdict === "exclude") {
            same++;
            continue;
        }
        if (verdict === "keep") {
            skipped.push(`${label(entry)}: 組織は前回の取り込みから変わっていないので、手元の直しを残しました`);
            continue;
        }
        if (NEW_ONLY.has(entry.type) && existing) {
            skipped.push(
                `${label(entry)}: ${entry.type === "PermissionSet" ? "既にある権限セットは、他の人の行が混ざるため取り込みません" : "既にあるオブジェクトの本体は、配下の部品が全部リリースに含まれるため取り込みません"}`,
            );
            if (entry.type === "PermissionSet")
                for (const path of unit.fetched) {
                    const diff = lineDiff(readIf(box, path), box.files.readText(`${temp}/${path}`));
                    skipped.push(`    手元との差分: 増えた行 ${diff.added.length}・減った行 ${diff.removed.length}`);
                    for (const l of diff.added.slice(0, 10)) skipped.push(`      + ${maskSecrets(l)}`);
                    for (const l of diff.removed.slice(0, 10)) skipped.push(`      - ${maskSecrets(l)}`);
                }
            continue;
        }
        if (verdict === "deleted")
            conflicts.push(
                `${label(entry)}: 手元で消した部品です。取り込むなら、git で元に戻してから、もう一度 pull してください`,
            );
        else if (verdict === "append") appends.push(unit);
        else copies.push(unit);
    }

    const suspects = await scanSecrets(c, work, temp, [...copies, ...appends]);
    const clean = (u: Unit) => {
        const bad = u.files.find((f) => suspects.has(f));
        if (bad !== undefined) skipped.push(`${label(u.entry)}: 秘密の疑いがあります（${bad}）`);
        return bad === undefined;
    };
    const safe = copies.filter(clean);
    const appended = appends.filter(clean);

    const replacedMine: string[] = [];
    const others: string[] = [];
    const unsaved: string[] = [];
    for (const u of safe) {
        const record = state[branch]?.[label(u.entry)];
        const notes = u.files.map((path, i) => replaced(u.versions[i] as Versions, start.recorded, record?.[path]));
        if (notes.some((n) => n.mine)) replacedMine.push(label(u.entry));
        if (notes.some((n) => n.others)) others.push(label(u.entry));
        unsaved.push(...u.files.filter((_, i) => notes[i]?.unsaved));
    }
    // 控えは、1 つも上書きしないうちに、全部残す（途中で失敗しても、手元の直しは消えていない）
    const backup = `${BACKUP_DIR}/${stamp(box.clock.now())}`;
    for (const path of unsaved) c.deps.copyFile(path, `${backup}/${path}`);

    for (const u of safe) {
        u.files.forEach((path, i) => {
            const v = u.versions[i] as Versions;
            if (v.fetched === null) box.files.removeFile(path);
            else if (v.fetched !== v.worktree) c.deps.copyFile(`${temp}/${path}`, path);
        });
    }
    // 手元と同じだったもの（デプロイしたまま）も記録する。次に、組織で変わったかを見分けるため
    for (const u of [...safe, ...appended]) {
        const record = Object.fromEntries(u.files.map((path, i) => [path, (u.versions[i] as Versions).fetched]));
        state[branch] = { ...(state[branch] ?? {}), [label(u.entry)]: record };
    }
    if (safe.length + appended.length > 0) {
        box.files.makeDir("sf-tools/logs");
        box.files.writeText(STATE_FILE, `${JSON.stringify(state, null, 1)}\n`);
    }

    const done = [...safe, ...appended];
    out(
        `取り込み: ${safe.length} 件・手元と同じ（追記だけ）: ${appended.length} 件・main か開始時と同じ（対象外）: ${same} 件`,
    );
    for (const u of safe) out(`  ✔ ${label(u.entry)}`);
    for (const s of skipped) out(`  - ${s}`);
    for (const s of conflicts) out(`  ✖ 衝突 ${s}`);
    if (replacedMine.length > 0)
        log("WARNING", `手元の直しを、組織の内容で置き換えました。差分を確かめてください: ${replacedMine.join("、")}`);
    if (unsaved.length > 0)
        log("INFO", `コミットしていなかった手元の直しは、控えを残しました（${unsaved.length} ファイル）: ${backup}/`);
    if (others.length > 0)
        log(
            "WARNING",
            `main でも変わっている部品です。ほかの人の変更が消えていないか、差分で必ず確かめてください: ${others.join("、")}`,
        );
    for (const u of done) {
        const main = u.fetched.find((f) => f.endsWith(".flow-meta.xml"));
        if (u.entry.type === "Flow" && main !== undefined) {
            const status = flowStatus(box.files.readText(`${temp}/${main}`));
            if (status !== "Active")
                log(
                    "WARNING",
                    `${label(u.entry)} は ${status || "状態不明"} の版を取り込みます。リリース先でも有効になりません。組織で有効にしたら、もう一度 pull してください。`,
                );
        }
    }
    if (done.some((u) => u.entry.type === "CustomField" || u.entry.type === "CustomObject"))
        log(
            "INFO",
            "項目・オブジェクトのアクセス権は、一緒に取り込まれません。必要なら、権限セットなどを直してください。",
        );
    if (done.some((u) => u.entry.type === "PermissionSet"))
        log("INFO", "権限セットの行が指す部品が、リリース先にあるかを、コミットの前に確かめてください。");

    let checkFailed = false;
    if (done.length > 0) {
        const dir = `sf-tools/release/${branch}`;
        const file = targetFile;
        const before = box.files.exists(file) ? box.files.readText(file) : "[files]\n\n[members]\n";
        const result = appendTargets(
            before,
            done.flatMap((u) => targetPaths(u.entry.type, u.fetched, u.folder)),
        );
        if (result.added.length > 0) {
            box.files.makeDir(dir);
            box.files.writeText(file, result.text);
        }
        const added = result.added.length;
        const note = added > 0 ? `${file} に ${added} 行を追記しました。` : `${file} への追記はありません。`;
        log("SUCCESS", `${note}コミットの前に、差分を確かめてください。`);
        checkFailed = checkTargets(box, file, `${dir}/remove-target.txt`, c.deps.capability()) > 0;
    }
    if (checkFailed) return EXIT.failure;
    return conflicts.length > 0 ? PULL_CONFLICT : EXIT.ok;
}

/** sft pull の本体。終了コードを返す */
export async function runPull(args: readonly string[], box: Toolbox, deps: PullDeps): Promise<number> {
    const log = (level: string, text: string) => box.output.err(`[${level}] ${text}`);
    let work = "";
    try {
        const options = parseArgs(args);
        log("HEADER", "組織で作った部品を取り込みます (sft pull)");
        work = deps.makeTempDir().replace(/\\/g, "/");
        return await pull({ box, deps, log }, options, work);
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (e.message !== "") log("ERROR", e.message);
        return e.code;
    } finally {
        if (work !== "") deps.removeDir(work);
    }
}
