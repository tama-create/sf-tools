// tests/e2e/scn-update.ts - e2e のシナリオ（作ったあとのプロジェクトで使い続けるコマンド）: pull・upgrade
// 書き込むものは、書き込む前に、元に戻す処理を登録する（scenario-core.ts の Restorer）。
import { isNewer } from "../../src/core/shared/new-version.ts";
import { maskLine, nativePath, tierAlias } from "./guards.ts";
import { deletePage, deployPage } from "./remote.ts";
import { execSft, insideTestWork } from "./run-core.ts";
import { gitOut } from "./run-project.ts";
import type { Scenario, ScnEnv } from "./scenario-core.ts";
import { mainTiers } from "./scn-oneway.ts";
import { prepareShims } from "./scn-org.ts";
import { sfAdminLogin } from "./session.ts";

const PACKAGE = "@tama-create/sf-tools";
const hms = (): string => {
    const d = new Date();
    const p = (n: number): string => String(n).padStart(2, "0");
    return `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** 失敗の原因が分かるように、sft の出力の末尾を、伏せ字を通して出す */
function showTail(s: ScnEnv, label: string): void {
    const lines = (s.rc.readFile(`${s.rc.tmp}/${label}.out`) ?? "").split("\n").filter((l) => l.trim() !== "");
    for (const l of lines.slice(-15)) s.rc.log("ERROR", `    ${maskLine(l.replace(/\r$/, ""), s.rc.env)}`);
}

// ------------------------------------------------------------------------------
// pull: sft pull。main の組織に Visualforce ページを 1 つ作り、手元だけのブランチ（push しない）に取り込む
//   確認: --dry-run は一覧に出すだけで手元を変えない → Enter で取り込む → ファイルができる・deploy-target.txt に追記される・コミットはしない →
//         手元を書き換えてから、もう一度実行しても、組織が変わっていなければ、手元の内容が残る →
//         組織でも直してから実行すると、組織の内容で上書きし、コミットしていない手元の直しは、控えに残る
//   書き込み: main の組織のページ（終了時に消す）・作業フォルダの中の一時フォルダ・sf のエイリアス（終了時に戻す）。GitHub へは、書き込まない
// ------------------------------------------------------------------------------
export async function pullFromOrg(s: ScnEnv): Promise<string | null> {
    const { rc, chk, info, restore, repo } = s;
    const stamp = hms();
    const page = `SftE2ePull${stamp}`;
    const branch = `e2e-pull-${stamp}`;
    const dir = `${info.work}/pull-${stamp}`;
    const clone = `${dir}/${info.repoName}`;
    const alias = tierAlias("main") as string;
    if (!insideTestWork(rc.env, dir)) return `作業フォルダの外です: ${dir}`;
    const prep = await prepareShims(s);
    if (prep !== null) return prep;
    restore.add(`一時フォルダ（${dir}）`, async () => {
        try {
            rc.removeDir(nativePath(dir));
            return true;
        } catch {
            return false;
        }
    });
    rc.makeDir(nativePath(dir));
    const cloned = await repo.gh.gh([
        "repo",
        "clone",
        repo.repo,
        nativePath(clone),
        "--",
        "-c",
        "core.longpaths=true",
        "--quiet",
    ]);
    if (cloned === null || rc.fs.kind(nativePath(`${clone}/.git`)) === "missing")
        return `リポジトリを clone できません（${repo.repo}）`;
    const git = (...a: string[]): Promise<string | null> => gitOut(rc, clone, a, nativePath);
    if ((await git("checkout", "-q", "-b", branch)) === null) return "作業用のブランチを作れません";
    const head = await git("rev-parse", "HEAD");

    const org = { ...rc, env: { ...rc.env, E2E_TIER: "main" } };
    await sfAdminLogin(rc, "main");
    // 期間の始まり（時計のずれを見込んで、10 分前）
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const back = restore.add(`main の組織のページ ${page}（残ったら、組織の設定で Visualforce ページを削除）`, () =>
        deletePage(org, page),
    );
    if (!(await chk.chk(`main の組織に、ページ ${page} を作った`, () => deployPage(org, page)))) return null;

    const file = `force-app/main/default/pages/${page}.page`;
    const target = `sf-tools/release/${branch}/deploy-target.txt`;
    const read = (path: string): string => rc.readFile(nativePath(`${clone}/${path}`)) ?? "";
    const pull = async (label: string, extra: string[], want = 0): Promise<boolean> => {
        const code = await execSft(
            rc,
            label,
            clone,
            ["pull", "--org", alias, "--type", "ApexPage", "--since", since, ...extra],
            { input: "\n", tee: false },
        );
        if (code !== want) showTail(s, label);
        return code === want;
    };

    const status = () => git("status", "--porcelain", "--untracked-files=all");
    const clean = await status();
    await chk.chk("--dry-run が成功した", () => pull("sft-pull-dry", ["--dry-run"]));
    await chk.chk("--dry-run の一覧に、作ったページが、選択中で出た", () =>
        (rc.readFile(`${rc.tmp}/sft-pull-dry.out`) ?? "").includes(`* ApexPage:${page}`),
    );
    await chk.chk("--dry-run は、手元を変えない", async () => (await status()) === clean);
    await chk.chk("sft pull が成功した（Enter で、選択中のものを取り込む）", () => pull("sft-pull", []));
    await chk.chk("ページのファイルができた", () => read(file).includes("apex:page"));
    await chk.chk("deploy-target.txt に、ページが追記された", () => read(target).includes(file));
    await chk.chk("コミットしていない（HEAD が変わらない）", async () => (await git("rev-parse", "HEAD")) === head);

    rc.writeFile(nativePath(`${clone}/${file}`), "<apex:page>local change</apex:page>\n");
    await chk.chk("手元を書き換えたあとも、成功した（組織は変わっていない）", () => pull("sft-pull-keep", []));
    await chk.chk("組織が変わっていないので、手元の直しが残っている", () => read(file).includes("local change"));
    await chk.chk("組織のページを直した", () => deployPage(org, page, "org change"));
    await chk.chk("組織でも直したあとの sft pull が成功した", () => pull("sft-pull-overwrite", []));
    await chk.chk("手元が、組織の内容になった", () => read(file).includes("org change"));
    await chk.chk("コミットしていなかった手元の直しが、控えに残っている", () => {
        const said = rc.readFile(`${rc.tmp}/sft-pull-overwrite.out`) ?? "";
        const backup = /sf-tools\/logs\/pull-backup\/[0-9-]+/.exec(said)?.[0];
        return backup !== undefined && read(`${backup}/${file}`).includes("local change");
    });
    await chk.chk(`main の組織のページ ${page} を消した`, () => back.now());
    return null;
}

// ------------------------------------------------------------------------------
// upgrade: sft project upgrade。管理者用のクローンから、1 つ前に公開した版にし（予行演習 → 全段階）、--rollback で元の版に戻す。
//   どちらも、いま試している版のコードが動く（1 回目は固定した版、--rollback は全体の sft）
//   確認: --check・版の指定なし（下げない）→ 版を指定して実行すると全段階がその版になる → --rollback で全段階が元の版に戻る →
//         版上げの作業ブランチ・予行演習のブランチが残らない
//   書き込み: 全段階のブランチの版とワークフロー（終了時に元の版へ）。組織へは、何も出さない（対象が空のリリース）
// ------------------------------------------------------------------------------
const WORK_BRANCH = /^system-(upgrade|rehearsal)-sft-/;

/** その段階が固定している版（読めなければ空） */
async function pinned(s: ScnEnv, tier: string): Promise<string> {
    const text = await s.repo.gh.gh([
        "api",
        `repos/${s.repo.repo}/contents/sf-tools/package.json?ref=${tier}`,
        "-H",
        "Accept: application/vnd.github.raw",
    ]);
    try {
        return (JSON.parse(text ?? "") as { dependencies?: Record<string, string> }).dependencies?.[PACKAGE] ?? "";
    } catch {
        return "";
    }
}

/** 公開されている版のうち、version より前で、いちばん新しいもの（なければ null） */
export async function previousPublished(s: ScnEnv, version: string): Promise<string | null> {
    const r = await s.rc.run("npm", ["view", PACKAGE, "versions", "--json"], { timeoutMs: 60_000 }).catch(() => null);
    if (r === null || r.code !== 0) return null;
    try {
        const all = JSON.parse(r.stdout) as string[];
        return all
            .filter((v) => isNewer(version, v))
            .reduce((a, v) => (a === null || isNewer(v, a) ? v : a), null as string | null);
    } catch {
        return null;
    }
}

export async function upgradeProject(s: ScnEnv): Promise<string | null> {
    const { rc, chk, info, restore, repo, allowMainCommits } = s;
    const clone = `${info.work}/admin/${info.repoName}`;
    if (rc.fs.kind(nativePath(`${clone}/.git`)) === "missing")
        return `管理者用のクローン（${clone}）がありません（run.ts が作ります）`;
    const tiers = await mainTiers(s);
    if (tiers === null) return "main の branches.txt を取得できません";
    const version = await pinned(s, "main");
    if (version === "") return "main が固定している版を読めません";
    for (const t of tiers)
        if ((await pinned(s, t)) !== version)
            return `段階の版がそろっていません（${t} が main の ${version} と違います）`;
    const other = await previousPublished(s, version);
    if (other === null) return `${version} より前に公開した版が見つかりません`;
    const branches = await repo.gh.branches();
    if (branches === null) return "ブランチの一覧を取得できません";
    if (branches.some((b) => WORK_BRANCH.test(b)))
        return "版上げの作業ブランチが、実行前から残っています（中身を確かめて、消してください）";
    rc.log("INFO", `  版: ${version}（試す版）→ ${other} → --rollback で ${version}`);

    const project = (label: string, extra: string[], input: string): Promise<number> =>
        execSft(rc, label, clone, ["project", "upgrade", ...extra], { input, tee: false, timeoutSec: 2400 });
    const output = (label: string): string => rc.readFile(`${rc.tmp}/${label}.out`) ?? "";
    const allAt = async (v: string): Promise<boolean> => {
        for (const t of tiers) if ((await pinned(s, t)) !== v) return false;
        return true;
    };
    const noWorkBranch = async (): Promise<boolean> =>
        (await repo.gh.branches())?.every((b) => !WORK_BRANCH.test(b)) === true;
    // このシナリオが作る作業ブランチの名前（完全一致で消す）
    const mine = [version, other].flatMap((v) => [
        `system-upgrade-sft-${v}`,
        ...tiers.map((t) => `system-rehearsal-sft-${v}-${t}`),
    ]);

    // 書き込みうる実行（版の指定なしも）の前に、元に戻す処理を登録する
    allowMainCommits.value = true; // 版の PR を、main にマージする（--rollback で、内容は元に戻る）
    restore.add(`sft の版（${version}）と、版上げの作業ブランチ`, async () => {
        // 戻す先の版のコードは、1 回で 1 段階だけのことがある。全段階が戻るまで、繰り返す
        for (let i = 0; i <= tiers.length && !(await allAt(version)); i++)
            await project("sft-upgrade-restore", [version], "Y\nY\nY\n"); // 古い版は質問が 1 つ少ない（余った行は読まれない）
        if (!(await allAt(version))) {
            showTail(s, "sft-upgrade-restore");
            return false; // 作業ブランチは、手で続けられるように残す
        }
        let ok = true;
        for (const b of (await repo.gh.branches()) ?? [])
            if (mine.includes(b) && !(await repo.gh.branchDelete(b))) ok = false;
        return ok;
    });

    await chk.chk("--check が成功した", async () => (await project("sft-upgrade-check", ["--check"], "")) === 0);
    await chk.chk("--check に、固定している版が出た", () =>
        output("sft-upgrade-check").includes(`固定している版: ${version}`),
    );
    // 版の指定なし: 始めの確認に Y。公開中の安定版が新しければ、もう一度確認が出る（n で中断）。そうでなければ、何もせず終了
    await project("sft-upgrade-noversion", [], "Y\nn\n");
    await chk.chk("版を省いた実行は、安定版を案内するか、上げる版がないと表示した", () =>
        /上げる版はありません|すべての段階|最新の安定版 .+ にします/.test(output("sft-upgrade-noversion")),
    );
    await chk.chk("版を省いた実行で、版は変わっていない", () => allAt(version));

    if (
        !(await chk.chk(
            `sft project upgrade ${other} が成功した（予行演習のあと、全段階）`,
            async () => (await project("sft-upgrade", [other], "Y\nY\nY\n")) === 0,
        ))
    ) {
        showTail(s, "sft-upgrade");
        return null;
    }
    await chk.chk("予行演習が、成功した", () => output("sft-upgrade").includes("予行演習は、"));
    await chk.chk(`全段階が ${other} になった`, () => allAt(other));
    await chk.chk("版上げの作業ブランチ・予行演習のブランチが、残っていない", noWorkBranch);

    if (
        !(await chk.chk(
            "sft project upgrade --rollback が成功した",
            async () => (await project("sft-rollback", ["--rollback"], "Y\nY\n")) === 0,
        ))
    ) {
        showTail(s, "sft-rollback");
        return null;
    }
    await chk.chk(`全段階が、元の版 ${version} に戻った`, () => allAt(version));
    await chk.chk("戻したあとも、作業ブランチが残っていない", noWorkBranch);
    return null;
}

export const UPDATE_SCENARIOS: Scenario[] = [
    {
        name: "pull",
        desc: "main の組織にページを 1 つ作り、sft pull で手元に取り込む。組織で直したものは、手元を上書きし、未コミットの直しは控えに残る",
        writes: "main の組織に Visualforce ページ SftE2ePull時刻 を作ります（終了時に消します）。GitHub へは書き込みません",
        run: pullFromOrg,
    },
    {
        name: "upgrade",
        desc: "sft project upgrade で 1 つ前の版にし（予行演習 → 全段階）、--rollback で元の版に戻す",
        writes: "全段階のブランチの sft の版とワークフローを書き換える PR を作り、マージします（終了時に元の版へ戻します）。組織へは何も出しません",
        run: upgradeProject,
    },
];
