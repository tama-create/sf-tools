// tests/e2e/ci-notify.ts - e2e（GitHub Actions）が失敗したとき、Slack に通知する
// tests/e2e/ci-notify.sh の移し先（段階 6 の C。doc/stage6-plan.md）。
// .github/workflows/e2e.yml の notify ジョブが、これを実行する。通知する内容は、実行の URL・イベント・ブランチ・コミットだけ
// （ログの内容・組織の情報は、含めない）。入力は、形式を確認する（不正なら、通知せずに失敗する）。GitHub Actions 上だけで動く。
//
// 【環境変数】（必須）SLACK_BOT_TOKEN SLACK_CHANNEL_ID RUN_URL EVENT REF SHA
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Env = Readonly<Record<string, string | undefined>>;
const NAMES = ["SLACK_BOT_TOKEN", "SLACK_CHANNEL_ID", "RUN_URL", "EVENT", "REF", "SHA"] as const;

/** 入力の確認。問題があれば、その説明（値は含めない）。なければ null */
export function inputProblem(env: Env): string | null {
    const missing = NAMES.filter((v) => (env[v] ?? "") === "");
    if (missing.length > 0) return `必須の値が空です（値は表示しません）: ${missing.join(" ")}`;
    const bad = (name: string, re: RegExp): boolean => !re.test(env[name] ?? "");
    if (bad("SLACK_CHANNEL_ID", /^[A-Z0-9]{8,20}$/)) return "SLACK_CHANNEL_ID の形式が不正です。";
    if (bad("RUN_URL", /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/actions\/runs\/[0-9]+$/))
        return "RUN_URL の形式が不正です。";
    if (bad("EVENT", /^[a-z_]{3,30}$/)) return "EVENT の形式が不正です。";
    if (bad("REF", /^[A-Za-z0-9._/-]{1,100}$/)) return "REF の形式が不正です。";
    if (bad("SHA", /^[0-9a-f]{7,40}$/)) return "SHA の形式が不正です。";
    return null;
}

/** 通知の本文（JSON）。入力は、inputProblem で確認済みであること */
export function payload(env: Env): string {
    const text = `:x: sf-tools の e2e（GitHub Actions）が失敗しました（${env.EVENT} / ${env.REF} / ${(env.SHA ?? "").slice(0, 7)}）\n${env.RUN_URL}`;
    return JSON.stringify({ channel: env.SLACK_CHANNEL_ID, text });
}

/** Slack の応答から、失敗の理由（error のコード）だけを取り出す */
export function errorCode(resp: string): string {
    return /"error":"([A-Za-z0-9_]*)"/.exec(resp)?.[1] ?? "不明";
}

export async function main(env: Env = process.env, post: typeof fetch = fetch): Promise<number> {
    if (env.GITHUB_ACTIONS !== "true") {
        console.error("ci-notify.ts は、GitHub Actions 上だけで動きます。");
        return 1;
    }
    const problem = inputProblem(env);
    if (problem !== null) {
        console.error(problem);
        return 1;
    }
    let resp: string;
    try {
        const r = await post("https://slack.com/api/chat.postMessage", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
                "Content-type": "application/json; charset=utf-8",
            },
            body: payload(env),
        });
        resp = await r.text();
    } catch {
        console.error("Slack への接続に失敗しました。"); // 例外の本文は、Token を含みうるため、出さない
        return 1;
    }
    if (resp.includes('"ok":true')) {
        console.log("Slack に通知しました。");
        return 0;
    }
    console.error(`Slack への通知に失敗しました（error: ${errorCode(resp)}）。`);
    return 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    main().then((c) => process.exit(c));
