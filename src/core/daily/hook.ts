/**
 * git フックの本体（sft hook run pre-commit / pre-push）。
 * フックは、凍結した入口を node で呼ぶ数行だけ（doc/design/architecture.md 5.7）。ここが、判断を受け持つ。終了コード 0 以外 = コミット・プッシュを中止する。
 *
 * @packageDocumentation
 */

import { branchList, isProtectedBranch } from "../shared/branches.ts";
import type { Plan } from "../shared/delegate.ts";
import { EXIT } from "../shared/exit-codes.ts";
import { installPinned } from "../shared/install-pinned.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { runCheck } from "./check.ts";
import type { CapabilityRow } from "./metadata-types.ts";

/** git フックが使う部品（可否の表・push する参照の一覧など） */
export type HookDeps = {
    capability: () => ReadonlyMap<string, CapabilityRow> | null;
    /** push する参照の一覧（git が、フックの標準入力に渡す。1 行 = 「<ローカルの ref> <sha> <リモートの ref> <sha>」）。端末から手で動かしたときは、空 */
    readPushRefs: () => Promise<string>;
    /** 固定した版がそろっているかの判定（取り込んだあとに使う）。省略のときは確かめない */
    pinPlan?: () => Promise<Plan>;
};

/** pre-commit: ターゲットファイルを検証して、エラーならコミットを中止する */
export function runPreCommit(box: Toolbox, deps: HookDeps): number {
    box.output.err("[HEADER] コミット前チェックを開始します (sft hook pre-commit)");
    box.output.err("[INFO] ターゲットファイルを検証します。");
    if (runCheck([], box, deps.capability()) !== 0) {
        box.output.err("[ERROR] ターゲットファイルの検証に失敗しました。コミットを中止します。");
        return EXIT.failure;
    }
    box.output.err("[SUCCESS] チェック完了。コミットを続行します。");
    return EXIT.ok;
}

/** branches.txt のブランチを、fetch してよい名前に絞る（英数字で始まり、英数字・. _ / - だけ。branches.txt はリポジトリで共有されるため） */
export function isFetchableName(name: string): boolean {
    return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name);
}

/**
 * pre-push: 保護ブランチの上からのプッシュ・保護ブランチへのプッシュを拒否し、ターゲットファイルを検証して、
 * origin/<自ブランチ> と origin/main の未取り込みのコミットを merge で取り込む。取り込んだら、そのプッシュを中止する（もう一度プッシュすると通る）。
 * 取り込みで固定した版が変わったら、その場で新しい版を入れる（次の push やコミットが、版の違いで止まらないように）。AI 操作では入れずに、案内だけ出す
 */
export async function runPrePush(box: Toolbox, deps: HookDeps): Promise<number> {
    const log = (level: string, text: string) => box.output.err(`[${level}] ${text}`);
    const die = (text: string): number => {
        log("ERROR", text);
        return EXIT.failure;
    };
    const git = (...a: string[]) => box.run("git", a).catch(() => ({ code: 1, stdout: "", stderr: "", output: "" }));
    log("HEADER", "main 同期チェックを開始します (sft hook pre-push)");

    const refs = await deps.readPushRefs();
    const sym = await git("symbolic-ref", "-q", "--short", "HEAD");
    if (sym.code !== 0 || sym.stdout.trim() === "")
        return die("現在の HEAD がブランチを指していません（detached HEAD）。プッシュを中止しました。");
    const current = sym.stdout.trim();
    const listFile = "sf-tools/config/branches.txt";
    const list = branchList(box.files.exists(listFile) ? box.files.readText(listFile) : null);
    if (isProtectedBranch(current, list.branches))
        return die(`${current} ブランチ（保護ブランチ）からの直接プッシュは禁止されています。`);
    for (const line of refs.split("\n")) {
        const remoteRef = line.trim().split(/\s+/)[2] ?? "";
        if (!remoteRef.startsWith("refs/heads/")) continue;
        const target = remoteRef.slice("refs/heads/".length);
        if (isProtectedBranch(target, list.branches))
            return die(`${target} ブランチへの直接プッシュは禁止されています（プッシュ先: ${remoteRef}）。`);
    }

    if (runCheck([], box, deps.capability()) !== 0)
        return die("ターゲットファイルの検証でエラーがありました。プッシュを中断しました。");

    // --- 最新の取得（現在のブランチ・保護ブランチ。origin にあるものだけ） ---
    log("INFO", "リモート(origin)の最新情報を確認中...");
    const onOrigin = async (b: string): Promise<boolean> =>
        (await git("ls-remote", "--exit-code", "origin", b)).code === 0;
    const targets: string[] = [];
    const ownOnOrigin = await onOrigin(current);
    if (ownOnOrigin) targets.push(current);
    for (const raw of list.branches) {
        const b = raw.trim();
        if (b === "") continue;
        if (!isFetchableName(b)) {
            log("WARNING", `branches.txt に、使えないブランチ名があります（取得しません）: ${b}`);
            continue;
        }
        if (!(await onOrigin(b))) {
            log("WARNING", `branches.txt のブランチが、origin に、まだありません（取得しません）: ${b}`);
            continue;
        }
        targets.push(b);
    }
    if (targets.length > 0 && (await git("fetch", "-q", "origin", "--", ...targets)).code !== 0)
        return die("リモート情報の取得に失敗しました。");

    // --- 取り込み（自ブランチ → main の順） ---
    let merged = false;
    const pull = async (remote: string, own: boolean): Promise<number | null> => {
        const missing = await git("log", `${current}..origin/${remote}`, "--oneline");
        if (missing.code !== 0)
            return die(
                `origin/${remote} との差分を確認できませんでした（git log ${current}..origin/${remote} が失敗しました）。プッシュを中止しました。`,
            );
        const commits = missing.stdout.trim();
        if (commits === "") {
            log(
                own ? "INFO" : "SUCCESS",
                own ? `${current} ブランチはリモートと同期されています。` : "main ブランチと同期されています。",
            );
            return null;
        }
        log(
            "WARNING",
            own
                ? `リモートの ${current} ブランチが更新されています。自動的に取り込みます...`
                : "リモートの main ブランチが更新されています。自動的に取り込みます...",
        );
        log("INFO", "取り込むコミット:");
        box.output.err("--------------------------------------------------");
        box.output.err(commits);
        box.output.err("--------------------------------------------------");
        const merging = await git("rev-parse", "-q", "--verify", "MERGE_HEAD");
        if (merging.code === 0 && merging.stdout.trim() !== "")
            return die("マージが途中です。済ませるか取りやめてから、push してください。");
        if ((await git("merge", `origin/${remote}`)).code !== 0) {
            await git("merge", "--abort");
            return die(`origin/${remote} の自動取り込み（git merge）に失敗しました。プッシュを中止しました。`);
        }
        log(
            "SUCCESS",
            own
                ? `${current} ブランチのリモート変更を取り込みました。`
                : "main ブランチの変更を自動的に取り込みました。",
        );
        merged = true;
        return null;
    };
    if (ownOnOrigin) {
        const r = await pull(current, true);
        if (r !== null) return r;
    } else {
        log("INFO", `リモートに ${current} ブランチがまだ存在しません。スキップします。`);
    }
    const r2 = await pull("main", false);
    if (r2 !== null) return r2;

    if (merged) {
        const pin = await deps.pinPlan?.();
        if (pin?.kind === "install") {
            if (box.env("SF_TOOLS_AI") === "1" || !(await installPinned(pin, box)))
                log(
                    "WARNING",
                    `固定した版が ${pin.locked} に変わりました。このフォルダで sft を一度実行してください。`,
                );
        }
        log(
            "WARNING",
            "リモートの変更を、現在のブランチに取り込みました（早送りを含む）。このプッシュには、取り込みが含まれないため、中止しました。もう一度プッシュしてください。",
        );
        return EXIT.failure;
    }
    log("SUCCESS", "すべてのチェックが完了しました。プッシュを継続します。");
    return EXIT.ok;
}
