// .github/workflows/e2e.yml のテスト（実環境の通し検証を動かす専用のワークフロー。段階 6 の D: TypeScript の道具を呼ぶ形）
// 起動の条件・Secrets の扱い・順序・TS の道具の呼び出しを、ファイルの内容で確かめる
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const wf = readFileSync(new URL("../../.github/workflows/e2e.yml", import.meta.url), "utf8");
const has = (s: string): boolean => wf.includes(s);
const count = (s: string): number => wf.split(s).length - 1;

test("e2e.yml: 安全の前提（専用の Environment・実行を一列に・pull_request では動かさない・Secrets を渡さない）", () => {
    assert.ok(has("environment: e2e"));
    assert.ok(has("group: e2e"));
    assert.ok(has("cancel-in-progress: false"));
    assert.ok(has('E2E_ALLOW_ACTIONS: "1"'));
    for (const bad of ["  push:", "pull_request", "pull_request_target", "secrets: inherit", "vars."])
        assert.ok(!has(bad), `${bad} がない`);
    assert.ok(has("  workflow_dispatch:") && has("  schedule:") && has("cron: '0 18 1 * *'"));
    assert.match(wf, /^run-name: e2e \$\{\{ inputs\.sft_version \|\| 'latest' \}\}$/m, "実行の名前に、試した版が残る");
    for (const n of ["E2E_OWNER", "E2E_GH_USER", "E2E_SLACK_CHANNEL_ID"])
        assert.ok(has(`secrets.${n} }}`), `${n} は Secrets から`);
});

test("e2e.yml: TypeScript の道具を呼ぶ（古い道具・Bash 3.2 の前提が残っていない）", () => {
    assert.ok(!/tests\/e2e\/[a-z-]+\.sh/.test(wf.replace(/needs-e2e\.sh/g, "")), "e2e の道具は .sh を呼ばない");
    assert.ok(!has("printf 'Y"), "対話の入力を、パイプで流さない（-y を使う）");
    assert.ok(!has("--with-args") && !has(".sf-tools-last-update"));
    assert.equal(count('ci-fixture.ts"'), 2);
    assert.equal(count('ci-mask.ts"'), 2);
    assert.ok(has("ci-notify.ts"));
    assert.ok(has('run.ts" -y\n'), "Windows: 通し検証");
    assert.ok(has('run.ts" -y --no-actions --no-add-tier --cleanup'), "macOS: クライアント側だけ");
    assert.ok(
        has(
            'scenario.ts" -y log-secrets manual-delete update-secret sync-wf cross-os validate-fail metasync-diff restart-org shared-org one-way pull upgrade tier-switch',
        ),
    );
    assert.ok(!/scenario\.ts" -y .*dist-main/.test(wf), "dist-main は動かさない");
    assert.equal(count('node-version: "24"'), 3, "Windows・macOS・通知の 3 か所で Node 24");
});

test("e2e.yml: sft_version は、npm の版・タグだけ受け付ける（URL などで npm 以外から入れさせない）。Windows・macOS の両方に同じ検査", () => {
    const found = wf.match(/SFT_VERSION" =~ (.+?) \]\]/g) ?? [];
    assert.equal(found.length, 2);
    const rx = /^(next|latest|[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?)$/;
    for (const v of ["next", "latest", "1.4.0", "1.4.0-dev.17", "10.20.30-rc.1"]) assert.ok(rx.test(v), v);
    for (const v of [
        "http://127.0.0.1:1/x.tgz",
        "file:../x",
        "git+https://github.com/o/r.git",
        "github:o/r",
        "1.4",
        "1.4.0 --foo",
        "next;id",
        "",
        "../x",
        "1.4.0-",
    ])
        assert.ok(!rx.test(v), `「${v}」を断る`);
    for (const f of found)
        assert.equal(
            f.replace(/^SFT_VERSION" =~ /, "").replace(/ \]\]$/, ""),
            rx.source,
            "yml の正規表現が、このテストの検査と同じ",
        );
    assert.ok(has("default: 'next'"));
});

test("e2e.yml: macOS は Windows のあと・cross-os は macOS の run.ts（開始時に残りを全部削除する）より前・通知は両方を見る・名前を受け渡す", () => {
    assert.ok(has("needs: windows"));
    assert.ok(has("repo: $" + "{{ steps.repo.outputs.name }}") && has("REPO: $" + "{{ needs.windows.outputs.repo }}"));
    const cross = wf.indexOf('scenario.ts" -y --repo "$REPO" cross-os');
    const run = wf.indexOf("--no-actions --no-add-tier --cleanup");
    assert.ok(cross > 0 && run > cross);
    assert.ok(has("needs: [windows, macos]"));
});

test("e2e.yml: 定期の実行は、直近の手動の実行が 14 日以内に成功していれば飛ばす。手動は飛ばさない", () => {
    const gate = wf.slice(wf.indexOf("  gate:"), wf.indexOf("  windows:"));
    assert.ok(gate.includes('if [ "$EVENT" = schedule ]'), "手動の実行では、いつも skip=false");
    assert.ok(
        gate.includes("event=workflow_dispatch&status=completed&per_page=1"),
        "飛ばした定期の実行を、成功に数えない",
    );
    assert.ok(gate.includes('select(.conclusion == "success")') && gate.includes("14 days ago"));
    assert.ok(gate.includes('|| last=""'), "確かめられないときは、飛ばさずに動かす");
    assert.ok(!/^ {4}if:/m.test(gate), "gate 自身を省かない（省くと、macOS のジョブまで省かれる）");
    assert.ok(!gate.includes("environment:") && !gate.includes("secrets."), "e2e の秘密を渡さない");
    assert.ok(has("needs: gate\n    if: needs.gate.outputs.skip != 'true'"));
});
