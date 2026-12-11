/**
 * 秘密鍵のファイル（JWT ログイン用）の本物。本人だけが読める場所と権限（フォルダ 0700・ファイル 0600）で作り、消すときはフォルダごと消す
 *
 * @packageDocumentation
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KeyFileDeps } from "../core/ci/ci-login-steps.ts";

export function realKeyFileDeps(): KeyFileDeps {
    return {
        write: (text) => {
            const dir = mkdtempSync(join(tmpdir(), "sf-key-"));
            const path = join(dir, "server.key");
            writeFileSync(path, text, { mode: 0o600 });
            return path;
        },
        remove: (path) => {
            rmSync(join(path, ".."), { recursive: true, force: true });
        },
    };
}
