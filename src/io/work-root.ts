/**
 * 作業フォルダ（ジョブフォルダと admin を置く場所）。全員が同じ場所を使うよう、ホームの下の sft-work に固定する。
 * sft job と sft project create は、どこで実行しても、ここへ移ってから動く。
 * 環境変数 SFT_WORK_DIR は、テストと、ホームのパスが使えない事情があるときの上書き用
 *
 * @packageDocumentation
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Toolbox } from "../core/shared/toolbox.ts";

/** 作業フォルダの名前（ホームの下） */
export const WORK_DIR_NAME = "sft-work";

/**
 * パスの区切りを `/` にそろえる（Windows だけ。macOS / Linux では、`\\` はファイル名に使える文字なので、そのまま）。
 * 現在のフォルダやホームは、表示するパスの元になる。そのあと `/` でつなぐので、ここでそろえないと、区切りが混ざって表示される
 */
export function slashPath(path: string, platform: string = process.platform): string {
    return platform === "win32" ? path.replace(/\\/g, "/") : path;
}

/** 作業フォルダの絶対パス（区切りは `/`）。SFT_WORK_DIR があれば、それ（相対なら、今いるフォルダから） */
export function workRootPath(override: string | undefined, home: string = homedir()): string {
    return slashPath(override ? resolve(override) : join(home, WORK_DIR_NAME));
}

/** 作業フォルダを（なければ作って）今いるフォルダにする。できなければ、理由を出して false */
export function enterWorkRoot(box: Toolbox): boolean {
    const root = workRootPath(box.env("SFT_WORK_DIR"));
    try {
        mkdirSync(root, { recursive: true });
        process.chdir(root);
    } catch (e) {
        box.output.err(`[ERROR] 作業フォルダに移れません: ${root}（${e instanceof Error ? e.message : String(e)}）`);
        return false;
    }
    box.output.err(`[INFO] 作業フォルダ: ${root}`);
    return true;
}
