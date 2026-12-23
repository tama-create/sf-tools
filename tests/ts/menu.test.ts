// src/commands/menu.ts のテスト（画面の項目の表: JSON の形・順番・読み取りだけの印）
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands } from "../../src/commands/index.ts";
import { menuCommand, menuItems } from "../../src/commands/menu.ts";
import type { Command } from "../../src/core/shared/command.ts";
import { fakeToolbox } from "./fake-toolbox.ts";

const cmd = (name: string, menu?: Command["menu"], readOnly?: boolean): Command => ({
    name,
    summary: name,
    options: [],
    audience: "developer",
    users: ["human"],
    exitCodes: [],
    questions: [],
    ...(menu ? { menu } : {}),
    ...(readOnly ? { readOnly } : {}),
    run: async () => 0,
});

test("項目: menu を持つものだけを、order の順に。readOnly・confirm は未指定なら false", () => {
    const items = menuItems([
        cmd("b", { label: "B", order: 2, description: "bb", group: 1 }),
        cmd("none"),
        cmd("c", { label: "C", order: 3, description: "cc", group: 0, confirm: true }),
        cmd("a", { label: "A", order: 1, description: "aa", group: 0 }, true),
    ]);
    assert.deepEqual(items, [
        { name: "a", label: "A", description: "aa", order: 1, group: 0, readOnly: true, confirm: false, events: true },
        { name: "b", label: "B", description: "bb", order: 2, group: 1, readOnly: false, confirm: false, events: true },
        { name: "c", label: "C", description: "cc", order: 3, group: 0, readOnly: false, confirm: true, events: true },
    ]);
});

test("sft menu --json: 1 つの JSON（v: 1）を標準出力に出す。引数が違えば、エラー", async () => {
    const t = fakeToolbox();
    const menu = menuCommand(() => [cmd("a", { label: "A", order: 1, description: "aa", group: 0 })]);
    assert.equal(await menu.run(["--json"], t.box), 0);
    assert.deepEqual(JSON.parse(t.out.join("\n")), {
        v: 1,
        items: [
            {
                name: "a",
                label: "A",
                description: "aa",
                order: 1,
                group: 0,
                readOnly: false,
                confirm: false,
                events: true,
            },
        ],
    });
    assert.equal(await menu.run([], t.box), 1);
    assert.equal(await menu.run(["--json", "x"], t.box), 1);
    assert.match(t.err.join("\n"), /使い方: sft menu --json/);
});

test("本物の表: ランチャーの項目（Pull・Check・Dryrun・Deploy・Push & PR・SwitchOrg）が、同じ順で出る。menu と version は読み取りだけ", () => {
    const items = menuItems(commands);
    assert.deepEqual(
        items.map((i) => i.label),
        ["Pull", "Check", "Dryrun", "Deploy", "Push & PR", "SwitchOrg"],
    );
    for (const name of ["menu", "version"]) assert.equal(commands.find((c) => c.name === name)?.readOnly, true, name);
    // 読み取りだけの印を付けるのは、何も書かず・確認も取らないものだけ（毎日のコマンドには付けない）
    for (const c of commands.filter((c) => c.readOnly)) assert.deepEqual(c.questions, [], c.name);
});
