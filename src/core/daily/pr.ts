/**
 * sft pr: 次の段階へ PR を出す（出し先を確かめる。シェル版の sf-pr.sh の移し先）。
 * 判断は、一方通行のリリースの確認（promote-check --plan。doc/design/one-way-promotion-design.md 3.6）に任せる。ここは、結果の表示・確認・PR の作成の画面を受け持つ。
 * --create: ブラウザを開かず、gh pr create で PR を作る（会話で AI が動かすとき）。
 * --auto: sft push の最後に呼ぶ。出し先は判定のとおり。題名は作業ブランチ名・本文はコミットの一覧で、gh で作る（gh が使えなければ、従来どおりブラウザで PR 作成画面を開く）。
 *   レビュアーは、sf-tools/config/reviewers.txt（1 行に 1 人の GitHub ユーザー名・# はコメント）があれば作成後に付ける（付けられなくても PR は残す）。なければ指定しない（CODEOWNERS があれば GitHub が自動で指定する）。--status: 判定して next-status.txt を書くだけ（ランチャーが裏で動かす。速くするため、R2 の確認は省く = promote-check --quick）。
 * 対象のファイル（deploy-target.txt・remove-target.txt）にコミット前の変更があるときは、PR を勧めない（--create はエラー）。
 * 終了コード: 0 = 正常／ 1 = エラー（決まりを破っている・判断できない・中断など）／ 20 = 確認待ち（AI 操作で、pr.create の答えがない）
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { branchList, isProtectedBranch } from "../shared/branches.ts";
import { EXIT } from "../shared/exit-codes.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { type PromoteDeps, runPromoteCheck } from "./promote-check.ts";

/** sft pr が使う部品（一方通行の確認の部品・ブラウザを開く部品など） */
export type PrDeps = {
    promote: PromoteDeps;
    /** ブラウザで URL を開く（開けなくても、呼び出し側が URL を表示する） */
    openBrowser: (url: string) => Promise<void>;
};

const NEXT_STATUS_FILE = "./sf-tools/logs/next-status.txt";

/** origin の URL を、https://github.com/<owner>/<repo> の形に直す（認証情報・ssh の形・末尾の .git を除く） */
export function normalizeOriginUrl(url: string): string {
    return url
        .trim()
        .replace(/^(https?:\/\/)[^@/]*@/, "$1")
        .replace(/^git@github\.com:/, "https://github.com/")
        .replace(/^ssh:\/\/git@github\.com\//, "https://github.com/")
        .replace(/\.git$/, "");
}

/** https://github.com/<OWNER>/<REPO> の形のときだけ、owner/repo を返す（それ以外・. と .. の REPO は null） */
export function repoSlug(url: string): string | null {
    const m = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)$/.exec(url);
    if (m === null || m[2] === "." || m[2] === "..") return null;
    return `${m[1]}/${m[2]}`;
}

type Plan = { next: string; prOpen: string; skipped: boolean; tiers: string[]; violations: string[]; error: string };

function readPlan(json: string): Plan | null {
    try {
        const j = JSON.parse(json) as {
            next_tier?: string;
            pr_open?: string;
            skipped?: boolean;
            tiers?: string[];
            violations?: { detail: string }[];
            error?: string;
        };
        return {
            next: j.next_tier ?? "",
            prOpen: j.pr_open ?? "",
            skipped: j.skipped === true,
            tiers: j.tiers ?? [],
            violations: (j.violations ?? []).map((v) => v.detail),
            error: j.error ?? "",
        };
    } catch {
        return null;
    }
}

/** sft pr の本体。次の段階への PR の出し先を確かめ、確認のうえ PR を出す。終了コードを返す */
export async function runPr(args: readonly string[], box: Toolbox, deps: PrDeps, ask: Ask): Promise<number> {
    const log = (level: string, text: string) => box.output.err(`[${level}] ${text}`);
    const die = (text: string): number => {
        log("ERROR", text);
        return EXIT.failure;
    };

    let create = false;
    let auto = false;
    let status = false;
    let title: string | null = null;
    let bodyFile: string | null = null;
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        if (a === "-v" || a === "--verbose") continue;
        if (a === "--create") create = true;
        else if (a === "--auto") auto = true;
        else if (a === "--status") status = true;
        else if (a === "--title") {
            if (i + 1 >= args.length) return die("--title には、PR の題名を指定してください。");
            title = args[++i] as string;
        } else if (a === "--body-file") {
            if (i + 1 >= args.length || args[i + 1] === "")
                return die("--body-file には、PR の本文のファイルを指定してください。");
            bodyFile = args[++i] as string;
        } else return die(`不明なオプションです: ${a}`);
    }
    if (status && (create || auto)) return die("--status は、--create・--auto と一緒には使えません。");
    if (create && auto) return die("--create と --auto は、一緒には使えません。");
    if (create) {
        if (title === null) return die("--create には、--title が要ります。");
        if (bodyFile === null) return die("--create には、--body-file が要ります。");
        if (title === "") return die("PR の題名が空です。");
        if (/[\r\n]/.test(title)) return die("PR の題名は 1 行にしてください（改行を含みます）。");
        if (!box.files.exists(bodyFile) || box.files.isDir(bodyFile))
            return die(`PR の本文のファイルがない、または読めません: ${bodyFile}`);
    } else if (title !== null || bodyFile !== null)
        return die("--title・--body-file は、--create と一緒に指定してください。");

    log("HEADER", "次のPR先を確認します (sft pr)");
    const sym = await box.run("git", ["symbolic-ref", "--short", "HEAD"]).catch(() => null);
    if (sym === null || sym.code !== 0 || sym.stdout.trim() === "") return die("現在のブランチを取得できません。");
    const current = sym.stdout.trim();
    const listFile = "sf-tools/config/branches.txt";
    const list = branchList(box.files.exists(listFile) ? box.files.readText(listFile) : null);
    if (isProtectedBranch(current, list.branches))
        return die(`${current} は保護ブランチ（${listFile}）のため、実行できません。`);

    log("INFO", "どの段階まで出たかを確かめています（promote-check --plan）...");
    // --status は、前回の結果を、新しい結果が出るまで残す（ランチャーが、待つあいだ前回の結果を出せる）。判断できなかったときは、結果を消して、理由（ERROR=）を書く
    if (!status) box.files.removeFile(NEXT_STATUS_FILE);
    // 判断できなかったとき: --status は、理由を ERROR= に書く（ランチャーが「確認できません: 理由」と出せるように。何も書かないと、確かめ直しても同じ表示のまま、理由が見えない）。対話の実行は、結果を消すだけ
    const dieStatus = async (text: string): Promise<number> => {
        box.files.removeFile(NEXT_STATUS_FILE);
        if (status) {
            const h = await box.run("git", ["rev-parse", "-q", "--verify", "HEAD"]).catch(() => null);
            if (h !== null && h.code === 0) {
                try {
                    box.files.makeDir("./sf-tools/logs");
                    box.files.writeText(
                        NEXT_STATUS_FILE,
                        `HEAD=${h.stdout.trim()}\nERROR=${text.replace(/[\r\n]+/g, " ").slice(0, 300)}\n`,
                    );
                } catch {
                    // 表示用のため、書けなくても続ける
                }
            }
        }
        return die(text);
    };
    const lines: string[] = [];
    const capture: Toolbox = { ...box, output: { out: (l) => lines.push(l), err: (l) => box.output.err(l) } };
    const rc = await runPromoteCheck(
        status ? ["--plan", "--json", "--quick"] : ["--plan", "--json"],
        capture,
        deps.promote,
    );
    const plan = readPlan(lines[lines.length - 1] ?? "");
    if (rc === 1) {
        log("ERROR", "一方通行のリリースの決まりを破っているため、PR を勧めません:");
        for (const d of plan?.violations ?? []) log("ERROR", `  ${d}`);
        return dieStatus("決まりを破っています（doc/design/one-way-promotion-design.md）。");
    }
    if (rc !== 0)
        return dieStatus(
            `次のPR先を判断できません: ${plan?.error || `promote-check の結果を読めません（終了コード ${rc}）`}`,
        );
    if (plan === null || plan.next === "" || plan.tiers.length === 0)
        return dieStatus("次のPR先を判断できません: promote-check の結果を読めません。");

    const head = await box.run("git", ["rev-parse", "-q", "--verify", "HEAD"]).catch(() => null);
    let statusWritten = false;
    if (head !== null && head.code === 0) {
        try {
            box.files.makeDir("./sf-tools/logs");
            box.files.writeText(
                NEXT_STATUS_FILE,
                `HEAD=${head.stdout.trim()}\nBRANCH=${current}\nAT=${box.clock.now().getTime()}\nNEXT=${plan.next}\nPR=${plan.prOpen}\nSKIPPED=${plan.skipped}\nTIERS=${plan.tiers.join(" ")}\n`,
            );
            statusWritten = true;
        } catch {
            // 表示用のため、失敗しても続ける（--status のときだけ、下で失敗にする）
        }
    }
    if (status) {
        if (!statusWritten) return dieStatus(`判定の結果を書けませんでした: ${NEXT_STATUS_FILE}`);
        log("SUCCESS", `判定の結果を書きました（${NEXT_STATUS_FILE}。次の段階: ${plan.next}）`);
        return EXIT.ok;
    }

    // 対象のファイルにコミット前の変更があるときは、PR に入らないので、次の PR 先を勧めない
    if (!plan.skipped) {
        const targets = ["deploy-target.txt", "remove-target.txt"].map((f) => `sf-tools/release/${current}/${f}`);
        const dirty = await box.run("git", ["status", "--porcelain", "--", ...targets]).catch(() => null);
        if (dirty !== null && dirty.code === 0 && dirty.stdout.trim() !== "") {
            const fact =
                "ターゲットファイルに、コミットしていない変更があります（PR に入りません）。先に Push してください。";
            if (create) return die(fact);
            log("WARNING", fact);
            return EXIT.ok;
        }
    }

    // --- 表示（段階は、下から順） ---
    const width = Math.max(...plan.tiers.map((t) => t.length));
    box.output.err("");
    box.output.err(`  ${current} のリリース状況（先端のコミット）`);
    box.output.err("  ────────────────────────────");
    let passed = true;
    for (const t of plan.tiers) {
        const name = t.padEnd(width);
        if (plan.next !== "none" && t === plan.next) {
            passed = false;
            box.output.err(
                plan.prOpen !== "" ? `    → ${name}   PR発行中（#${plan.prOpen}）` : `    ▶ ${name}   次のPR先`,
            );
        } else if (passed) box.output.err(`    ✓ ${name}   リリース済み（このコミット）`);
        else box.output.err(`    ✗ ${t}`);
    }
    box.output.err("");

    // 次の PR 先の理由: 印は「このコミット」に付くため、新しいコミットを積むと、前のコミットが出済みでも、最初の段階から出し直しになる
    if (!plan.skipped && plan.next !== "none" && plan.prOpen === "" && plan.tiers[0] === plan.next) {
        const short = head !== null && head.code === 0 ? ` ${head.stdout.trim().slice(0, 7)}` : "";
        log(
            "INFO",
            `この先端のコミット${short}は、まだ ${plan.next} に出ていません（新しいコミットを積むと、前のコミットが出済みでも、${plan.tiers.join(" → ")} の順に、最初の段階から出します）。`,
        );
    }
    if (plan.skipped) {
        log(
            "INFO",
            "ターゲットファイル（deploy-target.txt・remove-target.txt）に対象がないため、出すものがありません。",
        );
        return EXIT.ok;
    }
    if (plan.next === "none") {
        log("SUCCESS", "全段階にリリース済みです！");
        return EXIT.ok;
    }
    if (plan.prOpen !== "") {
        log(
            "INFO",
            `${plan.next} への PR（#${plan.prOpen}）が発行済みです。検証が緑になってから、マージしてください。`,
        );
        return EXIT.ok;
    }

    let question = `${plan.next} にPRを出しますか？`;
    const idx = plan.tiers.indexOf(plan.next);
    if (idx > 0) question = `${plan.tiers[idx - 1]} の組織で、動作を確かめ終えましたか？ ${question}`;
    const answer = await ask("pr.create", question);
    if (answer === "need") return EXIT.needAnswer;
    if (answer === "quit" || answer === "interrupted") return die("中断しました。");
    if (answer === "no") {
        log("INFO", "PR 作成をスキップしました。");
        return EXIT.ok;
    }

    const remote = await box.run("git", ["remote", "get-url", "origin"]).catch(() => null);
    const repoUrl = remote !== null && remote.code === 0 ? normalizeOriginUrl(remote.stdout) : "";
    if (repoUrl === "") return die("origin の URL を取得できません。");
    const slug = repoSlug(repoUrl);
    // --auto: gh が使える（入っていて、ログイン済み）ときだけ gh で作る。使えなければ、ブラウザの画面に落とす
    let ghReady = false;
    if (auto && slug !== null) ghReady = ((await box.run("gh", ["auth", "status"]).catch(() => null))?.code ?? 1) === 0;
    if (create || ghReady) {
        if (slug === null)
            return die(
                `origin が GitHub のリポジトリ（https://github.com/<OWNER>/<REPO>）の形ではないため、PR を作れません: ${repoUrl}`,
            );
        let prTitle = title ?? current;
        let content = `--body-file=${bodyFile}`;
        if (auto) {
            prTitle = current;
            const subjects = await box
                .run("git", ["log", "-n", "30", "--format=%s", `origin/${plan.next}..HEAD`])
                .catch(() => null);
            const list =
                subjects !== null && subjects.code === 0
                    ? subjects.stdout.split("\n").filter((l) => l.trim() !== "")
                    : [];
            content = `--body=${list.length > 0 ? `変更の要約（コミット）:\n\n${list.map((l) => `- ${l}`).join("\n")}\n` : `${current} の変更です。`}`;
        }
        log("INFO", `PR を作ります（${slug}・${plan.next} ← ${current}）: ${prTitle}`);
        const made = await box
            .run(
                "gh",
                ["pr", "create", "--repo", slug, "--base", plan.next, "--head", current, `--title=${prTitle}`, content],
                { input: "" },
            )
            .catch(() => null);
        if (made === null || made.code !== 0) {
            log("ERROR", "gh pr create の出力:");
            for (const l of (made?.output ?? "").split("\n")) if (l !== "") log("ERROR", `  ${l}`);
            return die("PR を作れませんでした（gh pr create）。");
        }
        const prUrl = made.stdout.trim().split("\n").pop() ?? "";
        log("SUCCESS", `PR を作りました: ${prUrl}`);
        if (auto) {
            // レビュアー: 設定ファイルの GitHub ユーザー名（形が正しいものだけ）。付けられなくても PR は残す
            const file = "sf-tools/config/reviewers.txt";
            const names = (box.files.exists(file) ? box.files.readText(file) : "")
                .split("\n")
                .map((l) => l.replace(/\r$/, "").trim())
                .filter((l) => /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(l));
            if (names.length > 0 && /^https:\/\/github\.com\//.test(prUrl)) {
                const r = await box
                    .run("gh", ["pr", "edit", prUrl, "--add-reviewer", names.join(",")])
                    .catch(() => null);
                if (r !== null && r.code === 0) log("INFO", `レビュアーを指定しました: ${names.join(", ")}`);
                else log("WARNING", `レビュアーを指定できませんでした（PR は作成済みです）: ${names.join(", ")}`);
            }
        }
        return EXIT.ok;
    }
    const url = `${repoUrl}/compare/${plan.next}...${current}?expand=1`;
    log("INFO", "ブラウザでPR作成画面を開きます...");
    await deps.openBrowser(url).catch(() => undefined);
    box.output.err(`  ${url}`); // 開けなかった場合に備えて、URL も表示する
    return EXIT.ok;
}
