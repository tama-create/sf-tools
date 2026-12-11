// src/commands/check.ts のテスト（sf-check.sh の引数の扱い）
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCommand } from "../../src/commands/check.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

test("引数なし: branch_name.txt がなければ、警告して成功（スキップ）", async () => {
    const t = fakeToolbox();
    assert.equal(await checkCommand.run([], t.box), 0);
    assert.match(t.err.join("\n"), /スキップしました/);
});

test("引数なし: branch_name.txt のブランチのターゲットファイルを確かめる", async () => {
    const t = fakeToolbox();
    t.files.set("sf-tools/release/branch_name.txt", "feat\r\n");
    t.files.set("sf-tools/release/feat/deploy-target.txt", "force-app/none.cls\n");
    t.files.set("sf-tools/release/feat/remove-target.txt", "");
    assert.equal(await checkCommand.run([], t.box), 1);
    assert.match([...t.out, ...t.err].join("\n"), /パスが存在しません/);
});

test("パスを渡す: 1 つ目が deploy・2 つ目が remove。-v は引数に数えない。不明なオプションは 1", async () => {
    const t = fakeToolbox();
    t.files.set("D", "# c\n");
    t.files.set("R", "# c\n");
    assert.equal(await checkCommand.run(["-v", "D", "R"], t.box), 0);
    assert.equal(await checkCommand.run(["--zzz"], fakeToolbox().box), 1);
});
