/**
 * sft の版を、package.json から読む。
 * src/io/ と dist/io/ は、どちらも package.json の 2 つ下にあるので、開発中も公開物も同じ指定で読める
 *
 * @packageDocumentation
 */
import { readFileSync } from "node:fs";

/** package.json から、sft の版を読む */
export function readVersion(): string {
    const url = new URL("../../package.json", import.meta.url);
    const pkg = JSON.parse(readFileSync(url, "utf8")) as { version?: unknown };
    if (typeof pkg.version !== "string") throw new Error("package.json に版がありません");
    return pkg.version;
}
