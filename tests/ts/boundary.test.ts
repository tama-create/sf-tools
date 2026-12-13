// 静的な検査（doc/design/architecture.md 3.3・3.4・8 章）
//   - src/core/ は、Node 専用の機能や外のパッケージを読み込まない（Cloudflare でも動かせるようにする）
//   - 外のコマンドの起動（node:child_process）は、src/io/ の中だけ（検査の範囲は src/ だけ。vscode/ の拡張機能は別のパッケージで、対象外）
//   - 同期の起動を使わない
//   - 画面（process.stdout・process.stderr・console）へ直接書くのは、io・launch.ts・端末のランチャーだけ
//   - fs.cpSync（と fs.cp）を使わない
//   - 雛形・本体に、npx sft を書かない
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../../src", import.meta.url));
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .map((f) => ({ path: f.replaceAll("\\", "/"), text: readFileSync(join(src, f), "utf8") }));

/** 読み込み（import・export from・import()・require()）の指定を集める */
const specifiers = (text: string) =>
    [...text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g)].map(
        (m) => m[1] ?? "",
    );

test("検査の対象のファイルがある", () => {
    assert.ok(files.some((f) => f.path.startsWith("core/")));
    assert.ok(files.some((f) => specifiers(f.text).length > 0));
});

test("src/core/ は、src/core/ の中だけを読み込む", () => {
    for (const f of files.filter((f) => f.path.startsWith("core/"))) {
        // 相対の指定だけを許し、行き先が src/core/（分類のフォルダをまたぐのは可）の外に出るものは禁止する
        const bad = specifiers(f.text).filter(
            (s) => !s.startsWith(".") || !posix.normalize(posix.join(posix.dirname(f.path), s)).startsWith("core/"),
        );
        assert.deepEqual(bad, [], f.path);
    }
});

/** core のフォルダの層（下から上へ）。上の層は下の層を読んでよく、下の層は上の層を読まない */
const LAYERS = ["shared", "log", "project", "daily", "ci"];

test("core のフォルダ間の依存は、一方向（shared < log < project < daily < ci）。循環させない", () => {
    const bad: string[] = [];
    for (const f of files.filter((f) => f.path.startsWith("core/"))) {
        const own = LAYERS.indexOf(f.path.split("/")[1] ?? "");
        assert.ok(own >= 0, `${f.path}: core の直下に、層のないフォルダがあります`);
        for (const s of specifiers(f.text).filter((s) => s.startsWith("."))) {
            const target = posix.normalize(posix.join(posix.dirname(f.path), s)).split("/")[1] ?? "";
            if (LAYERS.indexOf(target) > own) bad.push(`${f.path} → ${s}`);
        }
    }
    assert.deepEqual(bad, []);
});

test("同期の起動は使わない（Ctrl+C やキーの読み取りを止めないため: 6.3）", () => {
    for (const f of files) assert.doesNotMatch(f.text, /\b(execSync|execFileSync|spawnSync)\b/, f.path);
});

test("画面（process.stdout・process.stderr・console）へ直接書くのは、src/io/・launch.ts・端末のランチャーだけ（--events の箱で、画面に直接書かないため）", () => {
    // 端末のランチャーは、--events では拒否される（人が端末で使うもの）。ほかのコマンドは、道具の箱（box.output）を通す
    const allowed = (path: string) =>
        path.startsWith("io/") || path === "launch.ts" || path === "commands/launcher.ts" || path === "ui/launcher.ts";
    for (const f of files.filter((f) => !allowed(f.path))) {
        assert.doesNotMatch(f.text, /\bprocess\s*\.\s*(stdout|stderr)\b|\bconsole\s*\./, f.path);
    }
});

test("雛形・本体に、npx sft を書かない（npm の sft は別人のパッケージ: 3.1）", () => {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const targets = ["templates", "src"].flatMap((dir) =>
        readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
            .filter((e) => e.isFile())
            .map((e) => join(e.parentPath, e.name)),
    );
    targets.push(join(root, "bin", "sft.js"));
    assert.ok(targets.length > 10);
    for (const file of targets) assert.doesNotMatch(readFileSync(file, "utf8"), /\bnpx\s+(--?\S+\s+)*sft\b/, file);
});

test("fs.cpSync は使わない（Windows の日本語のパスで、黙ってコピーしない: 15 章の 12）", () => {
    // コメントに名前を書くことはあるので、呼び出し・読み込みの形だけを見る
    const uses = /\bcpSync\s*\(|\bfs\.cp\s*\(|\{[^}]*\bcp(Sync)?\b[^}]*\}\s*from\s*["']node:fs/;
    for (const f of files) assert.doesNotMatch(f.text, uses, f.path);
});

test("child_process を読み込むのは、src/io/ だけ", () => {
    for (const f of files.filter((f) => !f.path.startsWith("io/"))) {
        const bad = specifiers(f.text).filter((s) => s.replace(/^node:/, "") === "child_process");
        assert.deepEqual(bad, [], f.path);
    }
});
