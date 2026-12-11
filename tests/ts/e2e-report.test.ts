// tests/e2e/report.ts のテスト（秘密の検査・版の選択・前回のフォルダ探し・OS の表示・記録の 1 行・失敗ログの整形）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    findLatestProject,
    formatFileTail,
    formatRunFailure,
    osLabel,
    recordLine,
    scanSecrets,
    toolsBranch,
} from "../e2e/report.ts";

const TOKEN = "5AepABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const URL_MAIN = `force://PlatformCLI::${TOKEN}@example.my.salesforce.com`;
const ENV = { E2E_PAT_TOKEN: "ghp_secretvalue", E2E_SLACK_BOT_TOKEN: "xoxb-slacksecret", E2E_SFDX_AUTH_URL: URL_MAIN };

test("秘密の検査: 鍵一式の値・認証 URL のトークン部分・形式。見つけた種類の名前だけを返し、値は返さない", () => {
    assert.deepEqual(scanSecrets("ふつうのログ\nstep ok", ENV), []);
    assert.deepEqual(scanSecrets("token=ghp_secretvalue です", ENV), ["E2E_PAT_TOKEN の値"]);
    assert.deepEqual(scanSecrets("bot xoxb-slacksecret", ENV), ["E2E_SLACK_BOT_TOKEN の値"]);
    // 認証 URL そのもの: 値の一致・トークン部分・形式の 3 つ
    const all = scanSecrets(`url ${URL_MAIN}`, ENV);
    assert.deepEqual(all, ["E2E_SFDX_AUTH_URL の値", "E2E_SFDX_AUTH_URL のトークン部分", "伏せられていない認証 URL"]);
    // トークン部分だけ（URL の形が崩れた）
    assert.deepEqual(scanSecrets(`refresh ${TOKEN}`, ENV), ["E2E_SFDX_AUTH_URL のトークン部分"]);
    // 20 文字未満の短いトークンは、トークン部分の検査をしない
    assert.deepEqual(scanSecrets("short abc", { E2E_SFDX_AUTH_URL: "force://PlatformCLI::abc@h" }), []);
    for (const f of all) assert.ok(!f.includes(TOKEN));
});

test("秘密の検査: 形式（秘密鍵・Slack・GitHub の Token・認証 URL）。伏せ字（***）になった認証 URL は問題にしない", () => {
    assert.deepEqual(scanSecrets("-----BEGIN RSA PRIVATE KEY-----", {}), ["秘密鍵の本文"]);
    assert.deepEqual(scanSecrets("-----BEGIN PRIVATE KEY-----", {}), ["秘密鍵の本文"]);
    assert.deepEqual(scanSecrets("xoxb-1234567890-abcdefghijkl", {}), ["Slack の Token の形式"]);
    assert.deepEqual(scanSecrets(`ghp_${"a".repeat(36)}`, {}), ["GitHub の Token の形式"]);
    assert.deepEqual(scanSecrets(`github_pat_${"A1_".repeat(12)}`, {}), ["GitHub の Token の形式（fine-grained）"]);
    assert.deepEqual(scanSecrets(`force://PlatformCLI::${"z".repeat(25)}@host`, {}), ["伏せられていない認証 URL"]);
    assert.deepEqual(scanSecrets("force://PlatformCLI::***masked***@host", {}), []);
    assert.deepEqual(scanSecrets("ghp_short", {}), []);
});

test("版の選択: development（既定）か main だけ。ほかは null", () => {
    assert.equal(toolsBranch({}), "development");
    assert.equal(toolsBranch({ E2E_TOOLS_BRANCH: "main" }), "main");
    assert.equal(toolsBranch({ E2E_TOOLS_BRANCH: "development" }), "development");
    assert.equal(toolsBranch({ E2E_TOOLS_BRANCH: "staging" }), null);
    assert.equal(toolsBranch({ E2E_TOOLS_BRANCH: "" }), null);
});

test("前回残したフォルダ: 決まった形のうち、日時が最新の 1 つ。なければ null", () => {
    assert.equal(
        findLatestProject(["e2e-20261206-100000", "e2e-20261207-090000", "e2e-bad", "other", "e2e-20261205-235959"]),
        "e2e-20261207-090000",
    );
    assert.equal(findLatestProject(["x", "e2e-1"]), null);
    assert.equal(findLatestProject([]), null);
});

test("OS の表示名", () => {
    assert.equal(osLabel({ platform: "darwin", arch: "arm64", macVersion: "15.1" }), "macOS 15.1 (arm64)");
    assert.equal(osLabel({ platform: "darwin", arch: "x64" }), "macOS 不明 (x64)");
    assert.equal(osLabel({ platform: "win32", arch: "x64" }), "Windows");
    assert.equal(
        osLabel({ platform: "linux", arch: "x64", prettyName: "Ubuntu 26.04 LTS", isWsl: true }),
        "WSL（Ubuntu 26.04 LTS）",
    );
    assert.equal(
        osLabel({ platform: "linux", arch: "x64", prettyName: "Ubuntu 26.04 LTS" }),
        "Linux（Ubuntu 26.04 LTS）",
    );
    assert.equal(osLabel({ platform: "linux", arch: "x64" }), "Linux（Linux）");
    assert.equal(osLabel({ platform: "freebsd", arch: "x64" }), "freebsd (x64)");
});

test("検証の記録の 1 行: 未コミットの変更があれば、その旨を付ける", () => {
    const base = {
        os: "Windows",
        node: "24.1.0",
        sft: "1.4.0-dev.17",
        commit: "269b424",
        date: "2026-12-07",
        result: "121/0",
    };
    assert.equal(
        recordLine({ ...base, dirty: false }),
        "| Windows | Node 24.1.0 | 1.4.0-dev.17 | 269b424 | 2026-12-07 | 121/0 |",
    );
    assert.match(recordLine({ ...base, dirty: true }), /269b424（未コミットの変更あり）/);
});

test("失敗ログの整形: ステップ名を付けた形にし、色の指定を除き、鍵一式の値を伏せ、末尾 n 行にする", () => {
    const esc = String.fromCharCode(27);
    const raw = [
        "job1\tbuild\t2026-12-06T10:00:00.1234567Z 最初の行",
        `job1\tdeploy\t2026-12-06T10:00:01.0000000Z ${esc}[31mエラー${esc}[0m: token ghp_secretvalue`,
        "",
        "job1\tdeploy\t2026-12-06T10:00:02.0000000Z 最後の行",
        "",
    ].join("\r\n");
    assert.deepEqual(formatRunFailure(raw, 40, ENV), [
        "[build] 最初の行",
        "[deploy] エラー: token ***",
        "[deploy] 最後の行",
    ]);
    assert.deepEqual(formatRunFailure(raw, 2, ENV), ["[deploy] エラー: token ***", "[deploy] 最後の行"]);
    assert.deepEqual(formatRunFailure("", 40, ENV), []);
});

test("ファイルの末尾: 末尾の空行を除いた n 行。色の指定を除き、値を伏せる", () => {
    const esc = String.fromCharCode(27);
    const text = `a\nb ${esc}[32mgreen${esc}[0m\nc ${URL_MAIN}\n\n\n`;
    const lines = formatFileTail(text, 2, ENV);
    assert.equal(lines.length, 2);
    assert.equal(lines[0], "b green");
    assert.ok(!(lines[1] ?? "").includes(TOKEN));
    assert.deepEqual(formatFileTail("", 5, ENV), []);
});
