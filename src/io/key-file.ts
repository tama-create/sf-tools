/**
 * 秘密鍵のファイル（JWT ログイン用）の本物。本人だけが読める場所と権限（フォルダ 0700・ファイル 0600）で作り、消すときはフォルダごと消す
 *
 * @packageDocumentation
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { KeyFileDeps } from "../core/ci/ci-login-steps.ts";

/** 秘密鍵のファイルの部品の本物を作る（本人だけが読める場所と権限で書く） */
export function realKeyFileDeps(): KeyFileDeps {
    return {
        write: (text) => {
            const dir = mkdtempSync(join(tmpdir(), "sf-key-"));
            const path = join(dir, "server.key");
            writeFileSync(path, text, { mode: 0o600 });
            return path;
        },
        remove: (path) => {
            const dir = dirname(path);
            if (!basename(dir).startsWith("sf-key-")) return; // write が作ったフォルダ以外は、消さない
            rmSync(dir, { recursive: true, force: true });
        },
    };
}
