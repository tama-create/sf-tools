import assert from "node:assert/strict";
import { test } from "node:test";
import { runSwitchOrg } from "../../../src/core/daily/switch-org.ts";
import { fakeToolbox } from "../fake-toolbox.ts";

test("成功: 設定を消して、やり直しに任せる（戻さない）", async () => {
    const t = fakeToolbox();
    t.files.set(".sf/config.json", "old");
    let seen: boolean | undefined;
    const code = await runSwitchOrg([], t.box, {
        folderName: "force-x",
        relogin: async () => {
            seen = t.files.has(".sf/config.json");
            t.files.set(".sf/config.json", "new");
            return 0;
        },
    });
    assert.equal(code, 0);
    assert.equal(seen, false);
    assert.equal(t.files.get(".sf/config.json"), "new");
});

test("失敗: 新しい設定がなければ、元の設定を戻す", async () => {
    const t = fakeToolbox();
    t.files.set(".sf/config.json", "old");
    t.files.set(".sfdx/sfdx-config.json", "old2");
    assert.equal(await runSwitchOrg(["-v"], t.box, { folderName: "force-x", relogin: async () => 1 }), 1);
    assert.equal(t.files.get(".sf/config.json"), "old");
    assert.equal(t.files.get(".sfdx/sfdx-config.json"), "old2");
    assert.match(t.err.join("\n"), /元の接続設定.*を戻しました/);
});

test("失敗でも、新しい設定が書かれていれば、そのまま。起動できなければ 1", async () => {
    const t = fakeToolbox();
    t.files.set(".sf/config.json", "old");
    const code = await runSwitchOrg([], t.box, {
        folderName: "force-x",
        relogin: async () => {
            t.files.set(".sf/config.json", "new");
            return null;
        },
    });
    assert.equal(code, 1);
    assert.equal(t.files.get(".sf/config.json"), "new");
});

test("不明なオプションは、何も消さずに 1", async () => {
    const t = fakeToolbox();
    t.files.set(".sf/config.json", "old");
    assert.equal(await runSwitchOrg(["--x"], t.box, { folderName: "force-x", relogin: async () => 0 }), 1);
    assert.equal(t.files.get(".sf/config.json"), "old");
});

test("force-* でなければ、何も消さずに 1", async () => {
    const t = fakeToolbox();
    t.files.set(".sf/config.json", "old");
    assert.equal(await runSwitchOrg([], t.box, { folderName: "home", relogin: async () => 0 }), 1);
    assert.equal(t.files.get(".sf/config.json"), "old");
});
