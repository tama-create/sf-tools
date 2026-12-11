/**
 * sft project status: セットアップの診断と、段階ごとの Salesforce の接続先の一覧（phases/init/status.sh の移し先）。
 * force-* の中で動かす。何も変更しない（読み取りのみ。管理者向けの警告・確認は出さない）。
 * 流れ:
 *   1. フォルダ名が force- で始まらなければ止める。origin から owner/repo を求める（GitHub でなければ止める）
 *   2. セットアップの診断（diag.ts の runDiag）。対象の段階は main と、手元の sf-tools/config/branches.txt にある staging / develop
 *      （tierList の規則: 段階の名前でない行は無視・develop は staging もあるときだけ）
 *   3. 段階ごとの接続先: Variables（SF_INSTANCE_URL_* / SF_USERNAME_* / SF_ORG_KIND_* / SF_ORG_ID_* / SF_ORG_NAME_* / SF_ORG_CHECKED_*）。
 *      URL もユーザーもない段階は「（未接続）」。同じ組織 ID が前の段階にあれば WARNING（循環）。
 *      保存された種類が本番で、main 以外なら ERROR（本番は main のみ: F8。終了コード 1）。どの段階にも接続がなければ WARNING
 *   4. 段階の切り替え（origin/main の branches.txt。doc/design/tier-scaling-design.md 7 章）: git fetch origin main（失敗は WARNING で省く）のあと、
 *      有効な段階の表示・名前でない行の WARNING・staging のない develop は ERROR（終了コード 1）。
 *      無効の段階に、ブランチ・接続情報・その段階を対象にする Ruleset が残っていれば INFO。
 *      origin/main の workflow が段階の切り替えに対応していなければ WARNING（tierSwitchWfProblems）。
 *      Variable SF_TOOLS_BRANCH が、未設定・main・development のどれでもなければ WARNING。origin/main に branches.txt がなければ WARNING
 * 表示する組織の情報は「GitHub に保存された値」で、いまログインして確かめた値ではない。
 * 終了コード: 0 = 不足なし・違反なし / 1 = 診断で不足がある・本番が main 以外にある・staging のない develop がある・止めたとき
 *
 * @packageDocumentation
 */

import { tierList } from "../shared/branches.ts";
import { runDiag, tierSuffix } from "../shared/diag.ts";
import type { OrgKind } from "../shared/org.ts";
import { originRepo } from "../shared/origin.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** sft project status が使う部品（今いるフォルダの名前など） */
export type ProjectStatusDeps = {
    /** 今いるフォルダの名前（force-* でなければ止める） */
    folderName: string;
    /** sf-tools の雛形の .github/workflows/ の場所（段階の切り替えへの対応を比べる） */
    templateDir: string;
};

const ORG_KIND_LABEL: Record<OrgKind, string> = {
    production: "本番",
    sandbox: "Sandbox",
    developer: "Developer Edition",
    trial: "Trial",
    unknown: "種類を判定できません",
};

/** 保存された組織の種類の表示名（lib/org.sh の org_kind_label と同じ。知らない値は「種類を判定できません」） */
export function orgKindLabel(kind: string): string {
    return ORG_KIND_LABEL[kind as OrgKind] ?? ORG_KIND_LABEL.unknown;
}

/** origin/main のファイルの中身。ないときは null（git fetch は、呼ぶ側が済ませておく） */
async function showOriginMain(box: Toolbox, path: string): Promise<string | null> {
    try {
        const r = await box.run("git", ["show", `origin/main:${path}`], { env: { MSYS_NO_PATHCONV: "1" } });
        return r.code === 0 ? r.stdout : null;
    } catch {
        return null;
    }
}

/**
 * origin/main の workflow が、段階の切り替えに対応していないファイル名。
 * ワークフローは、段階の判定を sft の中（sft ci check-branch）に持つため、yml に印はない:
 * wf-release.yml・wf-validate.yml は `ci check-branch` を呼んでいれば、対応している扱い。wf-metasync.yml は `sft metasync`（`$SFT metasync`）を呼び、
 * コメント以外に git push がなければ、対応している扱い。wf-propagate.yml は、残っていれば、対応していない扱い（廃止）
 */
export async function tierSwitchWfProblems(box: Toolbox): Promise<string[]> {
    const bad: string[] = [];
    for (const wf of ["wf-release.yml", "wf-validate.yml"]) {
        const remote = (await showOriginMain(box, `.github/workflows/${wf}`)) ?? "";
        // 対象の確認のステップ（run: の行）が、sft ci check-branch を呼んでいる
        if (!remote.split("\n").some((l) => /^\s*(-\s+)?run:.*\bci check-branch\b/.test(l))) bad.push(wf);
    }
    if ((await showOriginMain(box, ".github/workflows/wf-propagate.yml")) !== null) bad.push("wf-propagate.yml");
    const ms = (await showOriginMain(box, ".github/workflows/wf-metasync.yml")) ?? "";
    const pushes = ms.split("\n").some((l) => !/^\s*#/.test(l) && l.includes("git push"));
    const msCode = ms
        .split("\n")
        .filter((l) => !/^\s*#/.test(l))
        .join("\n");
    const callsMetasync = /\bSFT metasync\b|\bsft(\.js)? metasync\b/.test(msCode);
    if (!callsMetasync || pushes) bad.push("wf-metasync.yml");
    return bad;
}

async function ghText(box: Toolbox, args: readonly string[]): Promise<string> {
    try {
        const r = await box.run("gh", args);
        return r.code === 0 ? r.stdout.replace(/\r/g, "").trim() : "";
    } catch {
        return "";
    }
}

/** sft project status の本体。セットアップの診断と、段階ごとの接続先の一覧を出す（読み取りのみ）。終了コードを返す */
export async function runProjectStatus(
    args: readonly string[],
    box: Toolbox,
    deps: ProjectStatusDeps,
): Promise<number> {
    const err = (l: string) => box.output.err(l);
    for (const a of args) {
        if (a !== "-v" && a !== "--verbose") {
            err(`[ERROR] 不明なオプションです: ${a}`);
            return 1;
        }
    }
    err("=== セットアップの診断と、Salesforce 接続（段階ごと） ===");
    if (!deps.folderName.startsWith("force-")) {
        err("[FATAL] force-* ディレクトリ内で実行してください。");
        return 1;
    }
    const origin = await originRepo(box);
    if (origin.kind !== "ok") {
        err(
            origin.kind === "none"
                ? "[FATAL] git remote（origin）の URL を取得できません。"
                : "[FATAL] origin が GitHub のリポジトリではありません。",
        );
        return 1;
    }
    const repo = `${origin.owner}/${origin.repo}`;
    const variable = (name: string) => ghText(box, ["variable", "get", name, "-R", repo]);
    err("");
    err(`  リポジトリ: ${repo}`);
    err("");

    // 2. セットアップの診断（ここでの段階の WARNING は、4 で origin/main について出すため、出さない）
    const cfg = "sf-tools/config/branches.txt";
    const local = tierList(box.files.exists(cfg) ? box.files.readText(cfg) : null);
    const tiers = local.ok ? local.tiers : ["main"];
    const diagNg = await runDiag(box, repo, tiers);

    // 3. 段階ごとの接続先
    err("");
    err("  【Salesforce の接続（段階ごと）】");
    err("");
    let found = false;
    let violation = false;
    const seen: { id: string; tier: string }[] = [];
    for (const tier of tiers) {
        const sfx = tierSuffix(tier);
        const url = await variable(`SF_INSTANCE_URL_${sfx}`);
        const user = await variable(`SF_USERNAME_${sfx}`);
        const kind = await variable(`SF_ORG_KIND_${sfx}`);
        const oid = await variable(`SF_ORG_ID_${sfx}`);
        const oname = await variable(`SF_ORG_NAME_${sfx}`);
        const chk = await variable(`SF_ORG_CHECKED_${sfx}`);
        if (url === "" && user === "") {
            err(`  ${tier.padEnd(8)} → （未接続）`);
            continue;
        }
        found = true;
        err(`  ${tier.padEnd(8)} → ${url || "（ログイン先が未設定）"}`);
        err(`             種類: ${orgKindLabel(kind || "unknown")} / ユーザー: ${user || "（未設定）"}`);
        if (oid !== "") {
            err(`             組織: ${oname || "（名前なし）"}（ID ${oid}）/ 最終確認: ${chk || "不明"}`);
            // 同じ組織 ID が前の段階にあれば警告する（複数あるときは、あとの段階を出す。シェル版と同じ）
            const same = seen.filter((s) => s.id === oid).pop();
            if (same)
                err(
                    `[WARNING]   ${tier} は、${same.tier} と、同じ組織につながっています（デプロイが、同じ組織の中で、循環します）。`,
                );
            seen.push({ id: oid, tier });
        } else {
            err("             組織: 未確認（組織の情報が、保存されていません）");
        }
        if (kind === "production" && tier !== "main") {
            err(`[ERROR]   ${tier} が、Salesforce の本番組織につながっています（本番組織は main のみです）。`);
            violation = true;
        }
    }
    err("");
    if (!found)
        err("[WARNING] 接続情報が、見つかりませんでした（sft project create が、完了していない可能性があります）。");

    // 4. 段階の切り替え（origin/main の branches.txt）
    err("");
    err("  【段階の切り替え（origin/main の branches.txt）】");
    err("");
    const fetched = await box.run("git", ["fetch", "origin", "main"]).catch(() => null);
    if (fetched === null || fetched.code !== 0) {
        err("[WARNING]   origin/main を取得できないため、段階の切り替えの診断を省きます。");
    } else {
        const mainTxt = await showOriginMain(box, cfg);
        if (mainTxt !== null) {
            const names = mainTxt
                .split("\n")
                .map((l) => l.replace(/\r$/, "").trim())
                .filter((l) => l !== "" && !l.startsWith("#"));
            for (const l of names) {
                if (l !== "main" && l !== "staging" && l !== "develop") {
                    err(
                        `[WARNING]   branches.txt の「${l}」は、段階の名前（main / staging / develop）ではないため、段階としては無視されます。`,
                    );
                }
            }
            const enabled = ["main"];
            if (names.includes("staging")) enabled.push("staging");
            if (names.includes("develop")) {
                if (names.includes("staging")) enabled.push("develop");
                else {
                    err(
                        "[ERROR]   branches.txt に develop がありますが、staging がないため、develop は段階として無効です（develop には staging が必要です）。",
                    );
                    violation = true;
                }
            }
            err(`[INFO]   有効な段階: ${enabled.join(" ")}`);
            // 無効の段階に、ブランチ・接続情報・Ruleset が残っていれば、知らせる（使われない。戻すときに使う）
            const secretNames = (
                await ghText(box, ["secret", "list", "-R", repo, "--json", "name", "--jq", ".[].name"])
            ).split("\n");
            const varNames = (
                await ghText(box, ["variable", "list", "-R", repo, "--json", "name", "--jq", ".[].name"])
            ).split("\n");
            const rulesets = (await ghText(box, ["api", `repos/${repo}/rulesets`, "--jq", '.[] | "\\(.id) \\(.name)"']))
                .split("\n")
                .filter((l) => l !== "");
            for (const t of ["staging", "develop"]) {
                if (enabled.includes(t)) continue;
                const sfx = tierSuffix(t);
                const ls = await box.run("git", ["ls-remote", "--exit-code", "--heads", "origin", t]).catch(() => null);
                if (ls !== null && ls.code === 0)
                    err(`[INFO]   ${t} ブランチは残っていますが、段階としては無効です（branches.txt にない）。`);
                const keys = [`SF_CONSUMER_KEY_${sfx}`, `SF_USERNAME_${sfx}`, `SF_INSTANCE_URL_${sfx}`];
                if ([...secretNames, ...varNames].some((n) => keys.includes(n))) {
                    err(
                        `[INFO]   ${t} の接続情報が残っています（使われません。消すには sft project remove-tier ${t} --purge-secrets）。`,
                    );
                }
                for (const r of rulesets) {
                    const sp = r.indexOf(" ");
                    const id = sp < 0 ? r : r.slice(0, sp);
                    const name = sp < 0 ? "" : r.slice(sp + 1);
                    const inc = (
                        await ghText(box, [
                            "api",
                            `repos/${repo}/rulesets/${id}`,
                            "--jq",
                            ".conditions.ref_name.include[]?",
                        ])
                    ).split("\n");
                    if (inc.includes(`refs/heads/${t}`)) {
                        err(
                            `[INFO]   ${t} を対象にする Ruleset が残っています: ${name}（段階が無効のあいだは、${t} への PR を出さないでください）。`,
                        );
                    }
                }
            }
        } else {
            err(
                "[WARNING]   origin/main に sf-tools/config/branches.txt がありません（workflow は、段階の切り替えを使わず、今までの動きになります）。",
            );
        }
        const bad = await tierSwitchWfProblems(box);
        if (bad.length > 0) {
            err(
                `[WARNING]   workflow が、段階の切り替えに対応していません（または、雛形と違います）: ${bad.join(" ")}`,
            );
            err(
                "[WARNING]     branches.txt から行を消しても、リリース・検証は止まりません。作業用のブランチで sft project update-workflows を実行し、main まで入れてください（廃止した wf-propagate.yml は、sft project update-workflows --remove wf-propagate.yml で消します）。",
            );
        }
        const stb = await variable("SF_TOOLS_BRANCH");
        if (stb !== "" && stb !== "main" && stb !== "development") {
            err(
                `[WARNING]   Variable SF_TOOLS_BRANCH が「${stb}」です（想定は、未設定・main・development。wf-metasync が、想定しない版の sft を使うことがあります）。`,
            );
        }
    }
    err("");
    err("[INFO] 接続先を変えるとき: sft project reconnect <main|staging|develop>");
    return violation || diagNg > 0 ? 1 : 0;
}
