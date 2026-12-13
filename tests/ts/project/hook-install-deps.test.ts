// src/io/hook-install-deps.ts のテスト: フックに記録する node の場所（Homebrew の版つきの場所は、更新で消えるので、版を含まない場所に直す）
import assert from "node:assert/strict";
import { test } from "node:test";
import { stableNodePath } from "../../../src/io/hook-install-deps.ts";

const cellar = "/opt/homebrew/Cellar/node/25.1.0/bin/node";

test("node の場所: Homebrew の版つきの場所は、同じ実体なら、版を含まない場所に直す", () => {
    assert.equal(
        stableNodePath(cellar, (a, b) => a === "/opt/homebrew/bin/node" && b === cellar),
        "/opt/homebrew/bin/node",
    );
    assert.equal(
        stableNodePath("/usr/local/Cellar/node/25.1.0/bin/node", () => true),
        "/usr/local/bin/node",
        "Intel Mac の接頭辞",
    );
});

test("node の場所: 版を含まない場所がない・別の実体なら、そのまま。版を外せない場所（nvm・Windows）もそのまま", () => {
    assert.equal(
        stableNodePath(cellar, () => false),
        cellar,
    );
    // keg-only の版（node@22 など）は、接頭辞の bin/node に結ばれない（別の実体か、ない）ので、そのまま
    assert.equal(
        stableNodePath("/usr/local/Cellar/node@22/22.4.1/bin/node", () => false),
        "/usr/local/Cellar/node@22/22.4.1/bin/node",
    );
    for (const p of [
        "/Users/a/.nvm/versions/node/v24.0.0/bin/node",
        "C:\\Program Files\\nodejs\\node.exe",
        "/usr/bin/node",
    ]) {
        assert.equal(
            stableNodePath(p, () => true),
            p,
        );
    }
});
