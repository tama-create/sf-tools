// tests/e2e/run-context.ts - e2e の実行（run.ts・scenario.ts）が共通で使う、本物の ctx の組み立て
// 鍵一式の読み込み → 実行前のガード → 本物の RunCtx（ファイル・プロセス・差し替えコマンドの置き場・入力の確認）。ガードを通る前は、何も操作しない
import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Toolbox } from "../../src/core/shared/toolbox.ts";
import { fixturePath, loadFixtureEnv, passGuard, realCleanupCtx } from "./context.ts";
import { nativePath } from "./guards.ts";
import type { RunCtx } from "./run-project.ts";

/** 鍵一式を読み、実行前のガードを通す。通れば、GITHUB_ACTIONS・CI を外した環境（process.env からも外す）。通らなければ、止める理由 */
export async function loadGuardedEnv(
    box: Toolbox,
): Promise<{ ok: true; env: Record<string, string | undefined> } | { ok: false; reason: string }> {
    const file = fixturePath(process.env);
    let mode: string | null = null;
    if (process.platform !== "win32") {
        try {
            mode = (statSync(file).mode & 0o777).toString(8);
        } catch {
            mode = null;
        }
    }
    const loaded = loadFixtureEnv(box, process.env, file, mode);
    if (loaded.error !== null) return { ok: false, reason: loaded.error };
    const guard = await passGuard(box, loaded.env);
    if (!guard.ok) return { ok: false, reason: guard.reason };
    // 子のコマンド（sf・gh・sft）にも、GITHUB_ACTIONS・CI を渡さない
    delete process.env.GITHUB_ACTIONS;
    delete process.env.CI;
    return { ok: true, env: guard.env };
}

/** sf が使えること（npm 版が前提）。使えなければ、その文 */
export async function checkSf(box: Toolbox): Promise<string | null> {
    const sf = await box.run("sf", ["--version"], { timeoutMs: 60_000 }).catch(() => null);
    return sf === null || sf.code !== 0
        ? "sf の終了コードが 0 ではないため、処理を中断しました（npm 版の Salesforce CLI が前提です）。"
        : null;
}

/** 本物の RunCtx（ガードを通ったあとの環境を渡す）。一時フォルダ（tmp）を、ここで作る。呼び出し側が、終了時に、消す */
export function makeRunCtx(box: Toolbox, env: Record<string, string | undefined>): RunCtx {
    const base = realCleanupCtx(box, env, true);
    const tmp = base.makeTempDir("e2e-run");
    const shimDir = join(tmp, "shims");
    const urlFile = (suffix: string): string => join(tmp, `sfdx-url${suffix}.txt`);
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const e2eSft = env.E2E_SFT ?? "";
    return {
        ...base,
        // 鍵一式の値（E2E_OWNER など）は、プロセスの環境変数ではなく、読み込んだ環境にある。リポジトリ操作の部品（E2eRepo）が読めるよう、道具の箱の env を差し替える
        box: { ...box, env: (name: string) => env[name] },
        env,
        tmp,
        shimDir,
        sft: ["node", e2eSft !== "" ? e2eSft : join(root, "bin", "sft.js")],
        now: () => Date.now(),
        platform: process.platform,
        toolsRoot: root,
        isDir: (p) => {
            try {
                return statSync(nativePath(p)).isDirectory();
            } catch {
                return false;
            }
        },
        appendFile: (p, t) => appendFileSync(p, t, "utf8"),
        makeDir: (p) => mkdirSync(nativePath(p), { recursive: true }),
        askYn: async (q) => {
            const k = await box.input.readKey(`${q} [y/N/q] `);
            if (k === null || k === "\u0003" || /^[qQ]$/.test(k.trim())) throw new Error("中断しました。");
            return /^[yY]$/.test(k.trim());
        },
        extraEnv: {
            E2E_SHIM_DIR: shimDir,
            E2E_GH_NO_SHARED_IDS: "1", // sft の共有の組織の確認を、e2e では外す（main の組織を、自分用として使うため。確かめるのは、シナリオ shared-org）
            E2E_SFDX_URL_FILE: urlFile(""),
            E2E_SFDX_URL_FILE_STG: urlFile("-stg"),
            E2E_SFDX_URL_FILE_DEV: urlFile("-dev"),
            E2E_TMP: tmp,
        },
    };
}
