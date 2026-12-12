// tests/e2e/guards.ts のテスト（削除の安全ガード・名前の判定・秘密の伏せ字）。シェル版 tests/test_e2e.sh の同じ検査の移し先
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    actionsAllowed,
    checkFixture,
    E2E_ADMIN_ALIAS,
    guardEnv,
    isOrgId,
    isTargetApex,
    isTargetEca,
    isTargetJwtDir,
    isTargetProject,
    isTargetRepo,
    isTargetTmp,
    isTier,
    isValidSfdxUrl,
    layoutTiers,
    maskLine,
    nativePath,
    newProjectName,
    parseFixture,
    tierAlias,
    tierAvailable,
    tierUrl,
} from "../e2e/guards.ts";

const URL_OK = "force://PlatformCLI::5Aep861abcDEF@example.my.salesforce.com";

test("削除の対象: 決まった名前の形だけ。形が少しでも違うものは対象外", () => {
    assert.ok(isTargetRepo("force-e2e-20261206-123456"));
    assert.ok(isTargetJwtDir("force-e2e-20261206-123456"));
    assert.ok(isTargetEca("SF_TOOLS_force_e2e_20261206_123456"));
    assert.ok(isTargetProject("e2e-20261206-123456"));
    assert.ok(isTargetTmp("e2e-run.abC123") && isTargetTmp("e2e-eca-del.zzZZ99") && isTargetTmp("e2e-sfdx-url.000000"));
    assert.ok(isTargetApex("SfToolsE2eHello") && isTargetApex("SfToolsE2eHelloTest"));
    for (const bad of [
        "force-e2e-20261206-12345",
        "force-e2e-20261206-1234567",
        "force-e2e-x",
        "xforce-e2e-20261206-123456",
        "force-e2e-20261206-123456x",
        "force-test-ts",
        "force-e2e-20261206-123456\n",
    ])
        assert.equal(isTargetRepo(bad), false, bad);
    assert.equal(isTargetEca("SF_TOOLS_force_e2e_20261206-123456"), false);
    assert.equal(isTargetProject("e2e-20261206-123456 "), false);
    assert.equal(isTargetTmp("e2e-run.abC12"), false);
    assert.equal(isTargetTmp("e2e-other.abC123"), false);
    assert.equal(isTargetApex("SfToolsE2eMin"), false);
});

test("新しいプロジェクト名: e2e-YYYYMMDD-HHMMSS（ゼロ埋め）。この名前から作るリポジトリは、削除の対象の形になる", () => {
    const name = newProjectName(new Date(2026, 0, 2, 3, 4, 5));
    assert.equal(name, "e2e-20260102-030405");
    assert.ok(isTargetProject(name));
    assert.ok(isTargetRepo(`force-${name}`));
});

test("認証 URL の形式: 形が正しいものだけ。新しい sf の伏せた文章は、認証 URL として扱わない", () => {
    assert.ok(isValidSfdxUrl(URL_OK));
    assert.ok(isValidSfdxUrl("force://PlatformCLI:secret:5Aep@host.example.com"));
    assert.equal(isValidSfdxUrl("[REDACTED] Use 'sf org auth show-sfdx-auth-url' to view"), false);
    assert.equal(isValidSfdxUrl("force://a:b@host"), false);
    assert.equal(isValidSfdxUrl(`${URL_OK}\nextra`), false);
    assert.equal(isValidSfdxUrl(""), false);
});

test("Actions 上の許可: 専用のワークフローの、手動・定期だけ。push・別のワークフロー・別のブランチ・別のリポジトリは通さない", () => {
    const ok = {
        E2E_ALLOW_ACTIONS: "1",
        GITHUB_WORKFLOW_REF: "tama-create/sf-tools/.github/workflows/e2e.yml@refs/heads/development",
        GITHUB_EVENT_NAME: "workflow_dispatch",
    };
    assert.ok(actionsAllowed(ok));
    assert.ok(
        actionsAllowed({
            ...ok,
            GITHUB_EVENT_NAME: "schedule",
            GITHUB_WORKFLOW_REF: ok.GITHUB_WORKFLOW_REF.replace("development", "main"),
        }),
    );
    assert.equal(actionsAllowed({ ...ok, E2E_ALLOW_ACTIONS: "0" }), false);
    assert.equal(actionsAllowed({ ...ok, GITHUB_EVENT_NAME: "push" }), false);
    assert.equal(actionsAllowed({ ...ok, GITHUB_EVENT_NAME: "pull_request" }), false);
    assert.equal(
        actionsAllowed({
            ...ok,
            GITHUB_WORKFLOW_REF: "tama-create/sf-tools/.github/workflows/test.yml@refs/heads/development",
        }),
        false,
    );
    assert.equal(
        actionsAllowed({
            ...ok,
            GITHUB_WORKFLOW_REF: "tama-create/sf-tools/.github/workflows/e2e.yml@refs/heads/feature",
        }),
        false,
    );
    assert.equal(
        actionsAllowed({ ...ok, GITHUB_WORKFLOW_REF: "evil/sf-tools/.github/workflows/e2e.yml@refs/heads/main" }),
        false,
    );
    assert.equal(actionsAllowed({}), false);
});

test("実行前のガード: Actions は専用のワークフローだけ・オーナーの形・gh のユーザーの一致が必須", () => {
    const env = { E2E_OWNER: "tama-test-org", E2E_GH_USER: "tamashimon" };
    assert.equal(guardEnv(env, "tamashimon"), null);
    assert.match(guardEnv({ ...env, GITHUB_ACTIONS: "true" }, "tamashimon") ?? "", /専用のワークフロー/);
    assert.equal(
        guardEnv(
            {
                ...env,
                GITHUB_ACTIONS: "true",
                E2E_ALLOW_ACTIONS: "1",
                GITHUB_WORKFLOW_REF: "tama-create/sf-tools/.github/workflows/e2e.yml@refs/heads/main",
                GITHUB_EVENT_NAME: "schedule",
            },
            "tamashimon",
        ),
        null,
    );
    assert.match(guardEnv({ ...env, E2E_OWNER: "-bad" }, "tamashimon") ?? "", /E2E_OWNER が不正/);
    assert.match(guardEnv({ ...env, E2E_OWNER: "a/b" }, "tamashimon") ?? "", /E2E_OWNER が不正/);
    assert.match(guardEnv({ ...env, E2E_OWNER: "" }, "tamashimon") ?? "", /E2E_OWNER が不正/);
    assert.match(guardEnv(env, null) ?? "", /ログインユーザーを取得できません/);
    assert.match(guardEnv(env, "someone-else") ?? "", /一致しません/);
});

test("鍵一式: 必須の未設定・認証 URL の形式の誤りを止める。staging・develop の URL は、任意（あれば形式を確かめる）", () => {
    const full: Record<string, string> = {
        E2E_OWNER: "o",
        E2E_GH_USER: "u",
        E2E_HOME_ROOT: "/c/home",
        E2E_PAT_TOKEN: "ghp_x",
        E2E_SLACK_BOT_TOKEN: "xoxb-x",
        E2E_SLACK_CHANNEL_ID: "C1",
        E2E_SFDX_AUTH_URL: URL_OK,
    };
    assert.equal(checkFixture(full, "f"), null);
    assert.match(checkFixture({ ...full, E2E_PAT_TOKEN: "" }, "f") ?? "", /E2E_PAT_TOKEN が未設定です（f）/);
    assert.match(
        checkFixture({ ...full, E2E_SFDX_AUTH_URL: "[REDACTED]" }, "f") ?? "",
        /認証 URL の形式ではありません/,
    );
    assert.equal(checkFixture({ ...full, E2E_SFDX_AUTH_URL_STG: URL_OK }, "f"), null);
    assert.match(
        checkFixture({ ...full, E2E_SFDX_AUTH_URL_DEV: "bad" }, "f") ?? "",
        /E2E_SFDX_AUTH_URL_DEV が認証 URL の形式/,
    );
});

test("秘密の伏せ字: 鍵一式の値・認証 URL のリフレッシュトークン・Token らしい文字列を、表示の前に伏せる", () => {
    const env = { E2E_PAT_TOKEN: "pat-VALUE-123", E2E_SLACK_BOT_TOKEN: "slack-VALUE-456", E2E_SFDX_AUTH_URL: URL_OK };
    assert.equal(maskLine("token=pat-VALUE-123 and slack-VALUE-456", env), "token=*** and ***");
    const url = maskLine("login force://PlatformCLI::TOPSECRETTOKEN@x.salesforce.com done", {});
    assert.doesNotMatch(url, /TOPSECRETTOKEN/);
    assert.doesNotMatch(maskLine(`url ${URL_OK}`, env), /5Aep861abcDEF/);
    assert.doesNotMatch(maskLine("ghp_abcdefghijklmnop1234", {}), /abcdefghijklmnop1234/);
    assert.equal(maskLine("何もない行", env), "何もない行");
});

test("鍵一式のファイル: KEY=VALUE・引用符・コメント・export を読む。コマンドは実行しない", () => {
    const text = [
        "# 見出し",
        "E2E_OWNER=my-org   # コメント",
        'E2E_HOME_ROOT="/c/home"',
        "E2E_GH_USER='me'",
        "export E2E_PAT_TOKEN=ghp_x#notcomment",
        "  E2E_SLACK_CHANNEL_ID=C1  ",
        "$(rm -rf /)",
        "bad line",
        "",
    ].join("\n");
    assert.deepEqual(parseFixture(text), {
        E2E_OWNER: "my-org",
        E2E_HOME_ROOT: "/c/home",
        E2E_GH_USER: "me",
        E2E_PAT_TOKEN: "ghp_x#notcomment",
        E2E_SLACK_CHANNEL_ID: "C1",
    });
    assert.deepEqual(parseFixture("A=1\r\nB=2\r\n"), { A: "1", B: "2" });
});

test("段階: 認証 URL・エイリアス・あるか・層数ごとの並び・組織 ID の形式", () => {
    const env = { E2E_SFDX_AUTH_URL: URL_OK, E2E_SFDX_AUTH_URL_STG: URL_OK };
    assert.equal(tierUrl(env, "main"), URL_OK);
    assert.equal(tierUrl(env, "develop"), "");
    assert.equal(tierUrl(env, "prod"), null);
    assert.deepEqual(
        [tierAlias("main"), tierAlias("staging"), tierAlias("develop"), tierAlias("x")],
        [E2E_ADMIN_ALIAS, `${E2E_ADMIN_ALIAS}-stg`, `${E2E_ADMIN_ALIAS}-dev`, null],
    );
    assert.deepEqual(
        [
            tierAvailable(env, "main"),
            tierAvailable(env, "staging"),
            tierAvailable(env, "develop"),
            tierAvailable(env, "x"),
        ],
        [true, true, false, false],
    );
    assert.deepEqual(
        [layoutTiers(1), layoutTiers(2), layoutTiers(3), layoutTiers(4)],
        [["main"], ["staging", "main"], ["develop", "staging", "main"], null],
    );
    assert.ok(isTier("staging") && !isTier("prod"));
    assert.ok(isOrgId("00Daj00001GmISLEA3") && isOrgId("00Daj00001GmISL"));
    assert.equal(isOrgId("00Daj0000"), false);
    assert.equal(isOrgId("[REDACTED]"), false);
});

test("場所の指定: Windows だけ、Git Bash の形（/c/home）を C:/home にする。ほかの OS・すでに C:/ の形はそのまま", () => {
    assert.equal(nativePath("/c/home", "win32"), "C:/home");
    assert.equal(nativePath("/D/work/x", "win32"), "D:/work/x");
    assert.equal(nativePath("/c", "win32"), "C:/");
    assert.equal(nativePath("C:/home", "win32"), "C:/home");
    assert.equal(nativePath("/home/me", "win32"), "/home/me", "ドライブ文字でない（2 文字以上）ものは、そのまま");
    assert.equal(nativePath("/c/home", "darwin"), "/c/home");
    assert.equal(nativePath("/c/home", "linux"), "/c/home");
});
