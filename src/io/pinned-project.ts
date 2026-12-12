/**
 * 今いる場所の Git の作業ツリーの中で、sf-tools の版を固定したプロジェクトを探して、事実を集める（doc/design/rebuild-design.md 4.2）。
 * 版を固定したプロジェクト = sf-tools/package.json の依存の欄に \@tama-create/sf-tools がある。
 * 探すのは、今いる場所から、作業ツリーの一番上まで。それより上は見ない（上の階層に置かれたファイルを、確認なしで実行しないため）。
 *   一番上は git に聞く（.git という名前があるだけでは信じない。ほかの利用者が持つリポジトリは、git の safe.directory の確認で
 *   失敗する）。git の中でなければ固定なし。git に聞けない・ほかの理由で失敗するときは、例外にして止める。
 *   上のどこにも固定の指定がなければ、git は呼ばない（上の階層のファイルは、指定があるかを見るだけで、使わない）
 * 今のシェル版の force-* は sf-tools/ に package.json がないので、固定なしになる
 *
 * @packageDocumentation
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { type Declared, PACKAGE_NAME, type PinFacts } from "../core/shared/delegate.ts";
import type { Runner } from "../core/shared/toolbox.ts";
import { run } from "./run.ts";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** ファイルがなければ null。あるのに JSON のオブジェクトでないときは例外（黙って自分の版で動かさない） */
function readJson(path: string): Json | null {
    if (!existsSync(path)) return null;
    let value: unknown;
    try {
        value = JSON.parse(readFileSync(path, "utf8"));
    } catch {
        throw new Error(`JSON として読めません: ${path}`);
    }
    if (!isObject(value)) throw new Error(`JSON の形が違います: ${path}`);
    return value;
}

const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

function declaredIn(manifest: Json | null): Declared[] {
    return sections.flatMap((section) => {
        const list = manifest?.[section];
        return isObject(list) && Object.hasOwn(list, PACKAGE_NAME) ? [{ section, value: list[PACKAGE_NAME] }] : [];
    });
}

function lockEntry(lock: Json | null): Json | null {
    const packages = lock?.packages;
    const found = isObject(packages) ? packages[`node_modules/${PACKAGE_NAME}`] : undefined;
    return isObject(found) ? found : null;
}

function factsIn(folder: string, declared: Declared[]): PinFacts {
    const locked = lockEntry(readJson(join(folder, "package-lock.json")));
    const installedFolder = join(folder, "node_modules", ...PACKAGE_NAME.split("/"));
    const installed = readJson(join(installedFolder, "package.json"));
    const completed = lockEntry(readJson(join(folder, "node_modules", ".package-lock.json")))?.version;
    const entry = join(installedFolder, "bin", "sft.js");
    return {
        folder,
        declared,
        lock: locked && { version: locked.version, resolved: locked.resolved, integrity: locked.integrity },
        installed: installed && { name: installed.name, version: installed.version },
        completed: typeof completed === "string" ? completed : null,
        entry: existsSync(entry) ? realpathSync.native(entry) : null,
    };
}

/** 上のどこかに、固定の指定がありそうな sf-tools/package.json があるか（読めないものも、あるとみなす） */
function mayBePinnedAbove(start: string): boolean {
    for (let current = start; ; current = dirname(current)) {
        try {
            if (declaredIn(readJson(join(current, "sf-tools", "package.json"))).length > 0) return true;
        } catch {
            return true;
        }
        if (dirname(current) === current) return false;
    }
}

/** git が考える、作業ツリーの一番上。git の作業ツリーの中でなければ null */
async function workTreeTop(start: string, runGit: Runner): Promise<string | null> {
    const result = await runGit("git", ["rev-parse", "--show-toplevel"], {
        cwd: start,
        timeoutMs: 30_000,
        // 呼び出し元（git のフックなど）の指定に引きずられないように消す。失敗の理由を読めるように、英語の文にする
        // （GIT_CEILING_DIRECTORIES が残ると、固定のあるプロジェクトが「Git の外」に見えて、固定が黙って無視される）
        env: {
            GIT_DIR: undefined,
            GIT_WORK_TREE: undefined,
            GIT_COMMON_DIR: undefined,
            GIT_CEILING_DIRECTORIES: undefined,
            LC_ALL: "C",
        },
    });
    if (result.code === 0) {
        const top = result.stdout.replace(/\r?\n$/, "");
        return top === "" ? null : realpathSync.native(top);
    }
    if (/not a git repository \(or any/i.test(result.stderr)) return null;
    throw new Error(
        `git で作業ツリーの一番上を確かめられません: ${result.stderr.trim() || `終了コード ${result.code}`}`,
    );
}

const sameFolder = (a: string, b: string) =>
    process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** folder が、place と同じか、その上のフォルダか */
function isSameOrAbove(folder: string, place: string): boolean {
    const way = relative(folder, place);
    return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

/** 今いる場所から作業ツリーの一番上までで、sf-tools の版を固定したプロジェクトを探し、事実を集める。なければ null */
export async function findPinnedProject(start: string, runGit: Runner = run): Promise<PinFacts | null> {
    // ジャンクションやシンボリックリンクを通った場所は、実際の場所にしてから比べる
    const real = realpathSync.native(start);
    if (!mayBePinnedAbove(real)) return null;
    const top = await workTreeTop(real, runGit);
    if (top === null) return null;
    // core.worktree が別の場所を指すと、一番上に行き当たらず、ドライブの一番上まで探してしまう
    if (!isSameOrAbove(top, real))
        throw new Error(`git が教える作業ツリーの一番上が、今の場所の上にありません: ${top}`);
    for (let current = real; ; current = dirname(current)) {
        const folder = join(current, "sf-tools");
        const declared = declaredIn(readJson(join(folder, "package.json")));
        if (declared.length > 0) return factsIn(folder, declared);
        if (sameFolder(current, top) || dirname(current) === current) return null;
    }
}
