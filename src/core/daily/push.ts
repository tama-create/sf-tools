/**
 * sft push: カレント配下をコミットしてプッシュする。
 * 先に止めるもの: detached HEAD・保護ブランチ・今のフォルダの外のステージ済みの変更・途中のマージ。
 * origin/main を取り込み（main 以外のとき）・カレント配下だけをステージ・秘密の値を持つファイルに見える名前があれば中止・ターゲットファイルを検証・コミットメッセージを VS Code で入力（-m で省く）→ commit → push（上流が origin の同じ名前のブランチでなければ、git push -u origin <ブランチ>（送り先は refs/heads/<ブランチ> まで指定）で上流を設定し直して送る。失敗したら、git の出力を見せて 1）。
 * 取り込みで固定した版（sf-tools/package-lock.json）が変わったら、続ける前に、新しい版を入れる（古い版のままだと、コミットのフックが止まる）。AI 操作では、入れずに確認待ち（20）。
 * カレント配下に変更がなく、未プッシュのコミットがあれば、（origin/main の取り込みのあと）push だけ行う。AI 操作（SF_TOOLS_AI=1）で -m がなければ、確認待ち（終了コード 20）で、取り込みの前に止める（push だけになる場合も）。
 * push が成功したら・コミットも push もするものがなかったときも（人が動かすときだけ）、最後に次の段階への PR を出すか聞き、Y なら gh で作る（sft pr --auto。gh が使えなければ、ブラウザで PR 作成の画面を開く。PR が出せなくても、push の結果は成功のまま）。
 * 終了コード: 0 = 正常（何もせず終了した場合を含む）／ 1 = エラー／ 20 = 確認待ち
 *
 * @packageDocumentation
 */

import { branchList, isProtectedBranch } from "../shared/branches.ts";
import type { Plan } from "../shared/delegate.ts";
import { EXIT } from "../shared/exit-codes.ts";
import { installPinned } from "../shared/install-pinned.ts";
import { scopeBox } from "../shared/scoped-box.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { runCheck } from "./check.ts";
import type { CapabilityRow } from "./metadata-types.ts";

/** 名前から、秘密の値を持つと分かるファイル（コミットしない） */
const SECRET_FILE =
    /(^|\/)(\.env(\.(?!example|sample)[^/]*)?|\.envrc|\.npmrc|credentials\.json|[^/]*\.(pem|key|p8|p12|pfx|jks)|id_(rsa|dsa|ecdsa|ed25519))$/i;

/** sft push が使う部品（一時フォルダ・可否の表・push のあとの PR の案内） */
export type PushDeps = {
    /** 一時フォルダを作って、その場所を返す（コミットメッセージの入力ファイル用） */
    makeTempDir: () => string;
    removeDir: (path: string) => void;
    capability: () => ReadonlyMap<string, CapabilityRow> | null;
    /** push のあと、次の段階への PR を出す案内（sft pr --auto）。AI 操作・省略のときは行わない。戻り値が 0 以外でも、push の結果は変えない */
    offerPr?: () => Promise<number>;
    /** 固定した版がそろっているかの判定（取り込みのあとに使う）。省略のときは確かめない */
    pinPlan?: (root: string) => Promise<Plan>;
};

/**
 * コミットメッセージの整形: 行末の CR を除き、# で始まる行（前の空白は可）を除き、先頭と末尾の空行（空白だけの行を含む）を除く。
 * 途中の空行（件名と本文の間など）は残す（空白だけの行は、空行にする）。残りが空なら ""
 */
export function cleanCommitMessage(text: string): string {
    const out: string[] = [];
    let blank = 0;
    for (const raw of text.split("\n")) {
        const line = raw.replace(/\r$/, "");
        if (/^\s*#/.test(line)) continue;
        if (/^\s*$/.test(line)) {
            if (out.length > 0) blank++;
            continue;
        }
        for (let i = 0; i < blank; i++) out.push("");
        blank = 0;
        out.push(line);
    }
    return out.join("\n");
}

const TEMPLATE = [
    "# ★必須★ この下に、変更の要約を 1 行で、必ず書いてください。",
    "# （何も書かずに保存して閉じると、コミットもプッシュもせずに中止します）",
    "# 例: deploy-target.txt を更新",
    "#",
    "# 詳細は、要約の次に 1 行空けて書いてもかまいません（任意）。",
    "# # で始まる行は、コミットメッセージに入りません。",
    "",
].join("\n");

/** sft push の本体。カレント配下をコミットしてプッシュする。終了コードを返す */
export async function runPush(args: readonly string[], box: Toolbox, deps: PushDeps): Promise<number> {
    const log = (level: string, text: string) => box.output.err(`[${level}] ${text}`);
    const die = (text: string): number => {
        log("ERROR", text);
        return EXIT.failure;
    };

    let messageFile = "";
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        if (a === "-m" || a === "--message") {
            const v = args[i + 1] ?? "";
            if (v === "" || v.startsWith("-")) return die("-m（--message）に、メッセージのファイルがありません。");
            messageFile = v;
            i++;
        } else if (a === "-v" || a === "--verbose") continue;
        else return die(`不明なオプションです: ${a}`);
    }
    if (messageFile !== "") {
        if (!box.files.exists(messageFile) || box.files.isDir(messageFile))
            return die(`-m のファイルを読めません: ${messageFile}`);
    } else if (box.env("SF_TOOLS_AI") === "1") {
        // AI 操作: VS Code での入力はできない。取り込み・ステージの前に、確認待ちで止める（doc/design/ai-operation-design.md 4.5）
        log(
            "ERROR",
            "[確認待ち] push.message: コミットのメッセージがありません（AI 操作では、-m <ファイル> で渡します）",
        );
        return EXIT.needAnswer;
    }

    const gitIn = async (root: string, ...a: string[]) => box.run("git", ["-C", root, ...a]);
    const top = await box.run("git", ["rev-parse", "--show-toplevel"]).catch(() => null);
    if (top === null || top.code !== 0) return die("現在のディレクトリから Git リポジトリを見つけられません。");
    const root = top.stdout.trim();

    const sym = await gitIn(root, "symbolic-ref", "--quiet", "--short", "HEAD").catch(() => null);
    if (sym === null || sym.code !== 0) {
        const short = await gitIn(root, "rev-parse", "--short", "HEAD").catch(() => null);
        if (short === null || short.code !== 0) return die("Git のブランチ名を取得できません。");
        return die(`HEAD がブランチを指していません（detached HEAD: ${short.stdout.trim()}）。`);
    }
    const branch = sym.stdout.trim();
    // サブディレクトリから動かしても読めるよう、リポジトリのルートから読む（保護ブランチの判定を、cwd で緩めない）
    const listFile = `${root}/sf-tools/config/branches.txt`;
    const list = branchList(box.files.exists(listFile) ? box.files.readText(listFile) : null);
    if (isProtectedBranch(branch, list.branches))
        return die(`${branch} は保護ブランチです（ここでは、コミットもプッシュも行いません）。`);

    const prefix = ((await box.run("git", ["rev-parse", "--show-prefix"]).catch(() => null))?.stdout ?? "").trim();
    const pathspec = prefix === "" ? "." : prefix.replace(/\/$/, "");

    // push: 上流のない新しいブランチは、上流を設定して送る（-u）。失敗したら、git の出力（理由）を見せる
    // push のあと: PR を出す案内。AI 操作では行わない（確認待ちで、push 済みのまま止まらないように）
    const offerPr = async (): Promise<void> => {
        if (deps.offerPr === undefined || box.env("SF_TOOLS_AI") === "1") return;
        const rc = await deps.offerPr().catch(() => 1);
        if (rc !== 0)
            log("WARNING", "PR は出していません（push は済んでいます）。出し直すときは sft pr を実行してください。");
    };
    // 上流が origin の同じ名前のブランチか。別のブランチ（origin/develop など）が上流なら、そちらへは送らない
    const hasUpstream = async (): Promise<boolean> => {
        const r = await gitIn(root, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}").catch(() => null);
        return r?.code === 0 && r.stdout.trim() === `origin/${branch}`;
    };
    const pushNow = async (): Promise<boolean> => {
        // 宛先は、いつも明示する（push.default などの設定で、ほかのブランチまで送らないように）
        const r = (await hasUpstream())
            ? await gitIn(root, "push", "origin", `refs/heads/${branch}:refs/heads/${branch}`)
            : await gitIn(root, "push", "-u", "origin", `refs/heads/${branch}:refs/heads/${branch}`);
        if (r.code === 0) return true;
        if (r.output !== "") box.output.err(r.output.trimEnd());
        return false;
    };

    log("HEADER", "カレント配下のコミット・プッシュを開始します (sft push)");
    log("INFO", `対象: ${branch}`);

    // git commit は、ステージ済みのものをすべて含める。対象のフォルダの外のステージは、始める前に止める
    if (pathspec !== ".") {
        const staged = await gitIn(root, "diff", "--cached", "--name-only", "--no-renames", "-z");
        if (staged.code !== 0) return die("ステージの状態を確かめられません（git diff --cached）。");
        const outside = staged.stdout.split("\0").filter((f) => f !== "" && !f.startsWith(`${pathspec}/`));
        if (outside.length > 0) {
            for (const f of outside) log("ERROR", `  ${f}`);
            return die(
                "今のフォルダの外に、ステージ済みの変更があります。まとめてコミットされるため、中止します（git restore --staged で外すか、リポジトリのルートで実行してください）。",
            );
        }
    }

    // 進行中のマージは、触らずに止める（失敗のときの merge --abort で、人の解決の途中を捨てないように）
    const merging = await gitIn(root, "rev-parse", "-q", "--verify", "MERGE_HEAD").catch(() => null);
    if (merging?.code === 0 && merging.stdout.trim() !== "")
        return die("マージが途中です。コミットするか git merge --abort で取りやめてから、実行してください。");

    if (branch !== "main") {
        log("INFO", "origin/main を取り込みます。");
        if ((await gitIn(root, "fetch", "origin", "main")).code !== 0) return die("git fetch に失敗しました。");
        const merged = await gitIn(root, "merge", "origin/main", "--no-edit");
        if (merged.code !== 0) {
            if (merged.output !== "") box.output.err(merged.output.trimEnd());
            await gitIn(root, "merge", "--abort").catch(() => null);
            return die("origin/main とのマージに失敗しました。");
        }
        // 取り込みで、固定した版が上がることがある。古い版のままだと、コミット・push のフックが止まるので、先に入れる
        const pin = await deps.pinPlan?.(root);
        if (pin?.kind === "broken") return die(pin.reason);
        if (pin?.kind === "install") {
            if (box.env("SF_TOOLS_AI") === "1") {
                log("WARNING", `取り込みで、固定した版が ${pin.locked} に変わりました。`);
                log("ERROR", `[確認待ち] (名前なし): npm ci --prefix "${pin.folder}" で、固定した版を入れますか？`);
                return EXIT.needAnswer;
            }
            if (!(await installPinned(pin, box))) return die("固定した版を入れられませんでした。");
        }
    }

    if ((await gitIn(root, "add", "--all", "--", pathspec)).code !== 0) return die("git add に失敗しました。");
    if ((await gitIn(root, "diff", "--cached", "--quiet", "--", pathspec)).code === 0) {
        // 上流がなければ（新しいブランチ）、origin/main より進んだ分を、未プッシュとみなす（送っていない失敗の、やり直しのため）
        const counted = await gitIn(
            root,
            "rev-list",
            "--count",
            (await hasUpstream()) ? "@{u}..HEAD" : "origin/main..HEAD",
        ).catch(() => null);
        const unpushed = counted !== null && counted.code === 0 ? Number(counted.stdout.trim()) : 0;
        if (Number.isInteger(unpushed) && unpushed > 0) {
            log("INFO", `未プッシュのコミットが ${unpushed} 件あります。コミットはせず、プッシュだけ行います。`);
            if (!(await pushNow())) return die("git push に失敗しました。");
            log("SUCCESS", "未プッシュのコミットのプッシュが完了しました。");
            await offerPr();
            return EXIT.ok;
        }
        log("WARNING", "現在のディレクトリ配下に、コミット対象の変更がありません。");
        log("INFO", "コミットも push もするものがないため、次の段階への PR の確認だけ行います。");
        // 変更がなくても、次の段階への PR が要ることがある（develop にマージしたあと、staging へ出すときなど）。出し先と PR の有無は、sft pr が確かめる
        await offerPr();
        return EXIT.ok;
    }

    const listed = await gitIn(root, "diff", "--cached", "--name-status", "--no-renames", "-z");
    if (listed.code !== 0) return die("ステージの状態を確かめられません（git diff --cached）。");
    const fields = listed.stdout.split("\0").filter((f) => f !== "");
    log("INFO", "コミットするファイル:");
    const secrets: string[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
        const [state, file] = [fields[i] as string, fields[i + 1] as string];
        box.output.err(`  ${state}\t${file}`);
        if (state !== "D" && SECRET_FILE.test(file)) secrets.push(file);
    }
    if (secrets.length > 0) {
        for (const f of secrets) log("ERROR", `  ${f}`);
        return die(
            "秘密の値を持つファイルに見えるものが、含まれています。中止します（git restore --staged で外し、.gitignore に足してください）。",
        );
    }

    // 一覧と秘密の検査をしたあとに、ステージが変わっていないかを、コミットの直前に比べる
    const tree = await gitIn(root, "write-tree");
    if (tree.code !== 0) return die("ステージの状態を確かめられません（git write-tree）。");

    log("INFO", "ターゲットファイルを検証します（sft check）。");
    // サブフォルダから動かしても、リポジトリのルートのターゲットファイルを調べる（見つからずに、検証が飛ばないように）
    if (runCheck([], prefix === "" ? box : scopeBox(box, root), deps.capability()) !== 0)
        return die("ターゲットファイルの検証に失敗しました。コミットを中止します。");

    const tmp = deps.makeTempDir();
    try {
        const file = `${tmp}/commit-msg.txt`;
        box.files.writeText(file, TEMPLATE);
        if (messageFile !== "") {
            log("INFO", `コミットメッセージを、-m のファイルから読みます: ${messageFile}`);
            box.files.writeText(file, box.files.readText(messageFile));
        } else {
            log("INFO", "VS Code でコミットメッセージ入力画面を開きます。");
            const code = await box
                .run("code", ["--new-window", "--wait", file], { allowCmdShell: true })
                .catch(() => null);
            if (code === null || code.code !== 0) return die("VS Code の起動に失敗しました。");
        }
        const message = cleanCommitMessage(box.files.readText(file));
        if (message === "") {
            log("WARNING", "コミットメッセージが未入力のため、コミットもプッシュもせずに中止しました。");
            return EXIT.ok;
        }
        box.files.writeText(file, `${message}\n`);
        const now = await gitIn(root, "write-tree");
        if (now.code !== 0 || now.stdout !== tree.stdout)
            return die("入力のあいだに、ステージの内容が変わりました。もう一度実行してください。");
        log("INFO", "git commit を実行します。");
        if ((await gitIn(root, "commit", "-F", file)).code !== 0) return die("git commit に失敗しました。");
        log("INFO", "git push を実行します。");
        if (!(await pushNow()))
            return die("git push に失敗しました（コミットは済んでいます。直したら、もう一度 sft push で送れます）。");
        log("SUCCESS", "カレント配下のコミット・プッシュが完了しました。");
        await offerPr();
        return EXIT.ok;
    } finally {
        deps.removeDir(tmp);
    }
}
