// tests/e2e/ci-fixture.ts - GitHub Actions 上で、e2e の鍵一式（~/.sf-tools-e2e/fixture.env）を、環境変数から作る
// tests/e2e/ci-fixture.sh の移し先（段階 6 の C。doc/stage6-plan.md）。
// .github/workflows/e2e.yml が、Secrets / Variables を環境変数に渡して、これを実行する。
// 必須の値が 1 つでも空なら、値は出さずに、変数名だけを表示して終了する（Secret の登録漏れを、すぐ分かるようにする）。
// GitHub Actions 上だけで動く（手元の鍵一式は、bootstrap.ts が作る。上書きしないため）。
//
// 【環境変数】（必須）E2E_OWNER E2E_GH_USER E2E_SLACK_CHANNEL_ID E2E_PAT_TOKEN E2E_SLACK_BOT_TOKEN E2E_SFDX_AUTH_URL
//             （任意）E2E_SFDX_AUTH_URL_STG E2E_SFDX_AUTH_URL_DEV（--add-tier・2 層・3 層の確認に必要）
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fixtureLine } from "./bootstrap.ts";

export const REQUIRED = [
    "E2E_OWNER",
    "E2E_GH_USER",
    "E2E_SLACK_CHANNEL_ID",
    "E2E_PAT_TOKEN",
    "E2E_SLACK_BOT_TOKEN",
    "E2E_SFDX_AUTH_URL",
] as const;

export type FixtureResult = { ok: true; text: string } | { ok: false; missing: string[] };

/** 環境変数から、鍵一式のファイルの中身を作る。必須の値が空なら、変数名だけを返す（値は返さない） */
export function buildFixture(env: Readonly<Record<string, string | undefined>>, homeRoot: string): FixtureResult {
    const missing = REQUIRED.filter((v) => (env[v] ?? "") === "");
    if (missing.length > 0) return { ok: false, missing };
    const get = (v: string): string => env[v] ?? "";
    const lines = [
        fixtureLine("E2E_OWNER", get("E2E_OWNER")),
        fixtureLine("E2E_GH_USER", get("E2E_GH_USER")),
        fixtureLine("E2E_HOME_ROOT", homeRoot),
        fixtureLine("E2E_PAT_TOKEN", get("E2E_PAT_TOKEN")),
        fixtureLine("E2E_SLACK_BOT_TOKEN", get("E2E_SLACK_BOT_TOKEN")),
        fixtureLine("E2E_SLACK_CHANNEL_ID", get("E2E_SLACK_CHANNEL_ID")),
        fixtureLine("E2E_SFDX_AUTH_URL", get("E2E_SFDX_AUTH_URL")),
    ];
    for (const v of ["E2E_SFDX_AUTH_URL_STG", "E2E_SFDX_AUTH_URL_DEV"])
        if (get(v) !== "") lines.push(fixtureLine(v, get(v)));
    return { ok: true, text: `${lines.join("\n")}\n` };
}

export function main(env: Readonly<Record<string, string | undefined>> = process.env): number {
    if (env.GITHUB_ACTIONS !== "true") {
        console.error("ci-fixture.ts は、GitHub Actions 上だけで動きます（手元の鍵一式は、bootstrap.ts が作ります）。");
        return 1;
    }
    const home = homedir();
    const built = buildFixture(env, join(home, "e2e-home"));
    if (!built.ok) {
        console.error(`Secrets / Variables が未登録、または空です（値は表示しません）: ${built.missing.join(" ")}`);
        console.error("Settings → Environments → e2e に登録してください（.github/workflows/e2e.yml の冒頭を参照）。");
        return 1;
    }
    const dir = join(home, ".sf-tools-e2e");
    const file = join(dir, "fixture.env");
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, built.text, { mode: 0o600 });
    chmodSync(file, 0o600); // 鍵一式を本人だけが読めるようにする
    mkdirSync(join(home, "e2e-home"), { recursive: true }); // 作業フォルダの root
    console.log(`鍵一式を作りました: ${file}（値は表示しません）`);
    return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
