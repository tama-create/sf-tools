/**
 * 道具の箱を、別のフォルダの中で使う形にする（sft project create が、作業フォルダ → admin/ → admin/force-XXXX と場所を変えるため）。
 * 相対のパスは dir の下として読み書きし、コマンドは dir（cwd の指定があれば dir からの相対）で動かす。絶対のパスは、そのまま使う。
 * プロセスの場所（process.chdir）は変えない（ほかの処理に影響させないため）
 *
 * @packageDocumentation
 */
import type { Toolbox } from "./toolbox.ts";

/** 絶対のパスか（/ で始まる・Windows のドライブ C:\ や C:/・\\ で始まる） */
export const isAbsolutePath = (p: string): boolean => /^([A-Za-z]:)?[\\/]/.test(p);

/** dir と p をつなぐ（p が絶対ならそのまま。. は dir） */
export function joinPath(dir: string, p: string): string {
    if (isAbsolutePath(p)) return p;
    if (p === "" || p === ".") return dir;
    return `${dir.replace(/[\\/]+$/, "")}/${p.replace(/^\.\//, "")}`;
}

/** 道具の箱を、dir の中で動く形にする（相対のパスは dir の下・コマンドは dir で動かす。プロセスの場所は変えない） */
export function scopeBox(box: Toolbox, dir: string): Toolbox {
    const at = (p: string) => joinPath(dir, p);
    const f = box.files;
    return {
        ...box,
        run: (command, args, options) => box.run(command, args, { ...options, cwd: at(options?.cwd ?? ".") }),
        files: {
            readText: (p) => f.readText(at(p)),
            writeText: (p, t) => f.writeText(at(p), t),
            appendText: (p, t) => f.appendText(at(p), t),
            exists: (p) => f.exists(at(p)),
            makeDir: (p) => f.makeDir(at(p)),
            removeFile: (p) => f.removeFile(at(p)),
            isDir: (p) => f.isDir(at(p)),
            walkFiles: (p) => f.walkFiles(at(p)),
            isLink: (p) => f.isLink?.(at(p)) ?? false,
            listDir: (p) => f.listDir(at(p)),
        },
    };
}
