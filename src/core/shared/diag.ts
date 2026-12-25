/**
 * セットアップの状態の診断（sft project status・verify が使う）。
 * リポジトリのセットアップが、どこまで正しくできているかを、GitHub から読み取って、項目ごとに表示する。何も変更しない（読み取りのみ）。
 * 記号: ✓ できている / ✗ 不足（直し方を、すぐ下に出す。不足の数に数える）/ ！ 注意（数えない）/ ？ 確認できなかった（数えない）。
 * 確認する項目（「段階」は、渡したブランチ名。PROD / STG / DEV の接尾辞は main / staging / develop だけ）:
 *   1. リポジトリ: GitHub にあるか / 段階のブランチ / ワークフロー 4 本。廃止した wf-propagate.yml が残っていれば ！
 *   2. Secrets: PAT_TOKEN / SLACK_BOT_TOKEN / SF_PRIVATE_KEY / 段階ごとの SF_CONSUMER_KEY_*
 *   3. Variables: SLACK_CHANNEL_ID / 段階ごとの SF_USERNAME_* / SF_INSTANCE_URL_*（SF_ORG_ID_* がなければ ！）
 *   4. ブランチ保護: Ruleset protect-main / protect-staging / protect-develop の必須チェックの名前が、requiredStatusCheckNamesFor（段階ごと）と過不足なく一致するか
 *      （Ruleset がない・読めないときは ？）
 *   5. 直近の実行: wf-metasync / wf-release / wf-validate の直近 1 回（成功 ✓、成功以外の完了 ！、未実行・実行中・確認に失敗 ？）
 * Salesforce 側（JWT 接続）は、ログインが必要なため、ここでは確かめない。表示は、すべて標準エラー（色は付けない）
 *
 * @packageDocumentation
 */
import { requiredStatusCheckNamesFor } from "./branches.ts";
import type { Toolbox } from "./toolbox.ts";

type State = "ok" | "ng" | "warn" | "unknown";

const SYMBOL: Record<State, string> = { ok: "✓", ng: "✗", warn: "！", unknown: "？" };

/** 段階（ブランチ名）→ Secrets / Variables の接尾辞（main / staging / develop 以外は空） */
export function tierSuffix(tier: string): string {
    return tier === "main" ? "PROD" : tier === "staging" ? "STG" : tier === "develop" ? "DEV" : "";
}

/** gh を呼び、成功なら行（CR と空の行を除く）、失敗・起動できないなら null */
async function ghLinesOrNull(box: Toolbox, args: readonly string[]): Promise<string[] | null> {
    try {
        const r = await box.run("gh", args);
        if (r.code !== 0) return null;
        return r.stdout
            .split("\n")
            .map((l) => l.replace(/\r$/, ""))
            .filter((l) => l.trim() !== "");
    } catch {
        return null;
    }
}

/** 診断を実行して表示し、不足（✗）の数を返す */
export async function runDiag(box: Toolbox, repo: string, tiers: readonly string[]): Promise<number> {
    let ng = 0;
    const err = (l: string) => box.output.err(l);
    const line = (state: State, label: string, hint = "") => {
        err(`    ${SYMBOL[state]} ${label}`);
        if (state === "ng") {
            ng++;
            if (hint !== "") err(`        直し方: ${hint}`);
        }
    };
    const need = (names: readonly string[], name: string, hint: string) => {
        if (names.includes(name)) line("ok", name);
        else line("ng", `${name} がありません`, hint);
    };

    err("");
    err("  【セットアップの状態】（✓ できている / ✗ 不足 / ！ 注意 / ？ 確認できず）");

    // --- 1. リポジトリ ---
    err("  リポジトリ");
    if ((await ghLinesOrNull(box, ["repo", "view", repo, "--json", "name"])) !== null) {
        line("ok", `GitHub に、リポジトリがあります（${repo}）`);
    } else {
        line(
            "ng",
            `GitHub に、リポジトリが見つかりません（${repo}）`,
            "リポジトリの作成からやり直す: プロジェクトのフォルダで sft project create",
        );
    }
    const branches = await ghLinesOrNull(box, ["api", `repos/${repo}/branches`, "--paginate", "--jq", ".[].name"]);
    if (branches !== null) {
        for (const tier of tiers) {
            if (branches.includes(tier)) line("ok", `ブランチ ${tier} があります`);
            else line("ng", `ブランチ ${tier} がありません`, `sft project add-tier ${tier}`);
        }
    } else {
        line("unknown", "ブランチの一覧を、確認できませんでした");
    }
    const workflows = await ghLinesOrNull(box, ["api", `repos/${repo}/contents/.github/workflows`, "--jq", ".[].name"]);
    if (workflows !== null) {
        for (const wf of ["wf-metasync.yml", "wf-release.yml", "wf-sequence.yml", "wf-validate.yml"]) {
            if (workflows.includes(wf)) line("ok", `ワークフロー ${wf} があります`);
            else line("ng", `ワークフロー ${wf} がありません`, "force-* の中で sft project update-workflows");
        }
        if (workflows.includes("wf-propagate.yml")) {
            line(
                "warn",
                "廃止したワークフロー wf-propagate.yml が残っています（force-* の中で sft project update-workflows --remove wf-propagate.yml で消します）",
            );
        }
    } else {
        line("unknown", "ワークフローの一覧を、確認できませんでした");
    }

    // --- 2. Secrets ---
    err("  Secrets（登録した値の名前。値そのものは、読めません）");
    const secrets = await ghLinesOrNull(box, ["secret", "list", "-R", repo, "--json", "name", "--jq", ".[].name"]);
    if (secrets !== null) {
        need(secrets, "PAT_TOKEN", "force-* の中で gh secret set PAT_TOKEN（Classic Token: repo・workflow）");
        need(secrets, "SLACK_BOT_TOKEN", "force-* の中で gh secret set SLACK_BOT_TOKEN");
        need(secrets, "SF_PRIVATE_KEY", "sft project update-secret（メニュー 1: 秘密鍵）");
        for (const tier of tiers) {
            const sfx = tierSuffix(tier);
            if (sfx !== "") need(secrets, `SF_CONSUMER_KEY_${sfx}`, `sft project reconnect ${tier}`);
        }
    } else {
        line("unknown", "Secrets の一覧を、確認できませんでした（権限がない、または、通信エラー）");
    }

    // --- 3. Variables ---
    err("  Variables");
    const vars = await ghLinesOrNull(box, ["variable", "list", "-R", repo, "--json", "name", "--jq", ".[].name"]);
    if (vars !== null) {
        need(vars, "SLACK_CHANNEL_ID", "force-* の中で gh variable set SLACK_CHANNEL_ID --body <チャンネル ID>");
        for (const tier of tiers) {
            const sfx = tierSuffix(tier);
            if (sfx === "") continue;
            need(vars, `SF_USERNAME_${sfx}`, `sft project reconnect ${tier}`);
            need(vars, `SF_INSTANCE_URL_${sfx}`, `sft project reconnect ${tier}`);
            if (!vars.includes(`SF_ORG_ID_${sfx}`)) {
                line(
                    "warn",
                    `SF_ORG_ID_${sfx} がありません（組織の種類が、記録されていません）。sft project reconnect ${tier} で、記録できます`,
                );
            }
        }
    } else {
        line("unknown", "Variables の一覧を、確認できませんでした（権限がない、または、通信エラー）");
    }

    // --- 4. ブランチ保護（Ruleset）の必須チェックの名前 ---
    err("  ブランチ保護（Ruleset）の必須チェック");
    const rulesets = await ghLinesOrNull(box, ["api", `repos/${repo}/rulesets`, "--jq", '.[] | "\\(.id) \\(.name)"']);
    const failed = rulesets === null ? await box.run("gh", ["api", `repos/${repo}/rulesets`]).catch(() => null) : null;
    if (/Upgrade to GitHub/i.test(`${failed?.stdout ?? ""}\n${failed?.stderr ?? ""}`)) {
        err("    － 無料プランの非公開リポジトリでは使えないため、確認しません（想定どおりです）");
    } else if (rulesets === null) {
        line(
            "unknown",
            "Ruleset の一覧を、確認できませんでした（権限がない・プランが対応していない・通信エラーのどれか）",
        );
    } else {
        for (const rs of ["protect-main", "protect-staging", "protect-develop"]) {
            const expected = requiredStatusCheckNamesFor(rs.replace("protect-", ""));
            const id = rulesets.map((l) => l.split(" ")).find((f) => f[1] === rs)?.[0];
            if (id === undefined) {
                line("unknown", `Ruleset ${rs} が、ありません（無料プランの非公開リポジトリでは、設定できません）`);
                continue;
            }
            const got = await ghLinesOrNull(box, [
                "api",
                `repos/${repo}/rulesets/${id}`,
                "--jq",
                '[.rules[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context] | .[]',
            ]);
            if (got === null) {
                line("unknown", `Ruleset ${rs} の内容を、確認できませんでした`);
                continue;
            }
            const missing = expected.filter((n) => !got.includes(n)).join("・");
            const extra = got.filter((n) => !expected.includes(n)).join("・");
            if (missing === "" && extra === "") {
                line("ok", `Ruleset ${rs}: 必須チェックの名前が、ワークフローのジョブ名と合っています`);
            } else {
                line(
                    "ng",
                    `Ruleset ${rs}: 必須チェックの名前が、ワークフローのジョブ名と合っていません。このままでは、条件が満たされず、PR をマージできません（余分: ${extra || "なし"} / 足りない: ${missing || "なし"}）`,
                    `GitHub の Settings → Rules → Rulesets → ${rs} の「Require status checks to pass」を、${expected.join("・")} だけにする（ワークフロー名は付けない）`,
                );
            }
        }
    }

    // --- 5. 直近のワークフローの実行（参考） ---
    err("  直近のワークフローの実行（成功していれば、Salesforce への JWT 接続も、できています）");
    for (const wf of ["wf-metasync.yml", "wf-release.yml", "wf-validate.yml"]) {
        const out = await ghLinesOrNull(box, [
            "run",
            "list",
            "-R",
            repo,
            "--workflow",
            wf,
            "--limit",
            "1",
            "--json",
            "status,conclusion,createdAt",
            "--jq",
            'if length==0 then "none" else .[0] | "\\(.status) \\(if (.conclusion // "") == "" then "-" else .conclusion end) \\(.createdAt)" end',
        ]);
        if (out === null) {
            line("unknown", `${wf}: 直近の実行を、確認できませんでした`);
            continue;
        }
        const first = out[0] ?? "";
        if (first === "" || first === "none") {
            line("unknown", `${wf}: まだ、実行されていません`);
            continue;
        }
        const [status = "", rawConcl = "", rawAt = ""] = first.trim().split(/\s+/);
        const concl = rawConcl === "-" ? "" : rawConcl;
        const at = `${rawAt.replace("T", " ").slice(0, 16)} UTC`;
        if (status === "completed" && concl === "success") line("ok", `${wf}: 直近の実行は、成功です（${at}）`);
        else if (status === "completed") {
            line(
                "warn",
                `${wf}: 直近の実行は、成功していません（${concl || "不明"}。${at}）。GitHub の Actions で、ログを確認してください`,
            );
        } else line("unknown", `${wf}: 実行中、または、待機中です（${at}）`);
    }

    err("");
    if (ng === 0) err("  ✓ セットアップに、不足はありません。");
    else err(`  ✗ 不足が ${ng} 件あります。上の「直し方」を実行してください。`);
    return ng;
}
