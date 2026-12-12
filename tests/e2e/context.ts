// tests/e2e/context.ts - e2e の「実行の土台」: 鍵一式の読み込み・実行前のガード・本物のファイル操作の部品・本物の ctx の組み立て。
// tests/e2e/lib.sh の e2e_load_fixture / e2e_guard_env の移し先（段階 6 の C。doc/stage6-plan.md）。
// ここより下の部品（guards.ts・remote.ts・session.ts・cleanup.ts・github.ts）は、外との出入りを ctx で受け取る。この土台が、本物を渡す。
// **ガードを通る前は、何も操作しない**。ガードの判定は guards.ts の guardEnv（GitHub Actions 上は専用のワークフローだけ・オーナーの形式・gh のユーザーの一致）
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Toolbox } from "../../src/core/shared/toolbox.ts";
import type { CleanupCtx, LocalFs } from "./cleanup.ts";
import { checkFixture, type Env, guardEnv, nativePath, parseFixture } from "./guards.ts";

/** 鍵一式の場所（環境変数 E2E_FIXTURE で変えられる。既定 ~/.sf-tools-e2e/fixture.env） */
export function fixturePath(env: Env, home: string = homedir()): string {
    const f = env.E2E_FIXTURE ?? "";
    return f !== "" ? f : join(home, ".sf-tools-e2e", "fixture.env");
}

/**
 * 鍵一式のファイルを読み、いまの環境変数に重ねた環境を返す。誤りがあれば error（その文）。
 * 権限は本人のみ（600）であること。Windows は権限が効かないため確認しない（mode が null のとき）
 */
export function loadFixtureEnv(
    box: Toolbox,
    base: Env,
    file: string,
    mode: string | null,
): { env: Record<string, string | undefined>; error: string | null } {
    const merged: Record<string, string | undefined> = { ...base };
    if (!box.files.exists(file)) return { env: merged, error: `鍵一式のファイルが見つかりません: ${file}` };
    if (mode !== null && mode !== "600")
        return { env: merged, error: `鍵一式のファイルの権限が 600 ではありません（${mode}）: ${file}` };
    let text: string;
    try {
        text = box.files.readText(file);
    } catch {
        return { env: merged, error: `鍵一式のファイルを読めません: ${file}` };
    }
    Object.assign(merged, parseFixture(text));
    return { env: merged, error: checkFixture(merged, file) };
}

/**
 * 実行前のガード。通れば ok: true と、GITHUB_ACTIONS・CI を外した環境（sf-tools の各コマンドは、GITHUB_ACTIONS=true だと警告・確認を飛ばし、
 * 予約名の確認などを変える。クライアント PC と同じ動きを確かめる e2e では、そのままにしない）。通らなければ、止める理由
 */
export async function passGuard(
    box: Toolbox,
    env: Record<string, string | undefined>,
): Promise<{ ok: true; env: Record<string, string | undefined> } | { ok: false; reason: string }> {
    const r = await box.run("gh", ["api", "user", "--jq", ".login"], { timeoutMs: 60_000 }).catch(() => null);
    const login = r !== null && r.code === 0 && r.stdout.trim() !== "" ? r.stdout.trim() : null;
    const reason = guardEnv(env, login);
    if (reason !== null) return { ok: false, reason };
    const cleaned = { ...env };
    delete cleaned.GITHUB_ACTIONS;
    delete cleaned.CI;
    return { ok: true, env: cleaned };
}

/** 本物のローカルのファイル操作。場所の指定は Git Bash の形（/c/home）でもよい（Windows では、C:/home に直して使う） */
export function realLocalFs(platform: string = process.platform): LocalFs {
    const native = (p: string): string => nativePath(p, platform);
    return {
        listDir: (p) => {
            try {
                return readdirSync(native(p));
            } catch {
                return [];
            }
        },
        kind: (p) => {
            try {
                const s = lstatSync(native(p));
                return s.isSymbolicLink() ? "symlink" : s.isDirectory() ? "dir" : "file";
            } catch {
                return "missing";
            }
        },
        ownedByMe: (p) => {
            // Windows には、所有者の番号がない（共有の一時フォルダの問題も起きにくい）。ある OS では、自分の番号と一致するものだけ
            const uid = typeof process.getuid === "function" ? process.getuid() : null;
            try {
                const stat = lstatSync(native(p)); // なければ例外（存在しないものは、自分のものではない）
                return uid === null || stat.uid === uid;
            } catch {
                return false;
            }
        },
        ageMinutes: (p) => {
            try {
                return (Date.now() - lstatSync(native(p)).mtimeMs) / 60_000;
            } catch {
                return 0;
            }
        },
        removeRecursive: (p) => rmSync(native(p), { recursive: true, force: true }),
    };
}

/** 一時ファイル（認証 URL を一時的に置く）の名前の、ランダムな 6 文字（英数字） */
const rand6 = (): string =>
    randomBytes(6)
        .toString("base64url")
        .replace(/[^A-Za-z0-9]/g, "x")
        .slice(0, 6)
        .padEnd(6, "x");

/** 本物の ctx（掃除・一覧・削除・管理用ログインに必要なものすべて）。ガードを通ったあとの環境を渡す */
export function realCleanupCtx(box: Toolbox, env: Record<string, string | undefined>, guardOk: boolean): CleanupCtx {
    const tmp = env.TMPDIR !== undefined && env.TMPDIR !== "" ? env.TMPDIR : tmpdir();
    return {
        run: box.run,
        env,
        guardOk,
        sleep: (ms) => box.clock.sleep(ms),
        log: (level, text) => console.error(`[${level}] ${text}`),
        makeTempDir: (kind) => mkdtempSync(join(tmp, `${kind}.`)),
        makeTempFile: () => {
            const path = join(tmp, `e2e-sfdx-url.${rand6()}`);
            writeFileSync(path, "", { mode: 0o600, flag: "wx" }); // 本人だけが読める（Windows は効かない）。同じ名前があれば失敗
            return path;
        },
        writeFile: (path, text) => {
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, text, "utf8");
        },
        readFile: (path) => {
            try {
                return readFileSync(path, "utf8");
            } catch {
                return null;
            }
        },
        removeFile: (path) => rmSync(path, { force: true }),
        // Windows では、sf の子プロセスが、少しの間、フォルダを掴んでいる（EPERM・EBUSY）ことがある。待って、数回やり直す
        removeDir: (path) => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }),
        exists: (path) => box.files.exists(path),
        fs: realLocalFs(),
        homeDir: homedir(),
        tmpDir: tmp,
        ...(env.E2E_TMP === undefined || env.E2E_TMP === "" ? {} : { activeTmp: env.E2E_TMP }),
    };
}
