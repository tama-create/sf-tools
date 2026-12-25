/**
 * sft project create の Phase 6〜10。
 *   6. GitHub の Token: Classic の PAT（repo・workflow）を作るページを開き、貼り付けてもらって確かめる（ログイン名・X-OAuth-Scopes・
 *      リポジトリの管理者）。3 回まで。Secret PAT_TOKEN に標準入力で登録し、Phase 8 の push のため、状態ファイルに PAT_TOKEN_VALUE を追記する
 *   7. Slack: App の作り方を出してページを開く → Bot Token（xoxb-。* で表示）→ Secret SLACK_BOT_TOKEN。チャンネル ID（C… / G…）→
 *      Variable SLACK_CHANNEL_ID。Bot の招待（/invite \@sf-notify-<XXXX>）を案内して Enter を待つ
 *   8. 初回のコミット（生成物でない未コミットの変更があれば止める。--only のとき、または送っていないコミットがあるときは、コミットの前に一覧を見せて確認する）: git add -A → 差分があれば commit（pre-commit フックは動く）→ PAT で main を push → branches.txt の main 以外の
 *      ブランチを、なければ作って push → 状態ファイルから PAT_TOKEN_VALUE の行を消す（残れば止める）→ フックを入れ直す。
 *      PAT は、URL・引数・.git/config に入れない（git の認証ヘルパーを、この 1 回だけ差し替え、環境変数 SF_INIT_PUSH_TOKEN から渡す）
 *   9. リポジトリの設定: gh repo edit（既定のブランチ・マージの方法など）・Ruleset protect-main / protect-staging / protect-develop（同名を消してから作る。
 *      必須のチェックは、ジョブ名だけ。develop は「デプロイ検証」だけ、main / staging は「順序チェック」も）。無料プランの非公開リポジトリは 1 行の知らせで飛ばし、ほかの失敗は WARNING で続けるが、
 *      同名の Ruleset を消したあとの作成に失敗したら、止める
 *  10. Salesforce の接続: ~/.sf-jwt/<REPO_NAME>/server.key・server.crt（あれば再利用を聞く。発行先が空なら証明書だけ作り直す。作り直すときは、新しい組ができてから置き換える）→
 *      SF_PRIVATE_KEY（base64 の 1 行。標準入力）→ 段階ごとに registerJwtSecretEca（eca.ts）。前回完了した段階は飛ばす（進捗の記録と、
 *      Secret SF_CONSUMER_KEY_<接尾辞> があるとき。鍵を作り直したときは飛ばさない）
 *
 * @packageDocumentation
 */

import { requiredStatusCheckNamesFor } from "../shared/branches.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { assertOnlyGeneratedChanges, BRANCHES_REL, nonMainBranches, repoBox } from "./create-setup.ts";
import {
    appendState,
    type CreateCtx,
    CreateStop,
    confirmYes,
    dropStateLines,
    exec,
    linkedKeyPath,
    must,
    state,
} from "./create-state.ts";
import { setupHooks } from "./doctor.ts";
import { registerJwtSecretEca } from "./eca.ts";
import { base64 } from "./verify-gh.ts";

const lines = (box: Toolbox, ls: string[]) => {
    for (const l of ls) box.output.err(l);
};

/** Classic の PAT の作成ページ（説明・権限・期限を、URL で入れておく） */
export const patNewUrl = (project: string) =>
    `https://github.com/settings/tokens/new?description=sf-metasync-${project}&scopes=repo,workflow&default_expires_at=none`;

/** Token を確かめる。使えなければ、理由と直し方を出して false（Token は GH_TOKEN で渡し、引数に出さない） */
export async function verifyPat(box: Toolbox, token: string, repo: string, project: string): Promise<boolean> {
    const w = (s: string) => box.output.err(`[WARNING] ${s}`);
    const env = { GH_TOKEN: token };
    const url = patNewUrl(project);
    const login = (await exec(box, "gh", ["api", "user", "--jq", ".login"], { env }))?.stdout.trim() ?? "";
    if (login === "") {
        w(
            "Token を確認できませんでした。コピーした Token が、途中で切れていないか、確認してください（有効期限切れ・通信の失敗の可能性もあります）。",
        );
        return false;
    }
    const head = (await exec(box, "gh", ["api", "user", "--include"], { env }))?.stdout.replace(/\r/g, "") ?? "";
    const scopeLine = head.split("\n").find((l) => /^x-oauth-scopes:/i.test(l));
    const scopes = scopeLine === undefined ? "" : scopeLine.replace(/^[^:]*:\s*/, "").replace(/ /g, "");
    if (scopes === "") {
        w(`この Token は、種類が違います（Classic の Token が必要です）。作成ページから、作り直してください: ${url}`);
        return false;
    }
    const list = scopes.split(",");
    for (const need of ["repo", "workflow"])
        if (!list.includes(need)) {
            w(
                `この Token には、「${need}」の権限がありません。作成ページで、${need} にチェックが入っていることを確認して、作り直してください: ${url}`,
            );
            return false;
        }
    const admin =
        (await exec(box, "gh", ["api", `repos/${repo}`, "--jq", ".permissions.admin"], { env }))?.stdout.trim() ?? "";
    if (admin !== "true") {
        w(
            `この Token は ${login} さんのものですが、${repo} の管理者ではありません。${repo.split("/")[0]}（組織の場合は、その組織の管理者）のアカウントで、作り直してください: ${url}`,
        );
        return false;
    }
    box.output.err(`[SUCCESS] Token を確認できました（${login} さんの Token / 権限: ${scopes}）。`);
    return true;
}

/** Phase 6: GitHub の Token（PAT）を作って確かめ、Secret PAT_TOKEN に登録する */
export async function phasePatToken(ctx: CreateCtx): Promise<void> {
    const box = ctx.admin;
    const s = state(ctx, "REPO_FULL_NAME", "PROJECT_NAME");
    const repo = s.REPO_FULL_NAME as string;
    const project = s.PROJECT_NAME as string;
    const owner = repo.split("/")[0] ?? "";
    const url = patNewUrl(project);
    box.output.err("[HEADER] PAT_TOKEN の設定");
    lines(box, [
        "",
        "  GitHub の Token（アクセス用の合言葉）を作って、登録します。",
        "  自動で動くワークフローが、このリポジトリを更新するために必要です。",
        "  （SF-TOOLS が公開リポジトリであることとは、関係ありません）",
        "",
        `  【作るアカウント】 ${owner}`,
        "      ・組織のリポジトリの場合は、その組織の管理者のアカウントです",
        "      ・ブラウザが別のアカウントでログインしている場合は、先に、切り替えてください",
        "",
        "  いま、ブラウザで Token の作成ページを開きます。やることは 3 つです。",
        "    1. ページの一番下の「Generate token」ボタンを押す",
        "         （入力済みの内容は、そのままで構いません）",
        `           Note: sf-metasync-${project} / Expiration: No expiration / Scopes: repo, workflow`,
        "         ※ 名前は、どのプロジェクトの Token かを、後で見分けるためです。",
        "           期限なしは、期限が切れると自動の同期が止まるためです（不要になったら、GitHub で削除できます）",
        "    2. 表示された Token（ghp_ で始まる文字列）を、コピーする",
        "         ※ Token は、この 1 回しか表示されません",
        "    3. このターミナルに戻って、貼り付けて、Enter を押す",
        "         ※ 貼り付けると、文字の数だけ * が並びます（Token の中身は、画面に出ません）。そのまま Enter を押してください",
        "         ※ Git Bash は、右クリックで貼り付けます（Shift+Insert でも貼り付けられます）",
        "",
        "  ブラウザが開かない場合は、次の URL を開いてください:",
        `    ${url}`,
        "",
        "  （以前に作って、保存してある Token があれば、それを貼り付けても構いません）",
        "",
    ]);
    await ctx.deps.openBrowser(url).catch(() => undefined);
    let token = "";
    for (let attempt = 1; ; attempt++) {
        const v = await ctx.deps.prompts.secret(
            "  ▶ ここに Token を貼り付けて、Enter を押してください（* で表示されます・q で中断）：",
        );
        if (v === "quit") throw new CreateStop(1, "中断しました。");
        box.output.err("[INFO] Token を受け取りました。GitHub に問い合わせて、確認しています...");
        if (await verifyPat(box, v, repo, project)) {
            token = v;
            break;
        }
        if (attempt >= 3) throw new CreateStop(1, `PAT_TOKEN の検証に ${attempt} 回失敗しました。`);
        box.output.err(
            `[WARNING] もう一度、貼り付けてください（あと ${3 - attempt} 回）。Token を作り直した場合は、新しい Token を貼り付けてください。`,
        );
    }
    box.output.err("");
    await must(box, "gh", ["secret", "set", "PAT_TOKEN", "-R", repo], "PAT_TOKEN の登録に失敗しました。", {
        input: token,
    });
    // Phase 8 の push で使う（Phase 8 が push のあとに消す。後処理でも消す）
    appendState(ctx, "PAT_TOKEN_VALUE", token);
    box.output.err("[SUCCESS] 完了: PAT_TOKEN の設定 OK。");
}

/** Phase 7: Slack の Bot Token とチャンネル ID を登録する */
export async function phaseSlack(ctx: CreateCtx): Promise<void> {
    const box = ctx.admin;
    const s = state(ctx, "REPO_FULL_NAME", "PROJECT_NAME");
    const repo = s.REPO_FULL_NAME as string;
    const project = s.PROJECT_NAME as string;
    const { prompts } = ctx.deps;
    box.output.err("[HEADER] Slack 連携の設定");
    lines(box, [
        "",
        "  ブラウザで Slack API ページを開きます。",
        "  以下の手順で Bot Token を取得してください:",
        "",
        "    1. 「Create New App」をクリック",
        "    2. 「From scratch」の下の「Pick features」を選んで「Continue」",
        "    3. 以下を設定して「Continue」:",
        `       App name  : sf-notify-${project}`,
        "       Workspace : 通知先のワークスペースを選択",
        "    4. 検索欄に chat:write と入力して選び「Continue」（次の画面は、何も足さずに「Continue」）",
        "    5. 「Create and Install」→「許可する」",
        "    6. 「Go to App Settings」→ 左メニュー「OAuth & Permissions」",
        "    7. 「OAuth Tokens」の「Bot User OAuth Token」（xoxb-...）をコピー",
        "",
    ]);
    await ctx.deps.openBrowser("https://api.slack.com/apps").catch(() => undefined);
    if (!(await prompts.enter("Bot Token を取得したら Enter を押してください...")))
        throw new CreateStop(1, "中断しました。");
    let token = "";
    for (;;) {
        const v = await prompts.secret("  Bot User OAuth Token を貼り付けてください（* で表示されます・q で中断）：");
        if (v === "quit") throw new CreateStop(1, "中断しました。");
        if (/^xoxb-[A-Za-z0-9-]+$/.test(v)) {
            token = v;
            break;
        }
        box.output.err(
            "[WARNING] Bot User OAuth Token の形式ではありません（xoxb- で始まる文字列です）。入力し直してください。",
        );
    }
    box.output.err("");
    await must(box, "gh", ["secret", "set", "SLACK_BOT_TOKEN", "-R", repo], "SLACK_BOT_TOKEN の登録に失敗しました。", {
        input: token,
    });
    box.output.err("[SUCCESS] SLACK_BOT_TOKEN を登録しました。");
    lines(box, [
        "",
        "  通知先 Slack チャンネルの ID を入力します。",
        "",
        "  通知先は、このプロジェクトを使う全員が参加する共有チャンネルにしてください。",
        "  チャンネルがまだ無い場合は、Slack で先に作成しておいてください（既存のチャンネルでも構いません）。",
        "  ダイレクトメッセージ（DM）は、本人にしか届かないため使えません。",
        "",
        "  確認方法: チャンネルを開く → チャンネル名をクリック → 最下部に「チャンネル ID」",
        "            C から始まる文字列（例: C01ABCDEFGH）",
        "",
    ]);
    // 通知が共有されない D（DM）・U（ユーザー）などは受け付けない
    let channel = "";
    for (;;) {
        const v = await prompts.text("  チャンネル ID（q で中断）：");
        if (v === "quit") throw new CreateStop(1, "中断しました。");
        if (/^[CG][A-Z0-9]{8,}$/.test(v)) {
            channel = v;
            break;
        }
        box.output.err(
            `[WARNING] 「${v}」はチャンネル ID の形式ではありません（チャンネル ID は C または G で始まります。D はダイレクトメッセージ、U はユーザーの ID で、通知先には使えません）。入力し直してください。`,
        );
    }
    await must(
        box,
        "gh",
        ["variable", "set", "SLACK_CHANNEL_ID", "-R", repo],
        "SLACK_CHANNEL_ID の登録に失敗しました。",
        { input: channel },
    );
    box.output.err("[SUCCESS] SLACK_CHANNEL_ID を登録しました。");
    box.output.err("");
    box.output.err("[WARNING] 【重要】Slack チャンネルへの Bot 招待が必要です");
    lines(box, [
        "  通知先チャンネルで以下のコマンドを実行してください:",
        "",
        `    /invite @sf-notify-${project}`,
        "",
        "  Bot がチャンネルに参加していないと通知が届きません。",
        "  また、通知を見る人は、このチャンネルに参加してください。",
        "",
    ]);
    if (!(await prompts.enter("Bot の招待が完了したら Enter を押してください...")))
        throw new CreateStop(1, "中断しました。");
    box.output.err("[SUCCESS] 完了: Slack 連携の設定 OK。");
}

/**
 * PAT で push するための git の設定（引数の前に付ける）。認証ヘルパーを空にしてから、環境変数 SF_INIT_PUSH_TOKEN を返すヘルパーだけにする
 * （Token は URL・引数・.git/config に入らない。ヘルパーは git 付属の sh が動かす）
 */
export const PUSH_AUTH = [
    "-c",
    "credential.helper=",
    "-c",
    'credential.helper=!f() { echo username=x-access-token; echo "password=$SF_INIT_PUSH_TOKEN"; }; f',
];

/** push されるコミットを見せて確認する（withStatus か、送っていないコミットがあれば、未コミットの変更も。何もなければ聞かない） */
async function confirmPush(ctx: CreateCtx, repo: Toolbox, withStatus: boolean): Promise<void> {
    const err = (l: string) => repo.output.err(l);
    const ahead = await exec(repo, "git", ["log", "--stat", "--oneline", "origin/main..HEAD"]);
    // origin/main がまだない（初めての push）なら、手元の全部が対象
    const commits = ahead?.code === 0 ? ahead : await exec(repo, "git", ["log", "--stat", "--oneline"]);
    const lines = [
        ...(commits?.code === 0 ? commits.stdout.split("\n") : []),
        // 聞くとき（--only、または送っていないコミットがあるとき）は、未コミットの変更も見せる
        ...(withStatus || (commits?.code === 0 && commits.stdout.trim() !== "")
            ? ((await exec(repo, "git", ["status", "--short", "--untracked-files=all"]))?.stdout ?? "").split("\n")
            : []),
    ].filter((l) => l !== "");
    if (lines.length === 0) return;
    err("[INFO] コミット・push する内容:");
    for (const l of lines) err(`  ${l}`);
    if (!(await confirmYes(ctx.ask, "上記をコミットして push しますか？"))) throw new CreateStop(1, "中断しました。");
}

/** Phase 8: 初回のコミットを作り、main と各段階のブランチを push する */
export async function phaseInitialCommit(ctx: CreateCtx): Promise<void> {
    const s = state(ctx, "REPO_DIR", "REPO_FULL_NAME");
    const token = s.PAT_TOKEN_VALUE ?? "";
    if (token === "")
        throw new CreateStop(1, "PAT_TOKEN_VALUE が未設定です。Phase 6 が完了しているか確認してください。");
    const repo = repoBox(ctx, s.REPO_DIR as string);
    const err = (l: string) => repo.output.err(l);
    err("[HEADER] 初回コミット＆プッシュ");
    err("[INFO] 初回コミット＆プッシュを実行中...");
    const head = await exec(repo, "git", ["symbolic-ref", "--short", "HEAD"]);
    if (head?.stdout.trim() !== "main")
        throw new CreateStop(1, `クローンが main ではありません（${head?.stdout.trim() || "不明"}）: ${s.REPO_DIR}`);
    await assertOnlyGeneratedChanges(ctx, s.REPO_DIR as string);
    // --only で Phase 8 だけを動かすときは、手で直した内容（コミット済みを含む）も入りうるので、確かめてから進む
    // 通しの実行・再開でも、送っていないコミットがあれば確認する（手で足したコミットを、黙って push しないように）
    await confirmPush(ctx, repo, !ctx.tierResume);
    await must(repo, "git", ["add", "-A"], "git add に失敗しました。");
    if ((await exec(repo, "git", ["diff", "--cached", "--quiet"]))?.code === 0)
        err("[INFO] コミットする変更がありません。コミットをスキップします。");
    else {
        err("[INFO] 変更ファイル:");
        for (const l of ((await exec(repo, "git", ["status", "--short"]))?.stdout ?? "")
            .split("\n")
            .filter((x) => x !== ""))
            err(`  ${l}`);
        // --no-verify を付けない（Phase 4 で入れた pre-commit フックを動かす）
        await must(repo, "git", ["commit", "-m", "chore: SF-TOOLS 初期セットアップ"], "git commit に失敗しました。");
    }
    const env = { SF_INIT_PUSH_TOKEN: token, GIT_TERMINAL_PROMPT: "0" };
    // .github/workflows/ を含むため、workflow の権限を持つ PAT で push する（gh の OAuth は workflow の権限を持たない）
    await must(
        repo,
        "git",
        [...PUSH_AUTH, "push", "--no-verify", "origin", "refs/heads/main:refs/heads/main"],
        "git push に失敗しました。",
        {
            env,
        },
    );
    const text = repo.files.exists(BRANCHES_REL) ? repo.files.readText(BRANCHES_REL) : "";
    for (const b of nonMainBranches(text)) {
        if (
            (await exec(repo, "git", [...PUSH_AUTH, "ls-remote", "--exit-code", "--heads", "origin", b], { env }))
                ?.code === 0
        ) {
            err(`[INFO] ${b} — スキップ（既に存在）`);
            continue;
        }
        // 手元に同じ名前のブランチがあり、main にないコミットがあれば、止める（checkout -B で失わないように）
        if (
            (await exec(repo, "git", ["rev-parse", "--verify", "--quiet", `refs/heads/${b}`]))?.code === 0 &&
            (await exec(repo, "git", ["merge-base", "--is-ancestor", b, "main"]))?.code !== 0
        )
            throw new CreateStop(
                1,
                `手元の ${b} ブランチに、main にないコミットがあります。確かめて、push するか消してから、実行してください。`,
            );
        await must(repo, "git", ["checkout", "-B", b], `${b} ブランチの作成に失敗しました。`);
        await must(
            repo,
            "git",
            [...PUSH_AUTH, "push", "--no-verify", "-u", "origin", `refs/heads/${b}:refs/heads/${b}`],
            `${b} ブランチのプッシュに失敗しました。`,
            { env },
        );
        await must(repo, "git", ["checkout", "main"], "main への切り替えに失敗しました。");
        err(`[SUCCESS] ${b} ブランチを作成しました。`);
    }
    // push が終わったら、Token を状態ファイルに残さない（消せなければ止める）
    try {
        dropStateLines(ctx.admin, ctx.envFile, /^PAT_TOKEN_VALUE=/);
    } catch {
        throw new CreateStop(
            1,
            `状態ファイルから PAT_TOKEN_VALUE の行を削除できませんでした: ${ctx.adminDir}/${ctx.envFile}`,
        );
    }
    if ((state(ctx).PAT_TOKEN_VALUE ?? "") !== "")
        throw new CreateStop(1, `状態ファイルに PAT_TOKEN_VALUE の行が残っています: ${ctx.adminDir}/${ctx.envFile}`);
    err("[SUCCESS] 初回コミット＆プッシュ完了。");
    // フックを入れ直す（この Phase の push は --no-verify のため、フックを動かしていない）
    await setupHooks(repo, ctx.deps.doctor);
    err("[SUCCESS] 完了: 初回コミット＆プッシュ OK。");
}

/**
 * Ruleset の本文（protect-main / protect-staging / protect-develop。必須のチェックは、ワークフローの「ジョブ名」だけ。
 * integration_id 15368 = GitHub Actions）。必須のチェックは段階で違う（requiredStatusCheckNamesFor。develop は「デプロイ検証」だけ）
 */
export function rulesetBody(name: string, branch: string): string {
    return JSON.stringify(
        {
            name,
            target: "branch",
            enforcement: "active",
            conditions: { ref_name: { include: [`refs/heads/${branch}`], exclude: [] } },
            bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
            rules: [
                { type: "deletion" },
                { type: "non_fast_forward" },
                {
                    type: "required_status_checks",
                    parameters: {
                        strict_required_status_checks_policy: false,
                        do_not_enforce_on_create: false,
                        required_status_checks: requiredStatusCheckNamesFor(branch).map((context) => ({
                            context,
                            integration_id: 15368,
                        })),
                    },
                },
            ],
        },
        null,
        2,
    );
}

/** 同名の Ruleset を消す（再実行のため）。一覧を読めない・数字以外の行があれば、消さずに WARNING */
export async function deleteExistingRuleset(box: Toolbox, repo: string, name: string): Promise<number> {
    const r = await exec(box, "gh", [
        "api",
        `repos/${repo}/rulesets`,
        "--paginate",
        "--jq",
        `.[] | select(.name=="${name}") | .id`,
    ]);
    if (r === null || r.code !== 0) {
        box.output.err(
            `[WARNING] 既存の ${name} を確認できなかったため、削除をスキップします（プランの制限などの可能性があります）。`,
        );
        return 0;
    }
    const ids = r.stdout
        .replace(/\r/g, "")
        .split("\n")
        .filter((l) => l !== "");
    if (ids.some((id) => !/^[0-9]+$/.test(id))) {
        box.output.err(`[WARNING] 既存の ${name} を確認できなかったため、削除をスキップします（想定外の応答です）。`);
        return 0;
    }
    let deleted = 0;
    for (const id of ids) {
        if ((await exec(box, "gh", ["api", "--method", "DELETE", `repos/${repo}/rulesets/${id}`]))?.code === 0) {
            deleted++;
            box.output.err(`[INFO] 既存の ${name} (id: ${id}) を削除しました。`);
        } else box.output.err(`[WARNING] 既存の ${name} (id: ${id}) の削除に失敗しました。`);
    }
    return deleted;
}

/** Phase 9: リポジトリの設定（既定のブランチ・マージの方法・Ruleset） */
export async function phaseRepoRules(ctx: CreateCtx): Promise<void> {
    const box = ctx.admin;
    const err = (l: string) => box.output.err(l);
    const s = state(ctx, "REPO_FULL_NAME");
    const repo = s.REPO_FULL_NAME as string;
    err("[HEADER] GitHub リポジトリ設定・Ruleset の適用");
    err("[INFO] [1/4] リポジトリ基本設定を適用中...");
    const edit = await exec(box, "gh", [
        "repo",
        "edit",
        repo,
        "--default-branch",
        "main",
        "--enable-issues",
        "--enable-projects",
        "--enable-wiki",
        "--enable-discussions=false",
        "--enable-merge-commit",
        "--enable-squash-merge",
        "--enable-rebase-merge",
        "--delete-branch-on-merge=false",
    ]);
    if (edit?.code === 0) err("[SUCCESS] リポジトリ基本設定を適用しました。");
    else err("[WARNING] リポジトリ基本設定の適用に失敗しました。手動で設定してください。");
    // 無料プランの非公開リポジトリは、Ruleset が使えない。失敗に見えないよう、1 行で知らせて終える
    const probe = await exec(box, "gh", ["api", `repos/${repo}/rulesets`, "--jq", "length"]);
    if (probe !== null && probe.code !== 0 && /Upgrade to GitHub/i.test(`${probe.stdout}\n${probe.stderr}`)) {
        err(
            "[INFO] [2/4] ブランチの保護（Ruleset）は、無料プランの非公開リポジトリでは使えないため、設定しません（想定どおりです）。",
        );
        err("[SUCCESS] 完了: GitHub リポジトリ設定 OK。");
        return;
    }
    // 失敗を WARNING にする理由: 無料プランの Private リポジトリなど、Ruleset が使えない場合があるため
    for (const [i, branch] of [
        [2, "main"],
        [3, "staging"],
        [4, "develop"],
    ] as const) {
        const name = `protect-${branch}`;
        err(`[INFO] [${i}/4] Ruleset: ${name} を作成中...`);
        const deleted = await deleteExistingRuleset(box, repo, name);
        const r = await exec(box, "gh", ["api", "--method", "POST", `repos/${repo}/rulesets`, "--input", "-"], {
            input: rulesetBody(name, branch),
        });
        if (r?.code === 0) err(`[SUCCESS] ${name} を作成しました。`);
        else if (deleted > 0)
            // 消したのに作れないと、ブランチの保護がなくなったままになる
            throw new CreateStop(
                1,
                `${name} を消したあと、作り直せませんでした（${branch} が保護されていません）。もう一度実行してください。`,
            );
        else err(`[WARNING] ${name} の作成に失敗しました（無料プランでは利用不可の場合があります）。`);
    }
    err("[SUCCESS] 完了: GitHub リポジトリ設定・Ruleset の適用 OK。");
}

const OPENSSL_ENV = { MSYS_NO_PATHCONV: "1" };

/** 証明書の発行先（subject）: "ok" 入っている / "empty" 空 / "unreadable" 読めない */
async function certSubject(box: Toolbox, crt: string): Promise<"ok" | "empty" | "unreadable"> {
    const r = await exec(box, "openssl", ["x509", "-in", crt, "-noout", "-subject"], { env: OPENSSL_ENV });
    if (r === null || r.code !== 0) return "unreadable";
    return r.stdout.replace(/^subject=/, "").replace(/\s/g, "") === "" ? "empty" : "ok";
}

/** 秘密鍵から、発行先つきの自己署名証明書（10 年）を作る（Node から直接 openssl を動かすので、-subj は / のままでよい） */
const issueCert = (box: Toolbox, key: string, crt: string, repoName: string) =>
    exec(
        box,
        "openssl",
        ["req", "-new", "-x509", "-days", "3650", "-key", key, "-out", crt, "-subj", `/CN=sf-jwt-${repoName}`],
        {
            env: OPENSSL_ENV,
        },
    );

/** 既存の証明書の発行先が空なら、秘密鍵はそのままで、証明書だけを作り直す（以前の SF-TOOLS の Mac・Linux の不具合の直し）。置き場がリンクなら止める */
export async function ensureCertSubject(box: Toolbox, dir: string, repoName: string): Promise<void> {
    const crt = `${dir}/server.crt`;
    if (box.files.isLink?.(crt)) throw new CreateStop(1, `証明書がリンクです。実体のファイルにしてください: ${crt}`);
    if ((await certSubject(box, crt)) !== "empty") return;
    box.output.err(
        "[WARNING] 既存の証明書の発行先（subject）が空です。このままでは、Salesforce が「証明書ではありません」と拒否します。",
    );
    box.output.err(`[WARNING]   秘密鍵はそのままで、証明書だけを作り直します: ${crt}`);
    const tmp = `${crt}.tmp`;
    box.files.removeFile(tmp); // openssl は、リンクの先にも書く
    const r = await issueCert(box, `${dir}/server.key`, tmp, repoName);
    if (r === null || r.code !== 0) {
        box.files.removeFile(tmp);
        throw new CreateStop(1, "証明書の再発行に失敗しました。");
    }
    if ((await certSubject(box, tmp)) !== "ok") {
        box.files.removeFile(tmp);
        throw new CreateStop(1, "再発行した証明書の発行先（subject）が空、または読み取れません。");
    }
    box.files.writeText(crt, box.files.readText(tmp));
    box.files.removeFile(tmp);
    box.output.err("[SUCCESS] 証明書を作り直しました（秘密鍵は、そのままです）。");
}

/**
 * できた組（鍵と証明書）を、置き場所の組と置き換える。片方だけ書けて食い違わないように、失敗したら元の組に戻す。
 * 書く前に消す（リンクの先に書かない）。同期の処理なので、Ctrl+C が置き換えの途中に割り込むことはない
 */
function replacePair(box: Toolbox, dir: string, from: readonly string[], to: readonly string[]): void {
    const put = (texts: readonly (string | null)[]) =>
        to.forEach((path, i) => {
            box.files.removeFile(path);
            const text = texts[i];
            if (typeof text === "string") box.files.writeText(path, text);
        });
    let next: string[];
    let before: (string | null)[];
    try {
        next = from.map((path) => box.files.readText(path));
        before = to.map((path) => (box.files.exists(path) ? box.files.readText(path) : null));
    } catch {
        throw new CreateStop(1, `鍵と証明書を読めないため、置き換えませんでした: ${dir}`);
    }
    try {
        put(next);
    } catch {
        try {
            put(before);
        } catch {
            throw new CreateStop(
                1,
                `鍵と証明書の保存に失敗し、元にも戻せませんでした。${dir} の server.key と server.crt を両方消して、もう一度実行してください。`,
            );
        }
        throw new CreateStop(1, `鍵と証明書の保存に失敗しました（元の状態に戻しました）: ${dir}`);
    }
}

/**
 * JWT 用の秘密鍵（RSA 2048・PKCS#1）と証明書（自己署名・3650 日・CN=sf-jwt-<REPO_NAME>）を作る。両方あれば、発行先だけを直す。
 * replace が true なら、両方あっても作り直す。新しい組は別の名前で作り、できてから置き換える（途中で失敗しても、古い組は残る）
 */
export async function generateJwtCert(
    box: Toolbox,
    restrict: (p: string) => void,
    dir: string,
    repoName: string,
    replace = false,
): Promise<void> {
    const err = (l: string) => box.output.err(l);
    try {
        box.files.makeDir(dir);
    } catch {
        throw new CreateStop(1, `JWT 用証明書の保存先を作成できません: ${dir}`);
    }
    restrict(dir);
    const key = `${dir}/server.key`;
    const crt = `${dir}/server.crt`;
    if (!replace && box.files.exists(key) && box.files.exists(crt)) {
        err(`[INFO] 既存の証明書を使用します（スキップ）: ${dir}/`);
        err(`[INFO]   秘密鍵: ${key}`);
        err(`[INFO]   証明書: ${crt}`);
        await ensureCertSubject(box, dir, repoName);
        return;
    }
    err(`[INFO] JWT 用証明書を生成中: ${dir}/`);
    const tmp = `${key}.tmp`;
    const newKey = `${key}.new`;
    const newCrt = `${crt}.new`;
    const scratch = [tmp, newKey, newCrt];
    // openssl は、リンクの先にも書く。先に消して、新しいファイルを作らせる
    for (const f of scratch) box.files.removeFile(f);
    try {
        const g = await exec(box, "openssl", ["genrsa", "-out", tmp, "2048"], { env: OPENSSL_ENV });
        if (g === null || g.code !== 0)
            throw new CreateStop(1, "秘密鍵の生成に失敗しました。openssl がインストールされているか確認してください。");
        // OpenSSL 3.x の genrsa は PKCS#8 を出すため、-traditional で PKCS#1 にする（Salesforce の JWT は PKCS#1 を求める）。1.x は元から PKCS#1
        const t = await exec(box, "openssl", ["rsa", "-traditional", "-in", tmp, "-out", newKey], { env: OPENSSL_ENV });
        if (t === null || t.code !== 0) {
            try {
                box.files.writeText(newKey, box.files.readText(tmp));
            } catch {
                throw new CreateStop(1, `秘密鍵の保存に失敗しました: ${newKey}`);
            }
        }
        const c = await issueCert(box, newKey, newCrt, repoName);
        if (c === null || c.code !== 0) throw new CreateStop(1, "証明書の生成に失敗しました。");
        // openssl は、発行先が空でも成功を返す（Salesforce が拒否するため、ここで確かめる）
        if ((await certSubject(box, newCrt)) !== "ok")
            throw new CreateStop(1, `生成した証明書の発行先（subject）が空、または読み取れません: ${newCrt}`);
        replacePair(box, dir, [newKey, newCrt], [key, crt]);
    } finally {
        for (const f of scratch) box.files.removeFile(f);
    }
    restrict(key);
    err("[SUCCESS] 証明書を生成しました。");
    err(`[INFO]   秘密鍵: ${key}`);
    err(`[INFO]   証明書: ${crt}`);
}

const TIERS = [
    { min: 1, alias: "prod", suffix: "PROD", tier: "main", label: "メイン組織" },
    { min: 2, alias: "staging", suffix: "STG", tier: "staging", label: "ステージング組織" },
    { min: 3, alias: "develop", suffix: "DEV", tier: "develop", label: "開発組織" },
] as const;

/** Phase 10: Salesforce の接続（JWT の鍵と証明書を用意し、段階ごとに ECA と Secret を登録する） */
export async function phaseSfAuth(ctx: CreateCtx): Promise<void> {
    const box = ctx.admin;
    const err = (l: string) => box.output.err(l);
    const s = state(ctx, "REPO_FULL_NAME", "REPO_NAME");
    const repo = s.REPO_FULL_NAME as string;
    const repoName = s.REPO_NAME as string;
    const count = Number(s.BRANCH_COUNT || "1") || 1;
    const dir = `${ctx.deps.home}/.sf-jwt/${repoName}`;
    let tierResume = ctx.tierResume;
    err("[HEADER] JWT 認証情報の設定");
    const linked = linkedKeyPath(box, ctx.deps.home, repoName);
    if (linked !== null) throw new CreateStop(1, `鍵の置き場所がリンクです。実体のフォルダにしてください: ${linked}`);
    err("[HEADER] JWT 用証明書を生成します。");
    // 鍵と証明書の片方だけがあるときは、作り直して上書きしない（残っているほうを使う組織があるかもしれない）
    if (box.files.exists(`${dir}/server.key`) !== box.files.exists(`${dir}/server.crt`))
        throw new CreateStop(
            1,
            `証明書の保存先に、秘密鍵（server.key）と証明書（server.crt）の片方だけがあります: ${dir}\n元の組を戻すか、両方を退避してから、実行してください。`,
        );
    if (box.files.exists(`${dir}/server.key`) && box.files.exists(`${dir}/server.crt`)) {
        err(`[INFO] 既存の証明書が見つかりました: ${dir}/`);
        if (await confirmYes(ctx.ask, "  既存の証明書を再利用しますか？（N を選ぶと再生成します）")) {
            err("[INFO]   既存の証明書を使用します。");
            await ensureCertSubject(box, dir, repoName);
        } else {
            dropTierRecords(ctx);
            await generateJwtCert(box, ctx.deps.restrict, dir, repoName, true);
            // 秘密鍵が新しくなる。前回完了した段階を飛ばすと、その組織のアプリに古い証明書が残るため、全部設定し直す
            if (tierResume) {
                tierResume = false;
                err("[INFO]   証明書を作り直したため、前回、設定が完了した段階も、設定しなおします。");
            }
        }
    } else {
        dropTierRecords(ctx);
        await generateJwtCert(box, ctx.deps.restrict, dir, repoName);
    }

    err("[HEADER] 外部クライアントアプリケーションは自動で作成します。");
    err("[INFO]   各組織で、ブラウザでのログインが必要です（接続ユーザー＝管理者権限のユーザー）。");
    err(
        "[INFO]   アプリの作成・証明書の登録・ポリシーとプロファイルの設定・コンシューマー鍵の取得は、sft が自動で行います。",
    );

    err("[HEADER] SF_PRIVATE_KEY を GitHub Secrets に登録します。");
    // 値はログ・画面に出さない（CR を除いて base64 の 1 行にし、標準入力で渡す）
    const keyText = box.files.readText(`${dir}/server.key`).replace(/\r/g, "");
    await must(box, "gh", ["secret", "set", "SF_PRIVATE_KEY", "-R", repo], "SF_PRIVATE_KEY の登録に失敗しました。", {
        input: base64(keyText),
    });
    err("[SUCCESS] SF_PRIVATE_KEY を登録しました。");

    err("[HEADER] 各組織の JWT 認証情報を設定します。");
    for (const t of TIERS) {
        if (count < t.min) continue;
        if (await tierDone(ctx, tierResume, repo, t.suffix)) {
            err(
                `[INFO]   ${t.label}（${t.suffix}）は、前回、設定が完了しているため、スキップします（付け替えるときは、sft project reconnect <段階>）。`,
            );
            continue;
        }
        await registerJwtSecretEca(box, ctx.deps, ctx.ask, {
            repo,
            suffix: t.suffix,
            tier: t.tier,
            label: t.label,
            alias: t.alias,
            keyFile: `${dir}/server.key`,
            certFile: `${dir}/server.crt`,
        });
        // この段階が終わったことを記録する（途中で失敗しても、終わった段階をやり直さないため）
        if (tierResume) {
            try {
                box.files.appendText(ctx.progressFile, `SF_INIT_DONE_TIER_${t.suffix}=1\n`);
            } catch {
                err("[WARNING]   進捗の記録に失敗しました（次回、この段階を、やり直します）。");
            }
        }
    }
    err("[SUCCESS] 完了: JWT 認証情報の設定 OK。");
}

/** 鍵が新しくなるときは、段階の完了の記録を消す（中断をまたいでも、古い証明書の組織を飛ばさないように） */
function dropTierRecords(ctx: CreateCtx): void {
    const { files } = ctx.admin;
    if (!files.exists(ctx.progressFile)) return;
    try {
        dropStateLines(ctx.admin, ctx.progressFile, /^SF_INIT_DONE_TIER_/);
    } catch {
        throw new CreateStop(1, `進捗ファイルを更新できません: ${ctx.adminDir}/${ctx.progressFile}`);
    }
}

/** 前回、この段階を終えたか（進捗の記録があり、Secret SF_CONSUMER_KEY_<接尾辞> が今もある。一覧を読めなければ、やり直す） */
async function tierDone(ctx: CreateCtx, resume: boolean, repo: string, suffix: string): Promise<boolean> {
    const box = ctx.admin;
    if (!resume || !box.files.exists(ctx.progressFile)) return false;
    if (!box.files.readText(ctx.progressFile).replace(/\r/g, "").split("\n").includes(`SF_INIT_DONE_TIER_${suffix}=1`))
        return false;
    const r = await exec(box, "gh", ["secret", "list", "-R", repo]);
    if (r === null || r.code !== 0) {
        box.output.err(`[INFO]   Secret の一覧を確認できないため、${suffix} の段階は、スキップせずに、実行します。`);
        return false;
    }
    return r.stdout
        .replace(/\r/g, "")
        .split("\n")
        .some((l) => l.split(/\s+/)[0] === `SF_CONSUMER_KEY_${suffix}`);
}
