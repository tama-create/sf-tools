/**
 * sft project create の共通の部品: 状態ファイル（admin/.sf-init-XXXX.env）と進捗ファイル（.progress）・Phase に渡すもの・止め方。
 * 状態ファイルの形は、KEY="値" の行（既存の管理者用フォルダを、そのまま続きから使えるように）。
 * 同じキーが何度も出るときは、最後の行の値（source で読める形のため）。
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import type { DoctorDeps } from "./doctor.ts";
import type { EcaDeps } from "./eca.ts";
import type { HookInstallDeps } from "./hook-install.ts";

/** プロジェクトの作成を、決めた終了コードで止めるための例外（code は sft の終了コード。message は画面に出す） */
export class CreateStop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

/** 人に聞く部品（画面。src/ui/prompt.ts）。中断（q・Ctrl+C・入力の終わり）は "quit" */
export type CreatePrompts = {
    /** 空でない 1 行（read_or_quit） */
    text: (prompt: string) => Promise<string | "quit">;
    /** 1 行（空も返す。入力の終わりは null） */
    line: (prompt: string) => Promise<string | null>;
    /** キー 1 つ（valid に合うまで聞き直す。q は呼ぶ側が扱う） */
    key: (prompt: string, valid: RegExp) => Promise<string | "quit">;
    /** 表示しない入力（* で表示）。空は聞き直す */
    secret: (prompt: string) => Promise<string | "quit">;
    /** Enter を待つ（q・入力の終わりは false） */
    enter: (prompt: string) => Promise<boolean>;
    /** 番号で選ぶ（0 から） */
    choose: (title: string, items: readonly string[]) => Promise<number | "quit">;
};

/** プロジェクトの作成が使う、外との出入りの一式（ECA の部品に、画面での質問・場所・版・プロセスの確認などを足したもの） */
export type CreateDeps = EcaDeps & {
    prompts: CreatePrompts;
    home: string;
    /** 実行した場所（作業フォルダ）の絶対パス */
    cwd: string;
    /** force-* の雛形（sf-tools の templates/） */
    templatesDir: string;
    /** .gitmessage の雛形（sf-tools の config/install/gitmessage） */
    gitmessageFile: string;
    doctor: Pick<DoctorDeps, "releaseTemplateDir" | "platform" | "isExecutable"> & HookInstallDeps;
    openBrowser: (url: string) => Promise<void>;
    pid: number;
    pidAlive: (pid: number) => boolean;
    /** ファイルがないときだけ作る（あれば false）。ロックに使う。省くと、ふつうに書く（テスト） */
    createExclusive?: (path: string, text: string) => boolean;
    /** 中身が expected のときだけ消す（名前を替えて、自分のものにしてから確かめる）。省くと、読み直して消す */
    removeStale?: (path: string, expected: string) => void;
    /** 標準入力が端末か（動作の確認を聞くか） */
    interactive: boolean;
    /** この sft の版（進捗に書く。版が違えば、続きから再開しない） */
    version: string;
    /** ファイルを自分だけが読めるようにする（Windows では何もしない） */
    restrict: (path: string) => void;
};

/** Phase に渡すもの。admin は admin/ の中で動く道具の箱（状態ファイルは admin からの相対） */
export type CreateCtx = {
    admin: Toolbox;
    deps: CreateDeps;
    ask: Ask;
    owner: string;
    project: string;
    /** admin/ の絶対パス */
    adminDir: string;
    envFile: string;
    progressFile: string;
    /** Phase 10 の段階ごとの再開を使うか（--only のときは使わない） */
    tierResume: boolean;
};

/** 状態ファイル（KEY="値" の行）の名前。プロジェクトごとに 1 つ */
export const envFileName = (project: string) => `.sf-init-${project}.env`;
/** 進捗ファイル（どの Phase まで済んだか）の名前。プロジェクトごとに 1 つ */
export const progressFileName = (project: string) => `.sf-init-${project}.progress`;
/** 二重起動を防ぐロックのフォルダの名前。プロジェクトごとに 1 つ */
export const lockDirName = (project: string) => `.sf-init-${project}.lock`;

/** KEY="値" の行を読む（最後の行が勝つ。前後の " と CR は除く） */
export function parseKv(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const raw of text.split("\n")) {
        const line = raw.replace(/\r$/, "");
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
        if (m) out[m[1] as string] = (m[2] as string).replace(/^"/, "").replace(/"$/, "");
    }
    return out;
}

/** 状態ファイルの 1 行（KEY="値" と改行）を作る */
export const kvLine = (key: string, value: string) => `${key}="${value}"\n`;

/** 状態ファイルを読んで、キーと値の対応にする（ファイルがなければ空） */
export function readKv(box: Toolbox, file: string): Record<string, string> {
    try {
        return box.files.exists(file) ? parseKv(box.files.readText(file)) : {};
    } catch {
        return {};
    }
}

/** 状態ファイルの値。必要なキーがなければ止める */
export function state(ctx: CreateCtx, ...required: string[]): Record<string, string> {
    const s = readKv(ctx.admin, ctx.envFile);
    for (const k of required)
        if ((s[k] ?? "") === "")
            throw new CreateStop(1, `${k} が未設定です。Phase 2 が完了しているか確認してください。`);
    return s;
}

/** 状態ファイルへ、KEY="値" の行を足す。書けなければ止める */
export function appendState(ctx: CreateCtx, key: string, value: string): void {
    try {
        ctx.admin.files.appendText(ctx.envFile, kvLine(key, value));
    } catch {
        throw new CreateStop(1, `状態ファイルに書き込めません: ${ctx.adminDir}/${ctx.envFile}`);
    }
}

/** 状態ファイルから、名前が合う行を消す（Token の値を残さないため） */
export function dropStateLines(box: Toolbox, file: string, match: RegExp): void {
    if (!box.files.exists(file)) return;
    const text = box.files.readText(file);
    const kept = text
        .split("\n")
        .filter((l) => !match.test(l))
        .join("\n");
    if (kept !== text) box.files.writeText(file, kept);
}

/** はい・いいえを聞く。はい なら true。確認待ち（AI 操作）は終了コード 20、中断は 1 で止める */
export async function confirmYes(ask: Ask, question: string, stopMessage = "中断しました。"): Promise<boolean> {
    const a = await ask("", question);
    if (a === "need") throw new CreateStop(20, "");
    if (a === "quit" || a === "interrupted") throw new CreateStop(1, stopMessage);
    return a === "yes";
}

/** コマンドを動かす（起動できないときは null） */
export async function exec(box: Toolbox, cmd: string, args: string[], options: Parameters<Toolbox["run"]>[2] = {}) {
    return box.run(cmd, args, options).catch(() => null);
}

/** コマンドを動かし、失敗なら止める。戻り値は標準出力（CR は除く） */
export async function must(
    box: Toolbox,
    cmd: string,
    args: string[],
    message: string,
    options: Parameters<Toolbox["run"]>[2] = {},
) {
    const r = await exec(box, cmd, args, options);
    if (r === null || r.code !== 0) throw new CreateStop(1, message);
    return r.stdout.replace(/\r/g, "");
}

/** 日時（YYYY-MM-DD HH:MM） */
export function minuteText(d: Date): string {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** JWT の鍵の置き場所（~/.sf-jwt/<リポジトリ名>/）のうち、リンクになっているもの。なければ null（リンクの先の鍵を、登録しないため） */
export function linkedKeyPath(box: Toolbox, home: string, repoName: string): string | null {
    const dir = `${home}/.sf-jwt/${repoName}`;
    const paths = [`${home}/.sf-jwt`, dir, `${dir}/server.key`, `${dir}/server.crt`];
    return paths.find((p) => box.files.isLink?.(p)) ?? null;
}
