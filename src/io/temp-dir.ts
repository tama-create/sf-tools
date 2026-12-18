/**
 * 一時フォルダの本物（作る・消す）。テストは、偽物を渡す。
 * 作る場所は、環境変数 TMPDIR（なければ OS の一時フォルダ）。消せないとき（Windows の EPERM・EBUSY など）は止めずに保留にし、10 秒おきに
 * 最大 1 分と、プロセスの終了時に、もう一度消す。それでも消せなければ、秘密が残るおそれがあるので、場所を警告に出す
 *
 * @packageDocumentation
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** フォルダを消す関数（テストでは、偽物を渡す） */
export type Remover = (path: string) => void;

const defaultRemover: Remover = (path) =>
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

/** すぐには消せなかったフォルダと、あとからやり直した回数 */
const pending = new Map<string, number>();
const RETRY_EVERY_MS = 10_000;
const RETRY_LIMIT = 6; // 10 秒おき・最大 1 分
let timer: NodeJS.Timeout | null = null;
let exitHooked = false;

function warn(path: string, code: string): void {
    process.stderr.write(
        `[WARNING] 一時フォルダを消せませんでした（${code}）。中に、秘密の値が残っているかもしれません。手で消してください: ${path}\n`,
    );
}

/** 保留のフォルダを、もう一度消す（消せたら、保留から外す）。やり直しの上限に達したものは、保留に残す（終了時の最後の 1 回に任せる）。テストから呼べる */
export function retryPending(remove: Remover = defaultRemover): void {
    for (const [path, tries] of [...pending]) {
        if (tries >= RETRY_LIMIT) continue;
        try {
            remove(path);
            pending.delete(path);
        } catch {
            pending.set(path, tries + 1);
        }
    }
}

/** プロセスの終了時: 保留のままのフォルダを、最後に 1 回だけ消す。それでも消せなければ、警告する。テストから呼べる */
export function sweepAtExit(remove: Remover = defaultRemover): void {
    for (const path of [...pending.keys()]) {
        try {
            remove(path);
        } catch (e) {
            warn(path, (e as NodeJS.ErrnoException).code ?? "");
        }
        pending.delete(path);
    }
}

/** 保留の数（テスト用） */
export const pendingCount = (): number => pending.size;

function schedule(): void {
    if (!exitHooked) {
        exitHooked = true;
        process.on("exit", () => sweepAtExit());
    }
    if (timer !== null) return;
    timer = setInterval(() => {
        retryPending();
        if ([...pending.values()].every((n) => n >= RETRY_LIMIT) && timer !== null) {
            clearInterval(timer);
            timer = null;
        }
    }, RETRY_EVERY_MS);
    timer.unref(); // この待ちのために、プロセスを終わらせずにいない
}

/**
 * フォルダを消す。Windows では、ウイルス対策・インデクサー・終わったばかりの子プロセス（sf の子など）が、フォルダをつかんでいて、
 * EPERM・EBUSY で消せないことがある。すぐの再試行（maxRetries・retryDelay）で消せなければ、止めずに、保留にして、後でもう一度消す
 * （10 秒おき・最大 1 分。さらに、プロセスの終了時に、最後の 1 回）。それでも消せなかったものだけ、終了時に、場所を警告に出す
 * （中に、アクセストークンなどが残ることがある。手で消してもらう）。呼ぶ側の処理を、後始末の失敗で、失敗にしない
 */
export function removeTree(path: string, remove: Remover = defaultRemover): void {
    try {
        remove(path);
    } catch {
        pending.set(path, 0);
        schedule();
    }
}

/** 一時フォルダの作成と削除の本物を作る */
export function realTempDeps(prefix: string): { makeTempDir: () => string; removeDir: (path: string) => void } {
    return {
        makeTempDir: () => mkdtempSync(join(process.env.TMPDIR || tmpdir(), prefix)),
        removeDir: (path) => removeTree(path),
    };
}
