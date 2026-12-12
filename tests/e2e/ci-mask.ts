// tests/e2e/ci-mask.ts - GitHub Actions 上で、組織の ID・ユーザー名・My Domain の URL などを、公開ログに出さないよう、伏せる
// tests/e2e/ci-mask.sh の移し先（段階 6 の C。doc/stage6-plan.md）。
// .github/workflows/e2e.yml が、e2e の実行の前に、これを実行する（sf のインストールと、鍵一式の作成のあと）。
// sf-tools は公開リポジトリのため、Actions のログは誰でも読める。sf のログイン時の表示などに、組織のユーザー名・組織 ID・
// My Domain の URL が出る。GitHub は、Secret に登録した値だけを伏せるため、ここで、テスト用の組織（main・staging・develop）に
// 一度ログインして、その ID・ユーザー名・URL・アクセストークンを調べ、「::add-mask::」で、以降のログで伏せる。
// 調べたあとは、ログインを外す（sf の状態を、元に戻す）。値そのものは、何も表示しない。GitHub Actions 上だけで動く。
//
// 【環境変数】（任意）E2E_SFDX_AUTH_URL E2E_SFDX_AUTH_URL_STG E2E_SFDX_AUTH_URL_DEV（ある組織だけ処理する）
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** sf org display --json の出力から、伏せる値の一覧（4 文字未満・改行を含むものは除く） */
export function maskValues(json: string): string[] {
    let r: Record<string, unknown>;
    try {
        r = ((JSON.parse(json) as { result?: Record<string, unknown> }).result ?? {}) as Record<string, unknown>;
    } catch {
        return [];
    }
    const out: string[] = [];
    const s = (k: string): string => (typeof r[k] === "string" ? (r[k] as string) : "");
    if (s("id") !== "") out.push(s("id"), s("id").slice(0, 15));
    if (s("username") !== "") out.push(s("username"));
    if (s("accessToken") !== "") out.push(s("accessToken"));
    if (s("instanceUrl") !== "") {
        out.push(s("instanceUrl"));
        try {
            out.push(new URL(s("instanceUrl")).host);
        } catch {
            // URL として読めなければ、host は足さない
        }
    }
    if (s("alias") !== "") out.push(s("alias"));
    return out.filter((v) => v.length >= 4 && !/[\r\n]/.test(v));
}

const sf = (args: string[]): Promise<{ code: number; stdout: string }> =>
    new Promise((done) => {
        execFile("sf", args, { shell: process.platform === "win32", maxBuffer: 16 * 1024 * 1024 }, (e, stdout) => {
            done({
                code:
                    e === null
                        ? 0
                        : typeof (e as { code?: unknown }).code === "number"
                          ? (e as { code: number }).code
                          : 1,
                stdout: String(stdout),
            });
        });
    });

export async function main(env: Readonly<Record<string, string | undefined>> = process.env): Promise<number> {
    if (env.GITHUB_ACTIONS !== "true") {
        console.error("ci-mask.ts は、GitHub Actions 上だけで動きます。");
        return 1;
    }
    const work = mkdtempSync(join(tmpdir(), "e2e-mask."));
    let count = 0;
    try {
        for (const tier of ["", "_STG", "_DEV"]) {
            const url = env[`E2E_SFDX_AUTH_URL${tier}`] ?? "";
            if (url === "") continue;
            const alias = `e2e-mask-probe${tier}`;
            const file = join(work, `url${tier}`);
            writeFileSync(file, url, { mode: 0o600 });
            const login = await sf(["org", "login", "sfdx-url", "--sfdx-url-file", file, "--alias", alias]);
            if (login.code === 0) {
                const shown = await sf(["org", "display", "--target-org", alias, "--json"]);
                for (const v of maskValues(shown.stdout)) {
                    console.log(`::add-mask::${v}`);
                    count++;
                }
                await sf(["org", "logout", "--target-org", alias, "--no-prompt"]); // 後始末（失敗しても続行）
            } else {
                console.log(
                    `組織${tier === "" ? "（main）" : tier}にログインできなかったため、その組織の値は伏せられません（e2e の実行の中で、同じ原因で失敗する可能性があります）。`,
                );
            }
            rmSync(file, { force: true });
        }
    } finally {
        try {
            rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
        } catch {
            // 一時フォルダの後始末の失敗は、結果に影響させない
        }
    }
    console.log(`ログに出さない値を ${count} 件、伏せるように登録しました（値は表示しません）。`);
    return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    main().then((c) => process.exit(c));
