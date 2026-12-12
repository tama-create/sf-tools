// tests/e2e/session.ts - e2e の、sf の「ログインの状態」に触れる部品（認証 URL の取得・sf のエイリアスの保存と復元・管理用ログイン）。
// tests/e2e/lib.sh の e2e_get_sfdx_auth_url / e2e_alias_dump・snapshot・restore / e2e_sf_admin_login の移し先（段階 6 の C。doc/stage6-plan.md）。
// 外のコマンドは、呼び出し側が渡す Runner（src/core/shared/toolbox.ts）だけを通す。ファイルの出入りも ctx を通す（テストで偽物にするため）。
//
// 守るもの:
//   ・sf alias list の失敗を、空の一覧と取り違えない。取り違えると、復元のときに、開発者の本物のエイリアス（prod・staging・develop など）を、すべて外してしまう
//   ・認証 URL（リフレッシュトークンを含む）は、画面・ログに出さない。失敗時の sf の出力は、伏せ字（guards.ts の maskLine）を通す
import type { Runner } from "../../src/core/shared/toolbox.ts";
import { type Env, isValidSfdxUrl, maskLine, tierAlias, tierUrl } from "./guards.ts";

export type SessionCtx = {
    run: Runner;
    env: Env;
    sleep: (ms: number) => Promise<void>;
    log: (level: string, text: string) => void;
    /** ファイルを読む（なければ null） */
    readFile: (path: string) => string | null;
    writeFile: (path: string, text: string) => void;
    removeFile: (path: string) => void;
    exists: (path: string) => boolean;
    /** 認証 URL を一時的に置くファイルを作る（名前は e2e-sfdx-url.XXXXXX の形。本人だけが読める権限）。返すのは、そのパス */
    makeTempFile: () => string;
};

type JsonObject = Record<string, unknown>;

/** sf の --json の出力から、result の下の値を取り出す。JSON として読めなければ null */
function parseJson(text: string): JsonObject | null {
    try {
        const v: unknown = JSON.parse(text);
        return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as JsonObject) : null;
    } catch {
        return null;
    }
}

/**
 * ログイン済みの組織（エイリアスまたはユーザー名）の認証 URL を返す。取得できなければ null。
 *   1. 新しい sf: sf org auth show-sfdx-auth-url（--no-prompt で、確認を省く）
 *   2. 古い sf  : sf org display --verbose（sfdxAuthUrl）。新しい sf では、値が隠されるため、形式の確認で除外する
 * 値を画面・ログに出さない（呼び出し側が、変数に受け取る）
 */
export async function getSfdxAuthUrl(ctx: SessionCtx, alias: string): Promise<string | null> {
    const read = async (args: string[]): Promise<string> => {
        const r = await ctx.run("sf", args).catch(() => null);
        const result = r === null ? null : (parseJson(r.stdout)?.result as JsonObject | undefined);
        const url = result?.sfdxAuthUrl;
        return typeof url === "string" ? url : "";
    };
    let url = await read(["org", "auth", "show-sfdx-auth-url", "--target-org", alias, "--no-prompt", "--json"]);
    if (!isValidSfdxUrl(url)) url = await read(["org", "display", "--target-org", alias, "--verbose", "--json"]);
    return isValidSfdxUrl(url) ? url : null;
}

export type AliasEntry = { alias: string; value: string };

/**
 * いまの sf のエイリアスの一覧。sf alias list の失敗・JSON として読めない出力は、null（空の一覧と取り違えない）。
 * エイリアスが 0 件のときは、空の配列（成功）
 */
export async function aliasDump(ctx: SessionCtx): Promise<AliasEntry[] | null> {
    const r = await ctx.run("sf", ["alias", "list", "--json"]).catch(() => null);
    if (r === null || r.code !== 0) return null;
    const result = parseJson(r.stdout)?.result;
    if (result === undefined) return null;
    if (!Array.isArray(result)) return null; // 配列でない出力は、空の一覧と取り違えない（復元で、既存のエイリアスを外してしまうため）
    return result.flatMap((e: unknown) => {
        const o = typeof e === "object" && e !== null ? (e as JsonObject) : {};
        return typeof o.alias === "string"
            ? [{ alias: o.alias, value: typeof o.value === "string" ? o.value : "" }]
            : [];
    });
}

/** 一覧を、1 行に 1 つ「エイリアス=値」の形にする（保存のファイルの形） */
const toLines = (entries: readonly AliasEntry[]): string => entries.map((e) => `${e.alias}=${e.value}\n`).join("");

/** 保存のファイルの形から、一覧に戻す（値の中の = は、そのまま） */
function fromLines(text: string): AliasEntry[] {
    return text
        .split("\n")
        .map((l) => l.replace(/\r$/, ""))
        .filter((l) => l !== "" && l.includes("="))
        .map((l) => ({ alias: l.slice(0, l.indexOf("=")), value: l.slice(l.indexOf("=") + 1) }));
}

/** 目印のファイル（保存に成功したときだけ作る。これがないと、復元しない） */
const okMark = (file: string): string => `${file}.ok`;

/** いまのエイリアスを、ファイルに保存する。sf alias list に失敗したら false（保存していない。呼び出し側は、中断すること） */
export async function aliasSnapshot(ctx: SessionCtx, file: string): Promise<boolean> {
    const entries = await aliasDump(ctx);
    if (entries === null) return false;
    ctx.writeFile(file, toLines(entries));
    ctx.writeFile(okMark(file), "");
    return true;
}

/** 保存時点に戻す: いま増えているものは外し、変わった・消えたものは付け直す。何もできなかったとき（目印なし・一覧の取得に失敗）は false */
export async function aliasRestore(ctx: SessionCtx, file: string): Promise<boolean> {
    if (!ctx.exists(okMark(file))) {
        ctx.log("WARNING", "  sf のエイリアスの保存に成功していないため、復元しません。");
        return false;
    }
    const now = await aliasDump(ctx);
    if (now === null) {
        ctx.log(
            "WARNING",
            "  sf alias list に失敗したため、エイリアスを復元できません（開発者のエイリアスを、誤って外さないため、何もしません）。",
        );
        return false;
    }
    const saved = fromLines(ctx.readFile(file) ?? "");
    const savedMap = new Map(saved.map((e) => [e.alias, e.value]));
    const nowMap = new Map(now.map((e) => [e.alias, e.value]));
    for (const e of now) {
        if (!savedMap.has(e.alias)) await ctx.run("sf", ["alias", "unset", e.alias]).catch(() => null); // 意図的エラー無視
    }
    for (const e of saved) {
        if (nowMap.get(e.alias) !== e.value)
            await ctx.run("sf", ["alias", "set", `${e.alias}=${e.value}`]).catch(() => null); // 意図的エラー無視
    }
    return true;
}

/**
 * テスト用組織への管理用ログイン（認証 URL を使うため、ブラウザは開かない）。成否は sf の終了コードで判定する。
 * 失敗したら、sf の出力（原因。伏せ字を通す）を表示し、一時的な失敗に備えて、待ってから 1 回だけやり直す。それでも失敗なら例外。
 * tier を省くと、E2E_TIER（未設定なら main）。E2E_ADMIN_RETRY_WAIT: やり直すまでの待ち時間（秒。既定 5）
 */
export async function sfAdminLogin(ctx: SessionCtx, tier?: string): Promise<void> {
    const t = tier ?? ctx.env.E2E_TIER ?? "main";
    const alias = tierAlias(t);
    const url = tierUrl(ctx.env, t) ?? "";
    if (alias === null) throw new Error(`段階が不正です: ${t}`);
    if (url === "")
        throw new Error(
            `段階 ${t} のテスト用組織が、鍵一式にありません（bootstrap で --add-orgs を使って追加してください）。`,
        );
    const waitSec = Number(ctx.env.E2E_ADMIN_RETRY_WAIT ?? "5");
    const max = 2;
    const urlFile = ctx.makeTempFile();
    try {
        ctx.writeFile(urlFile, url);
        for (let attempt = 1; attempt <= max; attempt++) {
            const r = await ctx
                .run("sf", ["org", "login", "sfdx-url", "--sfdx-url-file", urlFile, "--alias", alias])
                .catch(() => null);
            if (r !== null && r.code === 0) return;
            ctx.log("WARNING", `  管理用ログインに失敗しました（${attempt}/${max}）。sf の出力:`);
            const lines = (r?.output ?? "").split("\n").filter((l) => l.trim() !== "");
            for (const l of lines.slice(0, 6)) ctx.log("WARNING", `    ${maskLine(l.replace(/\r$/, ""), ctx.env)}`);
            if (attempt < max) await ctx.sleep((Number.isFinite(waitSec) ? waitSec : 5) * 1000);
        }
    } finally {
        ctx.removeFile(urlFile); // 認証 URL の一時ファイルは、必ず消す（秘密情報を残さない）
    }
    throw new Error("テスト用組織への管理用ログインに失敗しました。");
}
