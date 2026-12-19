/**
 * sft job: 作業用のブランチを GitHub に作り、ジョブフォルダにクローンして、ランチャーを開く。
 * 作業フォルダ（~/sft-work。移るのは src/commands/job.ts）の中で動く。オーナーの権限の確認はしない（開発者が毎日使うため。読み書きの権限は GitHub が確かめる）。
 * AI 操作（SF_TOOLS_AI=1）では、gh のログインもランチャーも動かさず、クローンまでで終わる（doc/design/ai-operation-design.md 7.2）。
 * 質問の名前: job.resume（途中のジョブのフォルダがあるとき）・job.existing（同名のブランチがあるとき）・job.create（最後の確認）。
 * 答えがなければ 20（ブランチの作成・クローンの前）。
 * プロジェクトの特定: 引数 → 作業フォルダのクローン（1 種類なら自動・複数なら番号で選ぶ）→ 対話（オーナーは gh の候補から、XXXX は入力と確認）。
 * ジョブ名: --name か、入力（使えない名前・別の中身の同名のフォルダ・N のときは聞き直す。--name のときは中断）。
 * 途中のジョブの続き: 同名のフォルダが、このリポジトリの、同じ名前のブランチのクローンなら、続けるかを聞き、作り直さずに、そのまま
 * ランチャーの手順へ進む（フォルダは、自動では消さない。作業中の変更を失わないため）。
 * ブランチを新しく作ったときは、始めた日時とコミットを git の設定に残す（sft pull が使う）。
 * AI 操作では、対話の代わりに確認待ち（名前なし。20）で止まる（AI は --project・--owner・--name を付けて動かす）。
 * gh が未認証なら、gh auth login は動かさず、事実を出して止める。クローンのあとは、クローン先で sft（引数なし）を打つのと同じ手順（版の固定の確認・中の版への受け渡し → 起動の準備とランチャー。src/io/job-deps.ts）
 *
 * @packageDocumentation
 */

import { cloneMatchesRepo } from "../project/admin-clone.ts";
import type { Ask } from "../shared/ai-answers.ts";
import { ghOwnerCandidates } from "../shared/gh-identity.ts";
import { normalizeProjectName } from "../shared/identity.ts";
import { discoverClones } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** 人に聞く部品（画面。src/ui/prompt.ts）。中断は "quit"（Ctrl+C も含む） */
export type JobPrompts = {
    text: (prompt: string) => Promise<string | "quit">;
    choose: (title: string, items: readonly string[]) => Promise<number | "quit">;
};

/** sft job が使う部品（質問・今いるフォルダ・クローン先でのランチャーの起動） */
export type JobDeps = {
    prompts: JobPrompts;
    /** 今いるフォルダの名前（admin・force-* なら止める） */
    folderName: string;
    /** 今いるフォルダの絶対パス（表示用） */
    cwd: string;
    /** クローン先で、組織に接続してランチャーを開く（sft の引数なしと同じ。閉じるまで戻らない）。戻り値は終了コード。起動できなければ null */
    startLauncher: (repoDir: string) => Promise<number | null>;
};

const OWNER_RE = /^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const JOB_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,49}$/;
const RESERVED_JOB_NAMES = ["main", "staging", "develop", "admin"];

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

function parseArgs(args: readonly string[]): { owner: string; project: string; name: string } {
    const got = { owner: "", project: "", name: "" };
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        const v = args[i + 1] ?? "";
        const key = a === "--owner" ? "owner" : a === "--project" ? "project" : a === "--name" ? "name" : null;
        if (key === null)
            throw new Stop(
                1,
                `不明なオプションです: ${a}\n使い方: sft job [--project XXXX] [--owner OWNER] [--name ジョブ名]`,
            );
        if (v === "") throw new Stop(1, `${a} に値を指定してください。`);
        got[key] = v;
        i++;
    }
    return got;
}

/** ジョブ名を使えるか（使えなければ理由） */
export function jobNameProblem(name: string): string | null {
    if (!JOB_RE.test(name))
        return "無効なジョブ名です。英数字・ハイフン・アンダースコアのみ使用可能です（例: JOB-20260323）";
    if (RESERVED_JOB_NAMES.includes(name))
        return `この名前は、環境ブランチ・管理者用のブランチの名前のため、使えません: ${name}`;
    return null;
}

async function gh(box: Toolbox, args: string[]) {
    return box.run("gh", args).catch(() => null);
}

/** AI 操作で、対話の代わりに止まる（確認待ち・名前なし） */
function needInput(box: Toolbox, question: string): never {
    box.output.err(`[確認待ち] (名前なし): ${question}`);
    throw new Stop(20, "");
}

async function askText(box: Toolbox, deps: JobDeps, question: string): Promise<string> {
    if (box.env("SF_TOOLS_AI") === "1") needInput(box, question);
    const v = await deps.prompts.text(`  ${question}`);
    if (v === "quit") throw new Stop(1, "中断しました。");
    return v;
}

async function askChoice(box: Toolbox, deps: JobDeps, title: string, items: readonly string[]): Promise<number> {
    if (box.env("SF_TOOLS_AI") === "1") needInput(box, title);
    const v = await deps.prompts.choose(title, items);
    if (v === "quit") throw new Stop(1, "中断しました。");
    return v;
}

/** オーナーと XXXX を決める（引数 → 作業フォルダの直下のジョブフォルダにある force-* のクローンの origin → 対話） */
async function resolveIdentity(
    box: Toolbox,
    deps: JobDeps,
    ask: Ask,
    owner: string,
    project: string,
): Promise<{ owner: string; project: string }> {
    if (owner !== "" && !OWNER_RE.test(owner)) throw new Stop(1, `--owner の形が正しくありません: ${owner}`);
    let name = "";
    if (project !== "") {
        const n = normalizeProjectName(project);
        if (n === null) throw new Stop(1, `--project の形が正しくありません: ${project}`);
        name = n;
    }
    if (owner !== "" && name !== "") return { owner, project: name };
    const clones = (await discoverClones(box, "."))
        // GitHub は大文字と小文字を区別しない
        .filter((c) => owner === "" || c.owner.toLowerCase() === owner.toLowerCase())
        .filter((c) => name === "" || c.repo.toLowerCase() === `force-${name}`.toLowerCase());
    if (clones.length === 1) {
        const c = clones[0] as { owner: string; repo: string };
        return { owner: c.owner, project: c.repo.slice("force-".length) };
    }
    if (clones.length > 1) {
        const i = await askChoice(
            box,
            deps,
            "このフォルダのクローンから、プロジェクトを選んでください:",
            clones.map((c) => `${c.owner}/${c.repo}`),
        );
        const c = clones[i] as { owner: string; repo: string };
        return { owner: c.owner, project: c.repo.slice("force-".length) };
    }
    // 対話: 決まっていない項目だけ聞く
    if (owner === "") {
        const candidates = await ghOwnerCandidates(box, "member");
        if (candidates.length === 1) owner = candidates[0] as string;
        else if (candidates.length > 1)
            owner = candidates[await askChoice(box, deps, "GitHub のオーナーを選んでください:", candidates)] as string;
        else {
            for (;;) {
                const v = await askText(box, deps, "GitHub のオーナー（組織名またはユーザー名）: ");
                if (OWNER_RE.test(v)) {
                    owner = v;
                    break;
                }
                box.output.err(`[WARNING] オーナーの形が正しくありません: ${v}`);
            }
        }
    }
    while (name === "") {
        const v = await askText(box, deps, "プロジェクト名（force-XXXX の XXXX）: ");
        const n = normalizeProjectName(v);
        if (n === null) {
            box.output.err(`[WARNING] プロジェクト名の形が正しくありません: ${v}`);
            continue;
        }
        if (await confirm(ask, "", `プロジェクト: ${owner}/force-${n} でよろしいですか？`)) name = n;
    }
    return { owner, project: name };
}

async function confirm(ask: Ask, name: string, question: string): Promise<boolean> {
    const a = await ask(name, question);
    if (a === "need") throw new Stop(20, "");
    if (a === "quit" || a === "interrupted") throw new Stop(1, "中断しました。");
    return a === "yes";
}

/** ジョブを始めた日時とコミットを、クローンの git の設定に残す（sft pull の対象の期間。失敗しても、ジョブは続ける） */
async function recordStart(box: Toolbox, repoDir: string, branch: string): Promise<void> {
    const git = (args: string[]) => box.run("git", ["-C", repoDir, ...args]).catch(() => null);
    const head = await git(["rev-parse", "HEAD"]);
    const sha = head?.code === 0 ? head.stdout.trim() : "";
    const saved =
        sha !== "" &&
        (await git(["config", `branch.${branch}.sftStarted`, box.clock.now().toISOString()]))?.code === 0 &&
        (await git(["config", `branch.${branch}.sftStartCommit`, sha]))?.code === 0;
    if (!saved)
        box.output.err("[WARNING] ジョブを始めた記録を残せませんでした。sft pull では --since を指定してください。");
}

async function job(args: readonly string[], box: Toolbox, deps: JobDeps, ask: Ask): Promise<number> {
    const { out, err } = box.output;
    const arg = parseArgs(args);
    const ai = box.env("SF_TOOLS_AI") === "1";
    if (deps.folderName === "admin" || deps.folderName.startsWith("force-")) {
        throw new Stop(
            1,
            `sft job は ${deps.folderName} フォルダからは実行できません。作業フォルダ（ジョブフォルダを置く場所）に移動して実行してください。`,
        );
    }
    const id = await resolveIdentity(box, deps, ask, arg.owner, arg.project);
    const repoName = `force-${id.project}`;
    const full = `${id.owner}/${repoName}`;
    err("[INFO] GitHub CLI の認証状態を確認中...");
    const auth = await gh(box, ["auth", "status"]);
    if (auth === null || auth.code !== 0) {
        throw new Stop(
            1,
            ai
                ? "GitHub CLI が未認証です。"
                : "GitHub CLI が未認証です。gh auth login を実行してから、もう一度実行してください。",
        );
    }
    err(`[INFO] GitHub オーナー: ${id.owner}・リポジトリ名: ${repoName}`);
    const view = await gh(box, ["repo", "view", full, "--json", "name"]);
    if (view === null || view.code !== 0) {
        err(
            "[WARNING] プロジェクト名（force-XXXX の XXXX）とオーナーが、正しいか確認してください。指定して実行する場合: sft job --project XXXX --owner OWNER",
        );
        throw new Stop(1, `リポジトリが見つかりません: ${full}`);
    }
    // ジョブ名: --name なら 1 回だけ確かめる（合わなければ中断）。入力なら、合うまで聞き直す
    let jobName = "";
    let useExisting = false;
    let resume = false;
    if (arg.name === "") err("[INFO] ジョブ名を入力してください。（例: JOB-20260323 / q で中断）");
    for (;;) {
        const candidate = arg.name !== "" ? arg.name : await askText(box, deps, "ジョブ名：");
        let problem = jobNameProblem(candidate);
        const dir = `${candidate}/${repoName}`;
        // ブランチを作ったあとで、フォルダを作れずに止まらないようにする
        if (problem === null && box.files.exists(candidate) && !box.files.isDir(candidate))
            problem = `同じ名前のファイルがあるため、フォルダを作れません: ${deps.cwd}/${candidate}`;
        if (problem === null && box.files.exists(dir)) {
            const clone = await jobClone(box, dir, full, candidate);
            if (clone === candidate) {
                err(`[INFO] 途中のジョブがあります: ${deps.cwd}/${dir}`);
                if (await confirm(ask, "job.resume", "このフォルダで、続けますか？")) {
                    jobName = candidate;
                    resume = true;
                    break;
                }
                if (arg.name !== "") throw new Stop(1, "中断しました。");
                err("[INFO] 別のジョブ名を入力してください。");
                continue;
            }
            problem =
                clone !== null && clone.toLowerCase() === candidate.toLowerCase()
                    ? `大文字・小文字だけが違うジョブのフォルダがあります。ジョブ名を ${clone} にして、実行してください`
                    : `同名のフォルダがすでに存在します（このジョブのコピーではないか、クローンが途中で止まっています）: ${deps.cwd}/${candidate}。残したい変更がないことを確かめて、削除してから、もう一度実行してください`;
        }
        if (problem !== null) {
            if (arg.name !== "") throw new Stop(1, problem);
            err(`[WARNING] ${problem}`);
            continue;
        }
        err("[INFO] GitHub ブランチの存在を確認中...");
        const branch = await gh(box, ["api", `repos/${full}/branches/${candidate}`]);
        if (branch !== null && branch.code === 0) {
            err(`[WARNING] GitHub 上に、すでに同名のブランチがあります: ${candidate}`);
            const last = await gh(box, [
                "api",
                `repos/${full}/branches/${candidate}`,
                "--jq",
                '.commit.commit.author.name + " / " + .commit.commit.author.date',
            ]);
            if (last !== null && last.code === 0 && last.stdout.trim() !== "")
                err(`[INFO]   最後のコミット: ${last.stdout.trim()}`);
            err(
                "[INFO]   自分が作った、clone に失敗したジョブなら、このブランチを使って、続けられます。ほかの人のジョブなら、N で、別のジョブ名にしてください。",
            );
            if (!(await confirm(ask, "job.existing", "このブランチを使って、続けますか？"))) {
                if (arg.name !== "") throw new Stop(1, "中断しました。");
                err("[WARNING] 別のジョブ名を入力してください。");
                continue;
            }
            useExisting = true;
        }
        jobName = candidate;
        break;
    }
    const repoDir = `${jobName}/${repoName}`;
    if (resume) return openLauncher(box, deps, ai, repoDir, jobName);
    out("  --------------------------------------------------");
    out(`  ジョブ名   : ${jobName}`);
    out(`  ブランチ   : ${jobName}（${full} ${useExisting ? "の、すでにあるブランチを使う" : "から作成"}）`);
    out(`  クローン先 : ${deps.cwd}/${repoDir}`);
    out("  --------------------------------------------------");
    if (!(await confirm(ask, "job.create", "▶ よろしいですか？"))) throw new Stop(1, "中断しました。");

    if (!useExisting) {
        const base = await gh(box, ["api", `repos/${full}/branches/main`, "--jq", ".commit.sha"]);
        const sha = base?.stdout.trim() ?? "";
        if (base === null || base.code !== 0 || !/^[0-9a-f]{40}$/.test(sha))
            throw new Stop(1, "分岐元ブランチ（main）が見つかりません。");
        err(`[INFO] ジョブブランチを作成中: ${jobName}（分岐元: main）`);
        const made = await gh(box, [
            "api",
            `repos/${full}/git/refs`,
            "--method",
            "POST",
            "--field",
            `ref=refs/heads/${jobName}`,
            "--field",
            `sha=${sha}`,
        ]);
        if (made === null || made.code !== 0) throw new Stop(1, `ジョブブランチの作成に失敗しました: ${jobName}`);
        err(`[SUCCESS] ジョブブランチを作成しました: ${jobName}`);
    }
    box.files.makeDir(jobName);
    err(`[INFO] リポジトリをクローン中（ブランチ: ${jobName}）...`);
    // core.longpaths: Windows のパスの長さの上限（260 文字）対策。クローン先の設定に残り、以降の git にも効く
    const clone = await box
        .run("git", [
            "clone",
            "-c",
            "core.longpaths=true",
            "--branch",
            jobName,
            `https://github.com/${full}.git`,
            repoDir,
        ])
        .catch(() => null);
    if (clone === null || clone.code !== 0) throw new Stop(1, "クローンに失敗しました。");
    err(`[SUCCESS] クローン完了: ${deps.cwd}/${repoDir}`);
    if (!useExisting) await recordStart(box, repoDir, jobName);
    return openLauncher(box, deps, ai, repoDir, jobName);
}

/**
 * フォルダが、そのリポジトリの、クローンし終えたコピーなら、いるブランチの名前（そうでなければ null）。
 * 親のリポジトリを読まないように、フォルダ自身がリポジトリの一番上であることと、HEAD のコミットがあることを確かめる
 */
async function jobClone(box: Toolbox, dir: string, full: string, jobName: string): Promise<string | null> {
    const [owner = "", repo = ""] = full.split("/");
    if (!(await cloneMatchesRepo(box, dir, owner, repo))) return null;
    const read = async (args: string[]): Promise<string | null> => {
        const r = await box.run("git", ["-C", dir, ...args]).catch(() => null);
        return r !== null && r.code === 0 ? r.stdout.trim() : null;
    };
    if ((await read(["rev-parse", "--show-prefix"])) !== "") return null;
    if ((await read(["rev-parse", "--verify", "--quiet", "HEAD"])) === null) return null;
    const head = await read(["symbolic-ref", "--short", "HEAD"]);
    // 大文字・小文字だけが違う名前は、呼び出し側が案内する
    return head !== null && head.toLowerCase() === jobName.toLowerCase() ? head : null;
}

/** クローン先で、ランチャーの手順へ進む。AI 操作では、開かずに終わる */
async function openLauncher(
    box: Toolbox,
    deps: JobDeps,
    ai: boolean,
    repoDir: string,
    jobName: string,
): Promise<number> {
    const err = (l: string) => box.output.err(l);
    if (ai) {
        err(`[SUCCESS] ジョブの準備ができました: ${deps.cwd}/${repoDir}`);
        err("[INFO] ランチャー（sft）は、人がそのフォルダで実行します（AI 操作では動かしません）。");
        return 0;
    }
    if ((await deps.startLauncher(repoDir)) === 0) return 0;
    // 本人が中断した場合も、ここに来る。失敗の理由は、上の表示に出ている
    err(
        `[INFO] ジョブの準備は、途中で終わりました。続けるときは、もう一度 sft job を実行して、同じジョブ名（${jobName}）を入力してください。`,
    );
    return 1;
}

/** sft job の本体。作業用のブランチを作り、ジョブフォルダにクローンして、ランチャーを開く。終了コードを返す */
export async function runJob(args: readonly string[], box: Toolbox, deps: JobDeps, ask: Ask): Promise<number> {
    try {
        return await job(args, box, deps, ask);
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
