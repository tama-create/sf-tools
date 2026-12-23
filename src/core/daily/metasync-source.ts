/**
 * sft metasync の前半: 取得の前の準備（引数・接続先の組織・公開範囲の確認・main への切り替えと更新・取得先の一時プロジェクト）。
 * 状態は、metasync-context.ts の Ctx に書き込む。止めるときは Stop を投げる（後始末は、metasync.ts が行う）。
 *
 * @packageDocumentation
 */
import { adminGate } from "../project/admin-gate.ts";
import { EXIT } from "../shared/exit-codes.ts";
import { originRepo } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { type Ctx, inWork, METADATA_CONFIG, METASYNC_EXIT, readMode, Stop } from "./metasync-context.ts";

/** 引数を読み、環境変数のモードを決める（不明な指定・組み合わせは止める） */
export function parseArgs(c: Ctx, args: readonly string[]): void {
    const { opts } = c;
    for (const a of args) {
        if (a === "--json" || a === "-j") opts.jsonEcho = true;
        else if (a === "--dry-run" || a === "-n") opts.dryRun = true;
        else if (a === "--yes" || a === "-y") opts.assumeYes = true;
        else if (a === "--full") opts.full = true;
        else if (a === "--allow-mass-delete") opts.allowMass = true;
        else if (a === "--verbose" || a === "-v") continue;
        else throw new Stop(EXIT.failure, a.startsWith("--") ? `不明なオプションです: ${a}` : `不明な引数です: ${a}`);
    }
    if (opts.assumeYes && !opts.dryRun)
        throw new Stop(EXIT.failure, "-y / --yes は --dry-run と一緒にだけ指定できます。");
    if (opts.allowMass && c.isActions)
        throw new Stop(EXIT.failure, "--allow-mass-delete は GitHub Actions 上では指定できません。");
    c.modes.detect = readMode(c.box, "SF_METASYNC_DETECT", "off", ["off", "shadow", "on"]);
    c.modes.fp = readMode(c.box, "SF_METASYNC_FINGERPRINT", "off", ["off", "shadow", "on"]);
    c.modes.scan = readMode(c.box, "SF_METASYNC_SECRET_SCAN", "on", ["off", "shadow", "on"]);
    c.modes.extra = readMode(c.box, "SF_METASYNC_EXTRA", "off", ["off", "on"]);
}

/** 接続先の組織（main の組織）を決める。Actions は prod、手元は GitHub の SF_ORG_ID_PROD から、この PC のログイン済みの組織を探す */
export async function resolveTargetOrg(c: Ctx): Promise<void> {
    const { box, log } = c;
    if (c.isActions) {
        c.repoFull = box.env("GITHUB_REPOSITORY") ?? "";
        c.targetOrg = "prod";
        const shown = await box
            .run("sf", ["org", "display", "--target-org", c.targetOrg, "--json"], { input: "" })
            .catch(() => null);
        if (shown === null || shown.code !== 0)
            throw new Stop(
                EXIT.failure,
                `prod エイリアスの組織情報を取得できませんでした（sf org display --target-org ${c.targetOrg} が失敗しました）。`,
            );
        log("INFO", `接続先組織: ${c.targetOrg}`);
        return;
    }
    const o = await originRepo(box);
    if (o.kind !== "ok") throw new Stop(EXIT.failure, "origin から、GitHub の owner/repo を特定できません。");
    c.repoFull = `${o.owner}/${o.repo}`;
    const idRun = await box.run("gh", ["variable", "get", "SF_ORG_ID_PROD", "-R", c.repoFull]).catch(() => null);
    const orgId = (idRun?.code === 0 ? idRun.stdout : "").replace(/\r/g, "").trim();
    if (orgId === "")
        throw new Stop(EXIT.failure, `GitHub の Variable SF_ORG_ID_PROD を読み取れませんでした（${c.repoFull}）。`);
    const found = await findUsernameByOrgId(box, orgId);
    if (found === null)
        throw new Stop(
            EXIT.failure,
            `この PC の sf に、組織 ID ${orgId}（SF_ORG_ID_PROD。main の組織）の組織が、ログインされていません。`,
        );
    c.targetOrg = found;
    const shown = await box
        .run("sf", ["org", "display", "--target-org", c.targetOrg, "--json"], { input: "" })
        .catch(() => null);
    if (shown === null || shown.code !== 0)
        throw new Stop(
            EXIT.failure,
            `接続先の組織情報を取得できませんでした（sf org display --target-org ${c.targetOrg} が失敗しました）。`,
        );
    log("INFO", `接続先組織: ${c.targetOrg}（組織 ID ${orgId}。GitHub の SF_ORG_ID_PROD と一致）`);
}

/** 始めたときのブランチを控える（detached HEAD は、戻れないので止める） */
export async function readOriginalBranch(c: Ctx): Promise<void> {
    const head = await c.git("symbolic-ref", "-q", "--short", "HEAD").catch(() => null);
    if (head === null || head.code !== 0 || head.stdout.trim() === "") {
        throw new Stop(
            EXIT.failure,
            "現在の HEAD がブランチを指していません（detached HEAD）。元のブランチに戻れないため、中断します。",
        );
    }
    c.originalBranch = head.stdout.trim();
}

/** 取得する種類の一覧を読む */
export function readTypes(c: Ctx): string[] {
    const { box } = c;
    if (!box.files.exists(METADATA_CONFIG))
        throw new Stop(EXIT.failure, `メタデータ設定ファイルが見つかりません: ${METADATA_CONFIG}`);
    const types = box.files
        .readText(METADATA_CONFIG)
        .split("\n")
        .map((l) => l.replace(/\r$/, ""))
        .filter((l) => !/^\s*#/.test(l) && l.trim() !== "");
    c.log("INFO", `対象メタデータ (${types.length} 件): ${types.join(" ")}`);
    return types;
}

/** 始めの確認（admin-gate.ts: 警告・gh のユーザーが管理者か・続けるか）。手元のときだけ。組織や GitHub を調べる前に通す。-y は質問だけを省く */
export async function confirmAdmin(c: Ctx): Promise<void> {
    if (c.isActions) return;
    const o = await originRepo(c.box);
    if (o.kind !== "ok") throw new Stop(EXIT.failure, "origin から、GitHub の owner/repo を特定できません。");
    const stopped = await adminGate(
        c.box,
        async (_name, question) => {
            if (!c.opts.assumeYes) await c.ask(question); // いいえは、ここで止まる
            return "yes";
        },
        ["main の Salesforce 組織からメタデータを取得し", "main ブランチへ push します"],
        `${o.owner}/${o.repo}`,
    );
    if (stopped !== null) throw new Stop(stopped.code, stopped.message);
}

/** 公開リポジトリ（または、確認できないとき）は、取得の前に止める */
export async function checkVisibility(c: Ctx): Promise<void> {
    const { box, log, repoFull } = c;
    let vis = "";
    const noToken = c.isActions && !box.env("GH_TOKEN") && !box.env("GITHUB_TOKEN");
    if (repoFull !== "" && !noToken) {
        for (let attempt = 1; attempt <= 3; attempt++) {
            const r = await box.run("gh", ["api", `repos/${repoFull}`, "--jq", ".visibility"]).catch(() => null);
            const v = (r?.code === 0 ? r.stdout : "").replace(/\r/g, "").trim();
            if (v === "private" || v === "internal" || v === "public") {
                vis = v;
                break;
            }
            if (attempt < 3) await box.clock.sleep(Number(box.env("SF_METASYNC_VIS_RETRY_WAIT") || "3") * 1000);
        }
    }
    if (vis === "private" || vis === "internal") {
        log("INFO", `リポジトリの公開範囲: ${vis}（${repoFull}）`);
        return;
    }
    let why: string;
    if (vis === "public") why = "リポジトリが公開（public）です";
    else if (noToken)
        why =
            "リポジトリの公開・非公開を確認できませんでした（GH_TOKEN が渡されていません。wf-metasync.yml が古い可能性があります。sft project update-workflows で更新してください）";
    else why = `リポジトリの公開・非公開を確認できませんでした（${repoFull || "不明"}）`;
    log(
        "ERROR",
        `${why}。Salesforce 組織の開発物を外部にさらさないため、取得せずに止めます。非公開（private）のリポジトリで実行してください。`,
    );
    if (!c.opts.dryRun)
        await c.notifySlack(
            `:no_entry: [metasync] 同期を止めました: ${repoFull || "不明"}`,
            `理由: ${why}（取得は行っていません）`,
        );
    throw new Stop(METASYNC_EXIT.publicRepo, "");
}

/** main へ切り替え（手元の変更は退避）、リモートの内容を取り込む */
export async function switchToMainAndUpdate(c: Ctx): Promise<void> {
    const { log, git, gitOk, must } = c;
    // 進行中のマージ・リベースは、触らずに止める（stash で MERGE_HEAD が消えたり、rebase --abort で人の作業を捨てたりしないように）。
    // git の場所は聞く（linked worktree では .git がファイル）
    const gitDir = (await git("rev-parse", "--git-dir").catch(() => null))?.stdout.trim() || ".git";
    if (["MERGE_HEAD", "rebase-merge", "rebase-apply"].some((n) => c.box.files.exists(`${gitDir}/${n}`)))
        throw new Stop(EXIT.failure, "マージかリベースが途中です。済ませるか取りやめてから、実行してください。");
    if (c.originalBranch !== "main") {
        log("INFO", `main ブランチへ切り替えます（現在: ${c.originalBranch}）...`);
        if (!(await gitOk("diff-index", "--quiet", "HEAD", "--"))) {
            log("INFO", "ローカルの変更を一時退避します (git stash)...");
            await must("git stash に失敗しました。", "stash");
            c.stashUsed = true;
        }
        await must("main ブランチへの切替に失敗しました。", "checkout", "main");
    }
    log("SUCCESS", "main ブランチへの切替完了");
    if (!(await gitOk("diff-index", "--quiet", "HEAD", "--"))) {
        throw new Stop(
            EXIT.failure,
            "main ブランチに、追跡中のファイルの未コミットの変更があります（Salesforce 組織の内容を正として同期するため、ローカルの変更は、同期に含めません）。",
        );
    }
    if (!c.isActions) {
        const untracked = (
            await must(
                "追跡していないファイルを確認できません。",
                "ls-files",
                "--others",
                "--exclude-standard",
                "--",
                ".",
                ":!sf-tools/release",
            )
        )
            .split("\n")
            .filter((l) => l !== "")
            .slice(0, 5);
        if (untracked.length > 0)
            throw new Stop(
                EXIT.failure,
                `main ブランチに、追跡していないファイルがあります（同期のコミットに含まれてしまうため中止します。除外の設定を直した直後なら、前の同期で残ったファイルです。消してから実行してください（取得し直してコミットします））: ${untracked.join(" ")}`,
            );
    }
    if (!(await gitOk("fetch", "origin"))) log("WARNING", "git fetch に失敗しました。ローカルキャッシュで続行します。");
    if (!(await gitOk("pull", "origin", "main", "--rebase"))) {
        await git("rebase", "--abort").catch(() => null);
        throw new Stop(EXIT.failure, "Git 更新に失敗しました。");
    }
    log("SUCCESS", "Git 更新完了");
    const base = await git("rev-parse", "HEAD").catch(() => null);
    if (base === null || base.code !== 0) throw new Stop(EXIT.failure, "main の HEAD を確かめられません。");
    c.baseHead = base.stdout.trim();
}

/** 取得先の一時プロジェクトを作る（sfdx-project.json・.forceignore・パッケージのフォルダ） */
export async function prepareWorkDir(c: Ctx): Promise<void> {
    const { box, log } = c;
    const root = await c.node("root", ["--repo", "."]);
    c.pkgPath = root.only.trim();
    if (root.code !== 0 || c.pkgPath === "") {
        if (root.stdout.trim() !== "") c.logNode(root.stdout);
        throw new Stop(EXIT.failure, "取得先の一時プロジェクトの準備に失敗しました。");
    }
    c.workDir = c.deps.makeTempDir();
    box.files.writeText(inWork(c, "sfdx-project.json"), box.files.readText("sfdx-project.json"));
    if (box.files.exists(".forceignore"))
        box.files.writeText(inWork(c, ".forceignore"), box.files.readText(".forceignore"));
    box.files.makeDir(inWork(c, c.pkgPath));
    log("SUCCESS", `一時プロジェクトの準備完了（パッケージのフォルダ: ${c.pkgPath}）`);
}

/** この PC の sf にログイン済みの組織から、組織 ID（上位 15 文字）が一致するものを探して、ユーザー名を返す。なければ null */
export async function findUsernameByOrgId(box: Toolbox, orgId: string): Promise<string | null> {
    const want = orgId.slice(0, 15);
    if (want.length !== 15) return null;
    const r = await box.run("sf", ["org", "list", "--json"], { input: "" }).catch(() => null);
    if (r === null || r.code !== 0) return null;
    let data: { result?: Record<string, unknown> };
    try {
        data = JSON.parse(r.stdout) as { result?: Record<string, unknown> };
    } catch {
        return null;
    }
    for (const k of ["nonScratchOrgs", "sandboxes", "devHubs", "scratchOrgs", "other"]) {
        const list = data.result?.[k];
        if (!Array.isArray(list)) continue;
        for (const o of list as { orgId?: unknown; username?: unknown }[]) {
            if (
                typeof o.orgId === "string" &&
                typeof o.username === "string" &&
                o.orgId.slice(0, 15) === want &&
                o.username !== ""
            )
                return o.username;
        }
    }
    return null;
}
