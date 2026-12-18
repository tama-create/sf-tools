/**
 * sft project add-tier <staging|develop>・remove-tier <staging|develop> [--purge-secrets]: 段階を増やす・外す（管理者向け。
 * 設計は doc/design/tier-scaling-design.md）。
 * 共通: 確かめは、書き換える版（origin/main の sf-tools/config/branches.txt）で行う（作業ツリー（admin など）の版は食い違うことがある）。
 * main へは直接 push しない（作業用ブランチ system-<add|remove>-tier-<段階>-<YYYYMMDDHHMMSS> を origin/main から作り、PR にする）。
 * 成功したら、実行前のブランチ（管理者用のクローンでは admin。detached HEAD から始めたときは main）に戻る。途中で失敗すると、作業中の
 * ブランチに残る。残ったもの（ブランチ・組織のアプリ・Secrets）は、自動では戻さない。
 * add-tier の流れ:
 *   1. force-*・origin・段階（staging / develop）・origin/main を取得・branches.txt にまだない・develop は staging が先
 *   2. 管理者向けの警告 → gh の認証ユーザー → 「続行しますか？」（Actions の上でも省かない）→ 未コミットの変更があれば止める
 *   3. 接続情報（SF_CONSUMER_KEY_<接尾辞>・SF_USERNAME_<接尾辞>・SF_INSTANCE_URL_<接尾辞>）が 3 つとも残っていれば（remove-tier で外した段階）、
 *      残っている情報を表示して「つなぎ直さずに、段階だけ戻しますか？」。はいなら接続を飛ばす。それ以外は、鍵と証明書を確かめて
 *      registerJwtSecretEca（eca.ts）でつなぐ
 *   4. git checkout main。origin に段階のブランチがなければ origin/main から作って push（あれば作らず、main より遅れていれば知らせる。
 *      手元の同じ名前のブランチは、git checkout -B で作り直す）
 *   5. 作業用ブランチで branches.txt の末尾に段階を足し、commit・push --no-verify・gh pr create --base main。実行前のブランチに戻る
 * remove-tier の流れ（段階を外す PR を作るだけ。ブランチ・Secrets / Variables・Ruleset・組織の中のものは変えない）:
 *   1. force-*・origin・段階・origin/main の branches.txt にある・staging は develop が先に外れている
 *   2. origin/main の workflow が段階の切り替えに対応しているか（tierSwitchWfProblems）。していなければ止める
 *   3. 影響の表示（読み取りのみ）: a. 段階にだけある変更 b. 段階をマージ先にする PR c. 接続情報の名前 d. 段階を対象にする Ruleset
 *   4. 警告 → gh の認証ユーザー → 確認 → 未コミットの確認 → 作業用ブランチで行を消し、PR にする → 実行前のブランチに戻る
 * remove-tier --purge-secrets（PR のマージ後）: origin/main にまだ行があれば止める。決まった名前の接続情報のうち、あるものを表示 →
 *   警告 → gh の認証ユーザー → 確認 → 1 つずつ消す（失敗が 1 つでもあれば 1。もう一度実行すると残りだけ消す）
 * 終了コード: 0 = OK / 1 = 止めた・purge の一部の失敗 / 20 = AI 操作の確認待ち
 *
 * @packageDocumentation
 */

import type { Ask } from "../shared/ai-answers.ts";
import { originRepo } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { linkedKeyPath } from "./create-state.ts";
import { type EcaDeps, EcaStop, registerJwtSecretEca } from "./eca.ts";
import { tierSwitchWfProblems } from "./project-status.ts";
import { ghOwnerProblem } from "./update-secret.ts";

/** 段階の増減が使う部品（ECA の部品に、フォルダ名・ホーム・雛形の場所を足したもの） */
export type TierDeps = EcaDeps & { folderName: string; home: string; templateDir: string };

const BRANCHES_REL = "sf-tools/config/branches.txt";
const TIERS = {
    staging: { tier: "staging", suffix: "STG", label: "ステージング組織", alias: "staging" },
    develop: { tier: "develop", suffix: "DEV", label: "開発組織", alias: "develop" },
} as const;
type Tier = (typeof TIERS)[keyof typeof TIERS];

class Stop extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

/** CR を除き、末尾の改行も除く */
const trimText = (s: string): string => s.replace(/\r/g, "").replace(/\n+$/, "");
const trimmedLines = (text: string): string[] => text.split("\n").map((l) => l.trim());
/** text に、name の行（前後の空白を除いて一致）があるか */
export const tierTextHasLine = (text: string, name: string): boolean => trimmedLines(trimText(text)).includes(name);
/** text から name の行（前後の空白を除いて一致）だけを除く。ほかの行はそのまま（CR は除く）。各行に改行を付ける */
export const tierTextWithoutLine = (text: string, name: string): string =>
    trimText(text)
        .split("\n")
        .filter((l) => l.trim() !== name)
        .map((l) => `${l}\n`)
        .join("");
/** 末尾に name を足した内容（元が空なら name だけ） */
export const tierTextWithLine = (text: string, name: string): string => {
    const t = trimText(text);
    return `${t !== "" ? `${t}\n` : ""}${name}\n`;
};

const stamp = (d: Date): string => {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

type Ctx = {
    box: Toolbox;
    deps: TierDeps;
    ask: Ask;
    repo: string;
    owner: string;
    repoName: string;
    t: Tier;
    main: string;
};

async function run(box: Toolbox, cmd: string, args: string[], input?: string) {
    const r = await box.run(cmd, args, input !== undefined ? { input } : {}).catch(() => null);
    return { ok: r !== null && r.code === 0, out: r?.stdout.replace(/\r/g, "") ?? "" };
}
async function must(box: Toolbox, cmd: string, args: string[], message: string): Promise<string> {
    const r = await run(box, cmd, args);
    if (!r.ok) throw new Stop(1, message);
    return r.out;
}

async function confirm(ask: Ask, question: string): Promise<void> {
    const a = await ask("", question);
    if (a === "need") throw new Stop(20, "");
    if (a !== "yes") throw new Stop(1, "中断しました。");
}

function warning(box: Toolbox, lines: string[]): void {
    for (const l of ["", ...lines, ""]) box.output.err(l);
}

async function ownerCheck(c: Ctx): Promise<void> {
    const p = await ghOwnerProblem(c.box, c.owner);
    if (p !== null) throw new Stop(1, p);
}

async function clean(box: Toolbox): Promise<void> {
    const r = await run(box, "git", ["status", "--porcelain"]);
    if (!r.ok)
        throw new Stop(1, "git status に失敗しました。未コミットの変更がないことを確かめられないため、中止します。");
    if (r.out.trim() !== "")
        throw new Stop(1, "未コミットの変更があります。コミットまたは退避してから、実行してください。");
}

async function prepare(
    args: readonly string[],
    box: Toolbox,
    deps: TierDeps,
    ask: Ask,
    cmd: string,
): Promise<[Ctx, string[]]> {
    const rest = args.filter((a) => a !== "-v" && a !== "--verbose");
    const name = rest.find((a) => !a.startsWith("-"));
    const flags = rest.filter((a) => a.startsWith("-"));
    const t = name === "staging" || name === "develop" ? TIERS[name] : undefined;
    if (t === undefined || rest.filter((a) => !a.startsWith("-")).length !== 1)
        throw new Stop(1, `${cmd} には staging または develop を指定してください。`);
    if (!deps.folderName.startsWith("force-")) throw new Stop(1, "force-* ディレクトリ内で実行してください。");
    const origin = await originRepo(box);
    if (origin.kind !== "ok") throw new Stop(1, "origin から GitHub のリポジトリを特定できません。");
    await must(box, "git", ["fetch", "origin", "main"], "origin/main の取得に失敗しました。");
    const shown = await box
        .run("git", ["show", `origin/main:${BRANCHES_REL}`], { env: { MSYS_NO_PATHCONV: "1" } })
        .catch(() => null);
    if (shown === null || shown.code !== 0) throw new Stop(1, `origin/main の ${BRANCHES_REL} を読めません。`);
    const repo = `${origin.owner}/${origin.repo}`;
    return [
        { box, deps, ask, repo, owner: origin.owner, repoName: origin.repo, t, main: trimText(shown.stdout) },
        flags,
    ];
}

async function names(c: Ctx, kind: "secret" | "variable"): Promise<string[] | null> {
    const r = await run(c.box, "gh", [kind, "list", "-R", c.repo, "--json", "name", "--jq", ".[].name"]);
    return r.ok ? r.out.split("\n").filter((l) => l !== "") : null;
}

/** 作業用ブランチで branches.txt を置き換え、PR を作って、実行前のブランチに戻る。戻り値: PR の URL */
async function branchesPr(c: Ctx, kind: "add" | "remove", text: string, title: string, body: string): Promise<string> {
    const { box } = c;
    const prBranch = `system-${kind}-tier-${c.t.tier}-${stamp(box.clock.now())}`;
    await must(
        box,
        "git",
        ["checkout", "-b", prBranch, "origin/main"],
        `作業用ブランチの作成に失敗しました: ${prBranch}`,
    );
    // Node で直接書く（Windows でも mv のコマンドに頼らない）
    try {
        box.files.writeText(BRANCHES_REL, text);
    } catch {
        throw new Stop(1, `branches.txt の更新に失敗しました: ${BRANCHES_REL}`);
    }
    box.output.err(
        kind === "add"
            ? `[SUCCESS] branches.txt に ${c.t.tier} を追記しました。`
            : `[SUCCESS] branches.txt から ${c.t.tier} の行を消しました。`,
    );
    await must(box, "git", ["add", BRANCHES_REL], "git add に失敗しました。");
    await must(box, "git", ["commit", "--no-verify", "-m", title, "--", BRANCHES_REL], "git commit に失敗しました。");
    // --no-verify: 作業用ブランチへの、管理者による自動の操作のため、pre-push フック（検証の実行）を省く
    await must(
        box,
        "git",
        ["push", "--no-verify", "-u", "origin", `refs/heads/${prBranch}:refs/heads/${prBranch}`],
        `git push に失敗しました（作業用ブランチ: ${prBranch}${kind === "add" ? "。Salesforce への接続は、完了しています" : ""}）。`,
    );
    const url = await must(
        box,
        "gh",
        ["pr", "create", "--base", "main", "--head", prBranch, "-R", c.repo, "--title", title, "--body", body],
        "PR の作成に失敗しました。",
    );
    return url.trim().split("\n").pop() ?? "";
}

async function originalBranch(c: Ctx): Promise<string> {
    const r = await run(c.box, "git", ["symbolic-ref", "--short", "HEAD"]);
    const b = r.ok && r.out.trim() !== "" ? r.out.trim() : "main";
    c.box.output.err(`[INFO] 実行前のブランチ: ${b}（終わったら、ここへ戻ります）`);
    return b;
}

async function addTier(args: readonly string[], box: Toolbox, deps: TierDeps, ask: Ask): Promise<number> {
    const err = (l: string) => box.output.err(l);
    const [c, flags] = await prepare(args, box, deps, ask, "add-tier");
    if (flags.length > 0) throw new Stop(1, `不明なオプションです: ${flags[0]}`);
    const { t } = c;
    err(`[HEADER] tier 追加: ${t.tier}`);
    if (tierTextHasLine(c.main, t.tier))
        throw new Stop(1, `${t.tier} はすでに branches.txt（origin/main）に登録されています。`);
    if (t.tier === "develop" && !tierTextHasLine(c.main, "staging"))
        throw new Stop(
            1,
            "develop を追加するには先に staging が必要です（origin/main の branches.txt にありません）。",
        );
    err(`[INFO]   対象リポジトリ: ${c.repo}`);
    err(`[INFO]   追加 tier     : ${t.tier}（${t.label}）`);
    warning(box, [
        "!!  このコマンドは管理者専用です",
        "    段階（ブランチ）と、Salesforce 組織への接続を",
        "    追加します。Secrets / Variables が書き換わります",
    ]);
    err(
        "[WARNING] 途中で失敗しても、Salesforce 側に作った外部クライアントアプリと、登録した Secrets / Variables と、作成したブランチは、自動では、元に戻しません。",
    );
    await ownerCheck(c);
    await confirm(ask, "  続行しますか？");
    await clean(box);

    // 接続（先に行う: 本番組織は main にしかつながない。つなげなければ、ブランチは変えない）
    err(`[HEADER] Step 1: ${t.label} を、Salesforce 組織に接続します。`);
    let skip = false;
    const secrets = (await names(c, "secret")) ?? [];
    const vr = await run(box, "gh", [
        "variable",
        "list",
        "-R",
        c.repo,
        "--json",
        "name,value",
        "--jq",
        '.[] | "\\(.name)=\\(.value)"',
    ]);
    const vars = vr.ok ? vr.out.split("\n") : [];
    const hasVar = (n: string) => vars.some((l) => l.startsWith(`${n}=`));
    if (
        secrets.includes(`SF_CONSUMER_KEY_${t.suffix}`) &&
        hasVar(`SF_USERNAME_${t.suffix}`) &&
        hasVar(`SF_INSTANCE_URL_${t.suffix}`)
    ) {
        err(`[INFO] ${t.tier} の接続情報が、GitHub に残っています（前に remove-tier で外した段階の可能性があります）:`);
        for (const k of ["SF_ORG_NAME", "SF_USERNAME", "SF_INSTANCE_URL", "SF_ORG_CHECKED"]) {
            const v = vars.find((l) => l.startsWith(`${k}_${t.suffix}=`));
            if (v !== undefined) err(`[INFO]   ${v}`);
        }
        err(
            "[INFO]   残っている接続情報が今も使えるか（組織のアプリ・ユーザー）は、ここでは確かめられません。PR のマージ後の検証・リリースで分かります。",
        );
        const a = await ask("", "  つなぎ直さずに、段階だけ戻しますか？（N: ブラウザでログインして、つなぎ直す）");
        if (a === "need") throw new Stop(20, "");
        if (a === "yes") {
            skip = true;
            err("[INFO] つなぎ直さずに、段階だけ戻します（Salesforce 組織への接続は、行いません）。");
        }
    }
    if (!skip) {
        const jwtDir = `${deps.home}/.sf-jwt/${c.repoName}`;
        const linked = linkedKeyPath(box, deps.home, c.repoName);
        if (linked !== null) throw new Stop(1, `鍵の置き場所がリンクです。実体のフォルダにしてください: ${linked}`);
        if (!box.files.exists(`${jwtDir}/server.key`))
            throw new Stop(
                1,
                `秘密鍵が見つかりません: ${jwtDir}/server.key\n  sft project create（Phase 10）を先に実行してください。`,
            );
        if (!box.files.exists(`${jwtDir}/server.crt`))
            throw new Stop(1, `証明書が見つかりません: ${jwtDir}/server.crt`);
        await registerJwtSecretEca(box, deps, ask, {
            ...t,
            repo: c.repo,
            keyFile: `${jwtDir}/server.key`,
            certFile: `${jwtDir}/server.crt`,
        });
    }

    // ブランチと branches.txt（main へは直接 push しない）
    err(`[HEADER] Step 2: ${t.tier} ブランチを追加します。`);
    const original = await originalBranch(c);
    await must(box, "git", ["checkout", "main"], "main ブランチへの切り替えに失敗しました。");
    // 新しいブランチは、手順 1 で取得した origin/main から作る（手元の main は古いことがあるため。取り直さない）
    if ((await run(box, "git", ["ls-remote", "--exit-code", "--heads", "origin", t.tier])).ok) {
        err(`[INFO] ${t.tier} ブランチはリモートに既に存在します（スキップ）。`);
        // remove-tier で残したブランチは、main より遅れていることがある（main の変更は、環境のブランチへ伝播しない）
        if ((await run(box, "git", ["fetch", "origin", t.tier])).ok) {
            const behind = (await run(box, "git", ["rev-list", "--count", `origin/${t.tier}..origin/main`])).out.trim();
            if (behind !== "" && behind !== "0")
                err(
                    `[WARNING] ${t.tier} ブランチは、main より ${behind} コミット遅れています。（main の変更は伝播しません。開発のブランチは sft push で main を取り込むため、その PR をマージすると追いつきます）`,
                );
        }
    } else {
        // -B: 前回の失敗で、ローカルに同名のブランチが残っていても、作り直す
        await must(box, "git", ["checkout", "-B", t.tier, "origin/main"], `${t.tier} ブランチの作成に失敗しました。`);
        await must(
            box,
            "git",
            ["push", "--no-verify", "-u", "origin", `refs/heads/${t.tier}:refs/heads/${t.tier}`],
            `${t.tier} ブランチのプッシュに失敗しました。`,
        );
        await must(box, "git", ["checkout", "main"], "main ブランチへの切り替えに失敗しました。");
        err(`[SUCCESS] ${t.tier} ブランチを作成しました。`);
    }
    const url = await branchesPr(
        c,
        "add",
        tierTextWithLine(c.main, t.tier),
        `chore: ${t.tier} tier を追加`,
        `branches.txt に ${t.tier} を追加します（sft project add-tier ${t.tier} で作成）。マージすると、段階として有効になります。`,
    );
    await must(box, "git", ["checkout", original], `${original} ブランチへの切り替えに失敗しました。`);
    err(`[SUCCESS] tier 追加の準備ができました: ${t.tier}（${t.label}）`);
    err("[INFO] 次のステップ:");
    err(`[INFO]   ・PR をマージしてください（マージすると、branches.txt が main に反映されます）: ${url}`);
    err(
        `[INFO]   ・GitHub Actions（wf-release / wf-validate）が ${t.tier} ブランチに対して動作することを確認してください。`,
    );
    err("[INFO]   ・いまの接続を見る: sft project status");
    return 0;
}

const connNames = (s: string) => ({
    secrets: [`SF_CONSUMER_KEY_${s}`],
    variables: ["SF_USERNAME", "SF_INSTANCE_URL", "SF_ORG_ID", "SF_ORG_NAME", "SF_ORG_KIND", "SF_ORG_CHECKED"].map(
        (n) => `${n}_${s}`,
    ),
});

async function purgeSecrets(c: Ctx): Promise<number> {
    const { box, t } = c;
    const err = (l: string) => box.output.err(l);
    if (tierTextHasLine(c.main, t.tier))
        throw new Stop(
            1,
            `${t.tier} は、まだ branches.txt（origin/main）にあります。段階を外す PR のマージ前には、接続情報を消せません。`,
        );
    const es = await names(c, "secret");
    if (es === null) throw new Stop(1, "Secrets の一覧を取得できません。");
    const ev = await names(c, "variable");
    if (ev === null) throw new Stop(1, "Variables の一覧を取得できません。");
    const n = connNames(t.suffix);
    const ts = n.secrets.filter((x) => es.includes(x));
    const tv = n.variables.filter((x) => ev.includes(x));
    if (ts.length + tv.length === 0) {
        err(`[SUCCESS] ${t.tier} の接続情報（Secrets / Variables）は、ありません。消すものはありません。`);
        return 0;
    }
    warning(box, [
        "!!  このコマンドは管理者専用です",
        `    ${t.tier} の接続情報を消します。この段階の`,
        "    組織に、CI からつながらなくなります",
    ]);
    err(`[INFO] 消す Secrets  : ${ts.join(" ") || "（なし）"}`);
    err(`[INFO] 消す Variables: ${tv.join(" ") || "（なし）"}`);
    err(
        `[WARNING] Secret の値は、消すと戻せません（戻すときは sft project add-tier ${t.tier} で、新しくつなぎ直します）。`,
    );
    await ownerCheck(c);
    await confirm(c.ask, "  消しますか？");
    let failed = 0;
    for (const [kind, label, list] of [
        ["secret", "Secret", ts],
        ["variable", "Variable", tv],
    ] as const)
        for (const x of list) {
            if ((await run(box, "gh", [kind, "delete", x, "-R", c.repo])).ok)
                err(`[SUCCESS]   消しました（${label}）: ${x}`);
            else {
                err(`[WARNING]   消せませんでした（${label}）: ${x}`);
                failed++;
            }
        }
    if (failed > 0) {
        err(`[ERROR] ${failed} 個を消せませんでした。もう一度実行すると、残っているものだけを消します。`);
        return 1;
    }
    err(`[SUCCESS] ${t.tier} の接続情報を消しました。`);
    return 0;
}

async function removeTier(args: readonly string[], box: Toolbox, deps: TierDeps, ask: Ask): Promise<number> {
    const err = (l: string) => box.output.err(l);
    const [c, flags] = await prepare(args, box, deps, ask, "remove-tier");
    const bad = flags.find((f) => f !== "--purge-secrets");
    if (bad !== undefined) throw new Stop(1, `不明なオプションです: ${bad}`);
    const purge = flags.includes("--purge-secrets");
    const { t } = c;
    err(`[HEADER] 段階を外す: ${t.tier}${purge ? "（接続情報を消す: --purge-secrets）" : ""}`);
    err(`[INFO]   対象リポジトリ: ${c.repo}`);
    err(`[INFO]   外す段階      : ${t.tier}`);
    if (purge) return purgeSecrets(c);

    if (!tierTextHasLine(c.main, t.tier))
        throw new Stop(1, `${t.tier} は branches.txt（origin/main）にありません（すでに外れています）。`);
    if (t.tier === "staging" && tierTextHasLine(c.main, "develop"))
        throw new Stop(
            1,
            "staging を外すには、先に develop を外す必要があります（origin/main の branches.txt に develop があります）。",
        );

    // origin/main の workflow が、段階の切り替えに対応しているか
    const wf = await tierSwitchWfProblems(box);
    if (wf.length > 0) {
        err(
            `[INFO] origin/main の workflow が、段階の切り替えに対応していません（または、雛形と違います）: ${wf.join(" ")}`,
        );
        err(
            "[INFO]   sf-tools を更新し、作業用のブランチで sft project update-workflows を実行して、workflow を main まで入れてから、実行してください。",
        );
        err(
            "[INFO]   （古い workflow のままでは、branches.txt から行を消しても、リリース・検証は止まりません。廃止した wf-propagate.yml は sft project update-workflows --remove で消します）",
        );
        throw new Stop(1, `origin/main の workflow が、段階の切り替えに対応していません: ${wf.join(" ")}`);
    }
    err("[SUCCESS] origin/main の workflow は、段階の切り替えに対応しています。");

    // 影響（読み取りのみ。読めないものは WARNING で続ける）
    err(`[HEADER] 段階を外したときの影響（${t.tier}）`);
    if ((await run(box, "git", ["fetch", "origin", t.tier])).ok) {
        const cnt = await run(box, "git", ["rev-list", "--no-merges", "--count", `origin/main..origin/${t.tier}`]);
        const n = cnt.ok ? cnt.out.trim() : "?";
        err(
            `[INFO] a. ${t.tier} にだけあって、main にない変更: ${n} 件（ブランチは消さないので、失われません。ただし、リリースされなくなります）`,
        );
        if (n !== "0" && n !== "?") {
            const log = await run(box, "git", ["log", "--no-merges", "--oneline", `origin/main..origin/${t.tier}`]);
            for (const l of log.out
                .split("\n")
                .filter((x) => x !== "")
                .slice(0, 20))
                err(`[INFO]      ${l}`);
        }
    } else err(`[WARNING] a. ${t.tier} ブランチを取得できません（リモートにない可能性があります）。`);
    const prs = await run(box, "gh", [
        "pr",
        "list",
        "-R",
        c.repo,
        "--base",
        t.tier,
        "--state",
        "open",
        "--json",
        "number,title",
        "--jq",
        '.[] | "#\\(.number) \\(.title)"',
    ]);
    if (prs.ok) {
        const list = prs.out.split("\n").filter((l) => l !== "");
        err(`[INFO] b. ${t.tier} をマージ先にする、開いている PR: ${list.length === 0 ? "なし" : ""}`);
        for (const l of list) err(`[INFO]      ${l}（マージしても、リリース・検証されなくなります）`);
    } else err("[WARNING] b. 開いている PR を取得できません。");
    const existing = [...((await names(c, "secret")) ?? []), ...((await names(c, "variable")) ?? [])];
    const n = connNames(t.suffix);
    const have = [...n.secrets, ...n.variables].filter((x) => existing.includes(x));
    err(`[INFO] c. ${t.tier} の接続情報（名前だけ）: ${have.join(" ") || "なし"}`);
    if (have.length > 0)
        err(
            `[INFO]      残します（段階が無効のあいだは、使われません）。消すには、PR のマージ後に sft project remove-tier ${t.tier} --purge-secrets`,
        );
    const rs = await run(box, "gh", ["api", `repos/${c.repo}/rulesets`, "--jq", '.[] | "\\(.id) \\(.name)"']);
    if (!rs.ok) err("[WARNING] d. Ruleset の一覧を取得できません。");
    else {
        const hit: string[] = [];
        for (const l of rs.out.split("\n").filter((x) => x !== "")) {
            const sp = l.indexOf(" ");
            const id = sp < 0 ? l : l.slice(0, sp);
            const inc = await run(box, "gh", [
                "api",
                `repos/${c.repo}/rulesets/${id}`,
                "--jq",
                ".conditions.ref_name.include[]?",
            ]);
            if (inc.out.split("\n").includes(`refs/heads/${t.tier}`)) hit.push(sp < 0 ? "" : l.slice(sp + 1));
        }
        err(`[INFO] d. ${t.tier} を対象にする Ruleset: ${hit.join(" ") || "なし"}`);
        if (hit.length > 0) err(`[INFO]      残します。段階が無効のあいだは、${t.tier} への PR を出さないでください。`);
    }

    warning(box, [
        "!!  このコマンドは管理者専用です",
        `    段階 ${t.tier} を外す PR を作ります`,
        "    （マージすると、リリース・検証が止まります）",
    ]);
    err(
        "[INFO] 変えるのは、branches.txt の PR だけです。ブランチ・Secrets / Variables・Ruleset・Salesforce 組織は、変えません。",
    );
    await ownerCheck(c);
    await confirm(ask, "  続行しますか？");
    await clean(box);

    const original = await originalBranch(c);
    const url = await branchesPr(
        c,
        "remove",
        tierTextWithoutLine(c.main, t.tier),
        `chore: ${t.tier} tier を外す`,
        `branches.txt から ${t.tier} を外します（sft project remove-tier ${t.tier} で作成）。マージすると、${t.tier} へのリリース・PR の検証が止まります。ブランチ・接続情報（Secrets / Variables）・Ruleset は残すので、sft project add-tier ${t.tier} で戻せます。`,
    );
    await must(box, "git", ["checkout", original], `${original} ブランチへの切り替えに失敗しました。`);
    err(`[SUCCESS] 段階を外す PR を作りました: ${url}`);
    err("[INFO] 次のステップ:");
    err(`[INFO]   1. PR をマージすると、${t.tier} へのリリース・PR の検証が止まります`);
    err(
        `[INFO]   2. 残したもの: ${t.tier} ブランチ・接続情報（Secrets / Variables）・Ruleset・組織の外部クライアントアプリ`,
    );
    err(`[INFO]   3. 戻すとき: sft project add-tier ${t.tier}（接続情報が残っていれば、つなぎ直さずに戻せます）`);
    err(`[INFO]   4. 接続情報を消すとき: PR のマージ後に sft project remove-tier ${t.tier} --purge-secrets`);
    err("[INFO]   5. ブランチを消すときは、手で（消す前に、上の a の「main にない変更」を確かめてください）");
    return 0;
}

async function guard(f: () => Promise<number>, box: Toolbox): Promise<number> {
    try {
        return await f();
    } catch (e) {
        if (!(e instanceof Stop) && !(e instanceof EcaStop)) throw e;
        if (e.message !== "") box.output.err(`[ERROR] ${e.message}`);
        return e.code;
    }
}

/** sft project add-tier の本体。段階を増やす。終了コードを返す */
export const runProjectAddTier = (args: readonly string[], box: Toolbox, deps: TierDeps, ask: Ask): Promise<number> =>
    guard(() => addTier(args, box, deps, ask), box);
/** sft project remove-tier の本体。段階を外す。終了コードを返す */
export const runProjectRemoveTier = (
    args: readonly string[],
    box: Toolbox,
    deps: TierDeps,
    ask: Ask,
): Promise<number> => guard(() => removeTier(args, box, deps, ask), box);
