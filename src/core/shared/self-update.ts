/**
 * パソコンに入れた sft（npm install -g のもの。以下「全体の sft」）を新しくする。プロジェクトの外で動く部分（sft job の前半・sft project create など）は、この版で動く。
 *
 * 【matchGlobalSft】 管理者がプロジェクトに固定した版に、そろえる（人に聞かない。管理者が sft project upgrade で上げたことを、承認とみなす）。
 *   動かすとき: sft（引数なし）の起動（src/commands/start.ts。中の版が動かす）と、sft project upgrade の終わり（project-upgrade.ts）
 *   入れるのは、次のすべてに当たるときだけ:
 *     - 全体の sft から渡されて動いている（SFT_ENTRY_VERSION がある: launch.ts）。拡張機能・フック・Actions が、中の版を直接動かしたときは、何もしない
 *     - 固定した版が正式な版（1.2.3 の形）で、全体の sft より新しい。古くはしない（1 台で複数のプロジェクトを使うと、いちばん新しい版になる）。試しの版は入れない
 *     - npm の全体の置き場所（npm root -g）に、sft がある（npm link・ほかの入れ方のものは、触らない）
 *     - GitHub Actions・AI 操作（SF_TOOLS_AI=1）でなく、環境変数 SFT_NO_SELF_UPDATE=1 がない
 *     - ロックを取れた（ほかが動いている・ロックを書けないときは、次の起動に回す。全体の置き場所を、同時に書き換えないため）
 *   入れられなくても、警告だけで続ける（作業は止めない）。同じ版は、1 日は試し直さない（failedMark に記録する）
 *
 * 【replaceGlobalSft】 入れ替えの本体（sft update-cli も使う）。先に npm cache add で受け取ってから、npm install -g で入れ替える
 *   （入れ替えの途中で通信を待つと、そこで切れたときに sft がなくなるため）。--ignore-scripts: 開発用の道具（lib/postinstall.js）は、sft doctor が入れる。
 *   npm は、必ずホームフォルダで動かす（deps.home。プロジェクトの .npmrc の置き場の指定を、全体の入れ替えに使わないため）
 *
 * @packageDocumentation
 */
import { PACKAGE_NAME } from "./delegate.ts";
import { isNewer } from "./new-version.ts";
import type { Toolbox } from "./toolbox.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** 受け取りを待つ上限。起動を待たせるので短い（ふつうは数秒。間に合わなければ、この日はあきらめて起動を続ける） */
const DOWNLOAD_LIMIT_MS = 60_000;
const INSTALL_LIMIT_MS = 5 * 60_000;
const STABLE_RE = /^\d+\.\d+\.\d+$/;

/** 全体の sft の入れ替えが使う部品（ロック・書き込みの確かめ・記録の場所） */
export type SelfUpdateDeps = {
    /** npm の全体の入れ替えのロック（sft update-cli と同じもの）。ok = 取れた・busy = ほかが動いている・unwritable = 書けない */
    acquireLock: () => { kind: "ok" } | { kind: "busy"; pid: string } | { kind: "unwritable" };
    releaseLock: () => void;
    /** フォルダに書き込めるか */
    dirWritable: (path: string) => boolean;
    /** ホームフォルダ（npm を動かす場所） */
    home: string;
    /** 入れられなかったことの記録のファイル */
    failedMark: string;
};

/** 全体の sft の置き場所と版。npm で入れたものがなければ null */
export async function globalSft(box: Toolbox, home: string): Promise<{ folder: string; version: string } | null> {
    const r = await box.run("npm", ["root", "-g"], { cwd: home }).catch(() => null);
    const root = r !== null && r.code === 0 ? r.stdout.trim() : "";
    if (root === "") return null;
    const folder = `${root}/${PACKAGE_NAME}`;
    // npm link で開発中のフォルダを指しているものは、入れ替えない
    if (box.files.isLink?.(folder)) return null;
    try {
        const { version } = JSON.parse(box.files.readText(`${folder}/package.json`)) as { version?: unknown };
        return typeof version === "string" ? { folder, version } : null;
    } catch {
        return null;
    }
}

/** 全体の sft を version に入れ替える（冒頭の説明）。入れ替わったことを確かめて、成功なら null、だめなら理由 */
export async function replaceGlobalSft(
    box: Toolbox,
    deps: Pick<SelfUpdateDeps, "dirWritable" | "home">,
    folder: string,
    version: string,
): Promise<string | null> {
    const parent = folder.slice(0, folder.lastIndexOf("/"));
    if (!deps.dirWritable(parent)) return `npm の置き場所に書き込めません: ${parent}`;
    const spec = `${PACKAGE_NAME}@${version}`;
    const npm = (args: string[], timeoutMs: number) =>
        box.run("npm", args, { cwd: deps.home, timeoutMs }).catch(() => null);
    const got = await npm(["cache", "add", spec], DOWNLOAD_LIMIT_MS);
    if (got === null || got.code !== 0) return "npm から受け取れませんでした（通信を確かめてください）";
    const put = await npm(
        ["install", "-g", spec, "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"],
        INSTALL_LIMIT_MS,
    );
    if (put !== null && put.code === 0 && (await globalSft(box, deps.home))?.version === version) return null;
    return "npm install -g が失敗しました";
}

/** 全体の sft が、固定した版（version）より古ければ、そろえる（冒頭の説明）。失敗しても、例外にしない */
export async function matchGlobalSft(box: Toolbox, deps: SelfUpdateDeps, version: string): Promise<void> {
    if (box.env("GITHUB_ACTIONS") === "true" || box.env("SF_TOOLS_AI") === "1") return;
    if (box.env("SFT_NO_SELF_UPDATE") === "1") return;
    const entry = box.env("SFT_ENTRY_VERSION") ?? "";
    if (entry === "" || !STABLE_RE.test(version) || !isNewer(version, entry)) return;
    const now = box.clock.now().getTime();
    if (failedToday(box, deps.failedMark, version, now)) return;
    const lock = deps.acquireLock();
    // ほかの sft が入れ替えている・ロックを書けない: 同時に書き換えないように、次の起動に回す
    if (lock.kind !== "ok") return;
    try {
        const found = await globalSft(box, deps.home);
        if (found === null || !isNewer(version, found.version)) return;
        box.output.err(
            `[INFO] このパソコンの sft を、プロジェクトの版に合わせて新しくしています（${found.version} → ${version}）...`,
        );
        const problem = await replaceGlobalSft(box, deps, found.folder, version);
        if (problem === null) {
            box.output.err(`[SUCCESS] このパソコンの sft を ${version} にしました。`);
            box.files.removeFile(deps.failedMark);
            return;
        }
        box.output.err(
            `[WARNING] このパソコンの sft を新しくできませんでした（${problem}）。作業は、このまま続けられます。`,
        );
        box.output.err(`[WARNING]   新しくするには: npm install -g ${PACKAGE_NAME}@${version}`);
        box.files.writeText(deps.failedMark, JSON.stringify({ at: now, version }));
    } catch {
        // 記録を書けないなど。起動は止めない
    } finally {
        deps.releaseLock();
    }
}

/** 同じ版の入れ替えに、1 日以内に失敗しているか */
function failedToday(box: Toolbox, mark: string, version: string, now: number): boolean {
    try {
        const rec = JSON.parse(box.files.readText(mark)) as { at?: unknown; version?: unknown };
        return rec.version === version && typeof rec.at === "number" && now >= rec.at && now - rec.at < DAY_MS;
    } catch {
        return false;
    }
}
