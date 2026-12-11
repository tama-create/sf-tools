// tests/e2e/context.ts のテスト（鍵一式の読み込み・実行前のガード・本物のファイル操作の部品。ファイル操作は、一時フォルダの本物で確かめる）
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fixturePath, loadFixtureEnv, passGuard, realCleanupCtx, realLocalFs } from "../e2e/context.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

const URL_OK = "force://PlatformCLI::5AepABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@example.my.salesforce.com";
const FIXTURE = [
    "# 鍵一式",
    "E2E_OWNER=my-org",
    "E2E_GH_USER='my-admin'",
    "E2E_HOME_ROOT=/c/home",
    "E2E_PAT_TOKEN=ghp_secretvalue",
    "E2E_SLACK_BOT_TOKEN=xoxb-slacksecret",
    "E2E_SLACK_CHANNEL_ID=C123",
    `E2E_SFDX_AUTH_URL=${URL_OK}`,
].join("\n");

test("鍵一式の場所: E2E_FIXTURE があればそれ。なければ ~/.sf-tools-e2e/fixture.env", () => {
    assert.equal(fixturePath({ E2E_FIXTURE: "/x/f.env" }, "/home/me"), "/x/f.env");
    assert.match(fixturePath({}, "/home/me").replace(/\\/g, "/"), /\/home\/me\/\.sf-tools-e2e\/fixture\.env$/);
    assert.match(fixturePath({ E2E_FIXTURE: "" }, "/home/me").replace(/\\/g, "/"), /\.sf-tools-e2e\/fixture\.env$/);
});

test("鍵一式の読み込み: 環境変数に重ねる。ファイルなし・権限が 600 でない・必須の項目なし・認証 URL の形式の誤りは、誤りの文を返す", () => {
    const t = fakeToolbox();
    t.files.set("F/fixture.env", FIXTURE);
    const ok = loadFixtureEnv(t.box, { PATH: "/bin", E2E_OWNER: "old" }, "F/fixture.env", "600");
    assert.equal(ok.error, null);
    assert.equal(ok.env.E2E_OWNER, "my-org", "鍵一式が、環境変数より優先");
    assert.equal(ok.env.E2E_GH_USER, "my-admin");
    assert.equal(ok.env.PATH, "/bin");
    assert.equal(
        loadFixtureEnv(t.box, {}, "F/fixture.env", null).error,
        null,
        "権限を調べない OS（Windows）では、確認しない",
    );
    assert.match(loadFixtureEnv(t.box, {}, "F/none.env", "600").error ?? "", /見つかりません/);
    assert.match(loadFixtureEnv(t.box, {}, "F/fixture.env", "644").error ?? "", /権限が 600 ではありません（644）/);
    t.files.set("F/lack.env", FIXTURE.replace("E2E_PAT_TOKEN=ghp_secretvalue\n", ""));
    assert.match(loadFixtureEnv(t.box, {}, "F/lack.env", "600").error ?? "", /E2E_PAT_TOKEN が未設定/);
    t.files.set("F/bad.env", `${FIXTURE}\nE2E_SFDX_AUTH_URL_DEV=[REDACTED]`);
    assert.match(
        loadFixtureEnv(t.box, {}, "F/bad.env", "600").error ?? "",
        /E2E_SFDX_AUTH_URL_DEV が認証 URL の形式ではありません/,
    );
    // 鍵一式の値を、誤りの文に出さない
    assert.ok(!(loadFixtureEnv(t.box, {}, "F/bad.env", "600").error ?? "").includes("REDACTED"));
});

test("実行前のガード: 通れば GITHUB_ACTIONS・CI を外した環境を返す。gh のユーザーが違う・取れない・Actions 上で専用のワークフローでなければ、止める", async () => {
    const env = { E2E_OWNER: "my-org", E2E_GH_USER: "my-admin", GITHUB_ACTIONS: "true", CI: "true", PATH: "/bin" };
    // Actions 上でも、専用のワークフローなら通す
    const allowed = {
        ...env,
        E2E_ALLOW_ACTIONS: "1",
        GITHUB_WORKFLOW_REF: "tama-create/sf-tools/.github/workflows/e2e.yml@refs/heads/development",
        GITHUB_EVENT_NAME: "workflow_dispatch",
    };
    const pass = await passGuard(fakeToolbox(() => result({ stdout: "my-admin\n" })).box, allowed);
    assert.ok(pass.ok);
    if (pass.ok) {
        assert.equal(pass.env.GITHUB_ACTIONS, undefined);
        assert.equal(pass.env.CI, undefined);
        assert.equal(pass.env.PATH, "/bin");
    }
    const blocked = await passGuard(fakeToolbox(() => result({ stdout: "my-admin\n" })).box, env);
    assert.ok(!blocked.ok && /専用のワークフロー/.test(blocked.reason));
    const wrongUser = await passGuard(fakeToolbox(() => result({ stdout: "someone\n" })).box, {
        E2E_OWNER: "my-org",
        E2E_GH_USER: "my-admin",
    });
    assert.ok(!wrongUser.ok && /一致しません/.test(wrongUser.reason));
    const noLogin = await passGuard(fakeToolbox(() => result({ code: 1 })).box, {
        E2E_OWNER: "my-org",
        E2E_GH_USER: "my-admin",
    });
    assert.ok(!noLogin.ok && /取得できません/.test(noLogin.reason));
    const badOwner = await passGuard(fakeToolbox(() => result({ stdout: "my-admin" })).box, {
        E2E_OWNER: "../x",
        E2E_GH_USER: "my-admin",
    });
    assert.ok(!badOwner.ok);
});

test("本物のローカルのファイル操作: 一時フォルダで、一覧・種類（リンクを区別）・経過・削除を確かめる", () => {
    const root = mkdtempSync(join(tmpdir(), "e2e-ctx-test."));
    try {
        const fs = realLocalFs();
        mkdirSync(join(root, "d1"));
        writeFileSync(join(root, "d1", "a.txt"), "x");
        writeFileSync(join(root, "f.txt"), "x");
        const target = join(root, "d1");
        let linked = true;
        try {
            symlinkSync(target, join(root, "link"), "junction");
        } catch {
            linked = false; // 権限がない環境では、リンクを作れない
        }
        assert.deepEqual(
            fs
                .listDir(root)
                .filter((n) => n !== "link")
                .sort(),
            ["d1", "f.txt"],
        );
        assert.deepEqual(fs.listDir(join(root, "none")), []);
        assert.equal(fs.kind(join(root, "d1")), "dir");
        assert.equal(fs.kind(join(root, "f.txt")), "file");
        assert.equal(fs.kind(join(root, "none")), "missing");
        if (linked) assert.equal(fs.kind(join(root, "link")), "symlink");
        assert.ok(fs.ownedByMe(join(root, "d1")));
        assert.equal(fs.ownedByMe(join(root, "none")), false);
        // 経過: 2 時間前に変えたことにする
        const old = new Date(Date.now() - 120 * 60_000);
        utimesSync(join(root, "d1"), old, old);
        const age = fs.ageMinutes(join(root, "d1"));
        assert.ok(age > 100 && age < 140, String(age));
        assert.ok(fs.ageMinutes(join(root, "f.txt")) < 5);
        fs.removeRecursive(join(root, "d1"));
        assert.equal(fs.kind(join(root, "d1")), "missing");
        // Git Bash の形の指定は、Windows でだけ、ドライブの形に直す（それ以外の OS では、そのまま）
        assert.deepEqual(realLocalFs("linux").listDir("/c/definitely/not/here"), []);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("本物の ctx: 一時フォルダ・一時ファイルは、掃除の対象の名前の形で作り、本人だけが読める。一時ファイルは書き込める", () => {
    const root = mkdtempSync(join(tmpdir(), "e2e-ctx-test."));
    try {
        const t = fakeToolbox();
        const ctx = realCleanupCtx(t.box, { E2E_OWNER: "my-org", TMPDIR: root }, true);
        const dir = ctx.makeTempDir("e2e-eca-del");
        const file = ctx.makeTempFile();
        assert.match(dir.replace(/\\/g, "/"), /\/e2e-eca-del\.[A-Za-z0-9]{6}$/);
        assert.match(file.replace(/\\/g, "/"), /\/e2e-sfdx-url\.[A-Za-z0-9]{6}$/);
        ctx.writeFile(join(dir, "force-app", "x.txt"), "中身");
        assert.equal(ctx.readFile(join(dir, "force-app", "x.txt")), "中身");
        assert.equal(ctx.readFile(join(dir, "none.txt")), null);
        ctx.writeFile(file, URL_OK);
        assert.equal(ctx.readFile(file), URL_OK);
        ctx.removeFile(file);
        assert.equal(ctx.readFile(file), null);
        ctx.removeDir(dir);
        assert.equal(ctx.fs.kind(dir), "missing");
        assert.equal(ctx.guardOk, true);
        assert.equal(ctx.tmpDir, root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
