/**
 * force-* の開発用の道具（LWC の lint・テスト、Prettier）を、PC に 1 つだけ入れて、ジョブのクローンからつなぐ部品。
 * ジョブごとに npm install すると、約 2 万個のファイルを書き込み、Windows では 5〜7 分かかるため。
 *
 * 【入れる場所】 ~/.sft/tools/\<鍵>/（鍵は、package.json の依存の書き方（overrides を含む）と Node のメジャー番号のハッシュ）。入れ終わったら .ready を置く（途中で切れたものは使わない）
 * 【入れる時】 npm install -g で sft を入れたとき（lib/postinstall.js）。なければ、sft doctor（sft job のクローンのあと）が、下の条件に合うときに入れる（Actions の上では動かない）
 * 【つなぐ条件】 プロジェクトに node_modules も package-lock.json もなく、package.json の依存が、sft の雛形（templates/package.json）と同じとき。
 * ほかは何もせず false を返す（呼んだ側が、今までどおり npm install する）
 * 【つなぎ方】 node_modules は本物のフォルダにして、中身を 1 つずつリンクする（Windows はジャンクション）。スコープ（\@x）のフォルダも本物にして、その中をリンクし、
 * .bin はコピーする。共有の package-lock.json も写し、node_modules/.package-lock.json を書き直して新しくする。node_modules ごとリンクすると、プロジェクトで npm ci を打ったときに、共有の中身が全部消えるため
 *
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import {
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    readlinkSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { maskSecrets } from "../core/shared/mask.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { isLink } from "./no-link.ts";

/** 道具の置き場所・雛形・Node の版（テストでは差し替える） */
export type SharedToolsPaths = {
    /** 道具を置く親フォルダ（~/.sft/tools） */
    root: string;
    /** sft の雛形の package.json（入れる道具の一覧） */
    template: string;
    nodeMajor: string;
};

/** 本物の置き場所 */
export function realSharedToolsPaths(): SharedToolsPaths {
    return {
        root: join(homedir(), ".sft", "tools"),
        template: fileURLToPath(new URL("../../templates/package.json", import.meta.url)),
        nodeMajor: process.versions.node.split(".")[0] ?? "",
    };
}

const sorted = (value: unknown): unknown =>
    value !== null && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
              Object.entries(value)
                  .sort(([a], [b]) => (a < b ? -1 : 1))
                  .map(([k, v]) => [k, sorted(v)]),
          )
        : value;

/** package.json の依存の書き方から、道具の置き場所の鍵を作る。読めなければ null */
export function toolsKey(packageJson: string, nodeMajor: string): string | null {
    try {
        const p: unknown = JSON.parse(packageJson);
        if (p === null || typeof p !== "object") return null;
        const { dependencies, devDependencies, overrides } = p as Record<string, unknown>;
        const text = JSON.stringify(sorted({ dependencies, devDependencies, overrides, nodeMajor }));
        return createHash("sha256").update(text).digest("hex").slice(0, 16);
    } catch {
        return null;
    }
}

/** npm install -g の中から呼ばれても、子の npm がグローバルへ入れないように、npm_ で始まる環境変数を消す指定 */
function withoutNpmEnv(): Record<string, undefined> {
    return Object.fromEntries(
        Object.keys(process.env)
            .filter((k) => k.toLowerCase().startsWith("npm_"))
            .map((k) => [k, undefined]),
    );
}

/** 道具を入れる（入っていれば何もしない）。入れた場所を返す。入れられなければ null */
export async function prepareSharedTools(box: Toolbox, paths: SharedToolsPaths): Promise<string | null> {
    let template: string;
    try {
        template = readFileSync(paths.template, "utf8");
    } catch {
        return null;
    }
    const key = toolsKey(template, paths.nodeMajor);
    if (key === null) return null;
    const dir = join(paths.root, key);
    // リンクの先に入れたり、リンクの先の道具をプロジェクトにつないだりしない
    const linked = [dirname(paths.root), paths.root, dir].find((p) => isLink(p));
    if (linked !== undefined) {
        box.output.err(`[WARNING] 道具の置き場所がリンクのため、使いません: ${linked}`);
        return null;
    }
    if (existsSync(join(dir, ".ready"))) return dir;
    box.output.err(`[INFO] LWC の lint・テストと整形の道具を入れています（この PC で初回だけ・5〜7 分）: ${dir}`);
    // 作業用のフォルダに入れてから、名前を替える（同時に 2 つ動いても、相手の書きかけを壊さない）
    const work = `${dir}.${process.pid}.tmp`;
    removeLeftovers(paths.root);
    try {
        rmSync(work, { recursive: true, force: true });
        mkdirSync(work, { recursive: true });
        writeFileSync(join(work, "package.json"), template);
        const r = await box.run("npm", ["install", "--no-audit", "--no-fund"], { cwd: work, env: withoutNpmEnv() });
        if (r.code !== 0) {
            box.output.err(`[WARNING] 道具を入れられませんでした: ${maskSecrets(r.stderr.trim().slice(-500))}`);
            return null;
        }
        writeFileSync(join(work, ".ready"), "");
        await publish(box, work, dir);
        return dir;
    } catch {
        if (existsSync(join(dir, ".ready"))) return dir; // ほかの実行が、先に入れ終えた
        box.output.err("[WARNING] 道具を入れられませんでした。");
        return null;
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

/**
 * 入れ終えた作業用のフォルダを、道具の置き場所にする。入れ終わったものがすでにあれば、そのまま使う。
 * 入れかけ（途中で切れたもの）は、消すのではなく、名前を替えてから確かめる（直前にほかの実行が入れ終えたものを、消さないように）
 */
async function publish(box: Toolbox, work: string, dir: string): Promise<void> {
    for (let i = 1; !existsSync(join(dir, ".ready")); i++) {
        try {
            renameSync(work, dir);
            return;
        } catch (e) {
            if (i >= 10) throw e;
        }
        if (existsSync(join(dir, ".ready"))) return;
        try {
            const stale = `${dir}.${process.pid}.stale.tmp`;
            renameSync(dir, stale);
            if (existsSync(join(stale, ".ready"))) renameSync(stale, dir);
            else rmSync(stale, { recursive: true, force: true });
        } catch {
            // 名前を替えられなければ、少し待ってやり直す
        }
        await box.clock.sleep(500); // Windows では、入れた直後のファイルを検査の道具が開いていることがある
    }
}

/** 終了した実行が残した、作業用のフォルダ（.<PID>.tmp・.<PID>.stale.tmp）を消す。消せなくても、続ける */
function removeLeftovers(root: string): void {
    let names: string[];
    try {
        names = readdirSync(root);
    } catch {
        return;
    }
    for (const name of names) {
        const pid = Number(/\.(\d+)(?:\.stale)?\.tmp$/.exec(name)?.[1] ?? 0);
        if (pid === 0 || pid === process.pid) continue;
        try {
            process.kill(pid, 0); // 生きていれば、何もしない
        } catch (e) {
            if ((e as { code?: string }).code !== "ESRCH") continue;
            try {
                rmSync(join(root, name), { recursive: true, force: true });
            } catch {
                // 残っても、害はない
            }
        }
    }
}

function exists(path: string): boolean {
    try {
        lstatSync(path);
        return true;
    } catch {
        return false;
    }
}

/** from（共有の node_modules）の中身を、新しいフォルダ to に、1 つずつつなぐ */
function linkEntries(from: string, to: string, top: boolean): void {
    mkdirSync(to);
    for (const e of readdirSync(from, { withFileTypes: true })) {
        const source = join(from, e.name);
        const dest = join(to, e.name);
        if (e.isSymbolicLink() && !(top && e.name !== ".bin")) symlinkSync(readlinkSync(source), dest);
        else if (e.isDirectory() && top && e.name === ".bin") linkBin(source, dest);
        else if (e.isDirectory() && top && e.name.startsWith("@")) linkEntries(source, dest, false);
        else if (e.isDirectory() || e.isSymbolicLink()) symlinkSync(source, dest, "junction");
        else copyFileSync(source, dest);
    }
}

/** .bin は本物のフォルダにして、中の起動ファイル（macOS は相対のリンク・Windows はファイル）を写す */
function linkBin(from: string, to: string): void {
    mkdirSync(to);
    for (const e of readdirSync(from, { withFileTypes: true })) {
        const source = join(from, e.name);
        if (e.isSymbolicLink()) symlinkSync(readlinkSync(source), join(to, e.name));
        else copyFileSync(source, join(to, e.name));
    }
}

/**
 * projectDir に、共有の道具をつなぐ。つないだら true。条件に合わない・つなげなかったときは false（何も残さない）
 */
export async function linkSharedTools(box: Toolbox, paths: SharedToolsPaths, projectDir: string): Promise<boolean> {
    const modules = join(projectDir, "node_modules");
    const lock = join(projectDir, "package-lock.json");
    if (exists(modules) || exists(lock)) return false;
    let project: string;
    let template: string;
    try {
        project = readFileSync(join(projectDir, "package.json"), "utf8");
        template = readFileSync(paths.template, "utf8");
    } catch {
        return false;
    }
    const key = toolsKey(project, paths.nodeMajor);
    if (key === null || key !== toolsKey(template, paths.nodeMajor)) return false;
    const dir = await prepareSharedTools(box, paths);
    if (dir === null) return false;
    try {
        linkEntries(join(dir, "node_modules"), modules, true);
        copyFileSync(join(dir, "package-lock.json"), lock);
        // doctor は「node_modules/.package-lock.json が package-lock.json より古ければ npm install」と見る。後から書いて、新しくする
        const hidden = join(modules, ".package-lock.json");
        writeFileSync(hidden, readFileSync(hidden));
    } catch {
        // ここで作った node_modules だけを消す（rmSync は、リンクをたどらず、リンクだけを消す）
        rmSync(modules, { recursive: true, force: true });
        rmSync(lock, { force: true });
        box.output.err("[WARNING] 共有の道具をつなげませんでした。");
        return false;
    }
    box.output.err("[INFO] LWC の lint・テストと整形の道具をつなぎました（この PC の共有のもの）");
    return true;
}
