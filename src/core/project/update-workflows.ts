/**
 * sft project update-workflows: force-* の .github/workflows/ を、sf-tools の雛形に合わせる（管理者向け。bin/sf-update-workflows.sh の移し先）。
 * 違いを表示し、確認のうえ、雛形のファイルで上書きする。コミット・プッシュはしない。--check は違いがあるかだけ（警告・確認なし。違えば 1）。
 * --remove <ファイル名> は、雛形から廃止されたワークフローだけを消す（確認は 2 回）。
 * 警告と確認は、GitHub Actions の上でも省かない（CLAUDE.md 2.4 の例外）。環境ブランチの上では動かさない。
 * なくしたもの: sf-tools 自身が遅れていれば更新して再実行する手順（版の固定。設計 2.4.2: 自分の更新はしない）。
 * 未了: 雛形（templates/.github/workflows/）を npm の公開物に入れる（公開の直前）
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { branchList, isProtectedBranch } from "../shared/branches.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** update-workflows が使う部品（雛形の場所など） */
export type UpdateWorkflowsDeps = {
    /** 雛形の .github/workflows/ の場所 */
    templateDir: string;
    /** 今いるフォルダの名前（force-* でなければ止める） */
    folderName: string;
};

const DST = ".github/workflows";
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.ya?ml$/;

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

const noCr = (s: string): string => s.replace(/\r/g, "");

async function confirm(ask: Ask, question: string): Promise<void> {
    const a = await ask("", question);
    if (a === "need") throw new Stop(20, "");
    if (a !== "yes") throw new Stop(1, "中断しました。");
}

async function updateWorkflows(
    args: readonly string[],
    box: Toolbox,
    deps: UpdateWorkflowsDeps,
    ask: Ask,
): Promise<number> {
    let check = false;
    let remove = "";
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        if (a === "--check") check = true;
        else if (a === "--remove") {
            const v = args[i + 1] ?? "";
            if (v === "" || v.startsWith("-"))
                throw new Stop(1, "--remove には、削除するワークフローのファイル名を指定してください。");
            remove = v;
            i++;
        } else if (a !== "-v" && a !== "--verbose") throw new Stop(1, `不明なオプションです: ${a}`);
    }
    if (check && remove !== "")
        throw new Stop(1, "--check と --remove は、同時に指定できません（--check は、何も変更しないモードです）。");
    const { files, output } = box;
    if (!deps.folderName.startsWith("force-")) throw new Stop(1, "force-* ディレクトリの中ではありません。");
    if (!files.isDir(deps.templateDir)) throw new Stop(1, `雛形のフォルダが見つかりません: ${deps.templateDir}`);
    const head = await box.run("git", ["symbolic-ref", "--short", "HEAD"]).catch(() => null);
    const branch = head !== null && head.code === 0 ? head.stdout.trim() : "";
    if (branch === "") throw new Stop(1, "現在のブランチを取得できません。");
    const cfg = "sf-tools/config/branches.txt";
    const list = branchList(files.exists(cfg) ? files.readText(cfg) : null);
    for (const w of list.warnings) output.err(`[WARNING] ${w}`);
    if (isProtectedBranch(branch, list.branches))
        throw new Stop(1, `${branch} ブランチでは実行できません（環境ブランチです）。`);

    if (!check) {
        for (const l of [
            "!!  GitHub Actions のワークフローを書き換えます",
            "    CI/CD（リリース・検証）の動作が変わります",
            "    管理者以外は、実行しないでください",
        ]) {
            output.err(l);
        }
        await confirm(ask, "続行しますか？");
    }

    if (remove !== "") {
        if (!FILE_RE.test(remove)) throw new Stop(1, `ワークフローのファイル名として正しくありません: ${remove}`);
        if (!files.exists(`${DST}/${remove}`)) throw new Stop(1, `削除対象が見つかりません: ${DST}/${remove}`);
        if (files.exists(`${deps.templateDir}/${remove}`)) {
            throw new Stop(
                1,
                `${remove} は、雛形にあるため、削除できません（雛形から廃止されたファイルだけが対象です）。`,
            );
        }
        await confirm(ask, `${DST}/${remove} を削除します。本当によろしいですか？`);
        files.removeFile(`${DST}/${remove}`);
        output.err(`[SUCCESS] 削除しました: ${DST}/${remove}`);
        output.err("[INFO] git status で確認して、コミットしてください（コミット・プッシュは、行いません）。");
        return 0;
    }

    const templates = files
        .listDir(deps.templateDir)
        .filter((n) => n.endsWith(".yml"))
        .sort();
    const fresh: string[] = [];
    const changed: string[] = [];
    for (const name of templates) {
        const dst = `${DST}/${name}`;
        if (!files.exists(dst)) fresh.push(name);
        else if (noCr(files.readText(dst)) !== noCr(files.readText(`${deps.templateDir}/${name}`))) changed.push(name);
    }
    const extra = files.listDir(DST).filter((n) => /\.ya?ml$/.test(n) && !files.exists(`${deps.templateDir}/${n}`));
    if (extra.length > 0)
        output.err(
            `[INFO] 雛形にないワークフロー（変更しません。不要なら --remove <ファイル名>）: ${extra.sort().join(" ")}`,
        );
    if (fresh.length === 0 && changed.length === 0) {
        output.err("[SUCCESS] ワークフローは最新です（雛形と同じ内容です）。");
        return 0;
    }
    for (const name of fresh) output.err(`[WARNING] 新規（雛形にあり、このプロジェクトにない）: ${name}`);
    for (const name of changed) {
        output.err(`[WARNING] 差分あり: ${name}`);
        const d = await box
            .run("git", [
                "diff",
                "--no-index",
                "--no-color",
                "--ignore-cr-at-eol",
                `${DST}/${name}`,
                `${deps.templateDir}/${name}`,
            ])
            .catch(() => null);
        if (d !== null && d.stdout !== "") for (const line of d.stdout.replace(/\n$/, "").split("\n")) output.err(line);
    }
    if (check) {
        output.err(`[WARNING] ワークフローが、雛形と違います（新規 ${fresh.length} 件 / 差分 ${changed.length} 件）。`);
        return 1;
    }
    await confirm(ask, "雛形の内容で、上記のワークフローを上書きします。よろしいですか？");
    files.makeDir(DST);
    for (const name of [...fresh, ...changed]) {
        files.writeText(`${DST}/${name}`, files.readText(`${deps.templateDir}/${name}`));
        output.err(`[SUCCESS] 更新しました: ${DST}/${name}`);
    }
    output.err(
        "[INFO] git diff .github/workflows/ で確認して、コミットしてください（コミット・プッシュは、行いません。推奨: sft push）。",
    );
    return 0;
}

/** sft project update-workflows の本体。.github/workflows/ を雛形に合わせる（--check は違いの確認だけ）。終了コードを返す */
export async function runUpdateWorkflows(
    args: readonly string[],
    box: Toolbox,
    deps: UpdateWorkflowsDeps,
    ask: Ask,
): Promise<number> {
    try {
        return await updateWorkflows(args, box, deps, ask);
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}
