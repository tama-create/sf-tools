/**
 * 書き込み・削除の先に、リンク（symlink・Windows のジャンクション）がないことを確かめる。
 * リポジトリに入ったリンクをたどって、フォルダの外のファイルを書き換えないため
 *
 * @packageDocumentation
 */
import { lstatSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

/** base（省くと今のフォルダ）から path までの、ある部分のどれかがリンクなら、例外。base の外を指す path も例外 */
export function assertNoLink(path: string, base: string = process.cwd()): void {
    const rel = relative(base, resolve(base, path));
    if (rel === ".." || rel.startsWith(`..${sep}`) || resolve(base, rel) !== resolve(base, path))
        throw new Error(`対象のフォルダの外を指しています: ${path}`);
    let current = base;
    for (const part of rel.split(sep)) {
        current = join(current, part);
        if (isLink(current)) throw new Error(`リンクの先には書き込めません: ${current}`);
    }
}

/** path そのものがリンクか（ないときは false） */
export function isLink(path: string): boolean {
    try {
        return lstatSync(path).isSymbolicLink();
    } catch {
        return false;
    }
}
