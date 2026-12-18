import assert from "node:assert/strict";
import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { linkSharedTools, prepareSharedTools, type SharedToolsPaths, toolsKey } from "../../src/io/shared-tools.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

const PKG = JSON.stringify({ name: "app", devDependencies: { eslint: "^9", prettier: "^3" } });

function world(npmCode = 0) {
    const dir = mkdtempSync(join(tmpdir(), "sft-tools-"));
    const paths: SharedToolsPaths = { root: join(dir, "tools"), template: join(dir, "template.json"), nodeMajor: "24" };
    writeFileSync(paths.template, PKG);
    const installs: string[] = [];
    const t = fakeToolbox((c: Call) => {
        assert.equal(c.command, "npm");
        const cwd = c.options?.cwd ?? "";
        installs.push(cwd);
        if (npmCode !== 0) return result({ code: npmCode });
        for (const p of ["eslint", "@scope/plugin", ".bin"]) {
            mkdirSync(join(cwd, "node_modules", p), { recursive: true });
            writeFileSync(join(cwd, "node_modules", p, "index.js"), p);
        }
        writeFileSync(join(cwd, "node_modules", ".package-lock.json"), "{}");
        writeFileSync(join(cwd, "package-lock.json"), "{}");
        return result({});
    });
    const project = (name: string, pkg = PKG) => {
        const p = join(dir, name);
        mkdirSync(p);
        writeFileSync(join(p, "package.json"), pkg);
        return p;
    };
    return { dir, paths, t, installs, project, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("鍵: 依存が同じなら、書いた順や名前が違っても同じ。依存か Node が違えば別", () => {
    const a = toolsKey(PKG, "24");
    assert.equal(a, toolsKey(JSON.stringify({ name: "x", devDependencies: { prettier: "^3", eslint: "^9" } }), "24"));
    assert.notEqual(a, toolsKey(JSON.stringify({ devDependencies: { eslint: "^8", prettier: "^3" } }), "24"));
    assert.notEqual(a, toolsKey(PKG, "26"));
    assert.equal(toolsKey("{", "24"), null);
});

test("2 つ目のジョブからは、npm を動かさずにつなぐ。node_modules とスコープは本物のフォルダで、中身がリンク", async () => {
    const w = world();
    try {
        const one = w.project("job1");
        const two = w.project("job2");
        assert.equal(await linkSharedTools(w.t.box, w.paths, one), true);
        assert.equal(await linkSharedTools(w.t.box, w.paths, two), true);
        assert.equal(w.installs.length, 1);
        const nm = join(two, "node_modules");
        assert.ok(lstatSync(nm).isDirectory());
        assert.ok(lstatSync(join(nm, "@scope")).isDirectory());
        assert.ok(lstatSync(join(nm, "eslint")).isSymbolicLink());
        assert.ok(lstatSync(join(nm, "@scope", "plugin")).isSymbolicLink());
        assert.ok(lstatSync(join(nm, ".bin")).isDirectory());
        assert.equal(readFileSync(join(nm, "@scope", "plugin", "index.js"), "utf8"), "@scope/plugin");
        // doctor が、次に npm install しない（node_modules 側の記録のほうが新しい）
        assert.ok(statSync(join(nm, ".package-lock.json")).mtimeMs >= statSync(join(two, "package-lock.json")).mtimeMs);
    } finally {
        w.done();
    }
});

test("プロジェクトの node_modules を丸ごと消しても、共有の中身は残る", async () => {
    const w = world();
    try {
        const one = w.project("job1");
        assert.equal(await linkSharedTools(w.t.box, w.paths, one), true);
        rmSync(join(one, "node_modules"), { recursive: true, force: true });
        const shared = join(w.paths.root, toolsKey(PKG, "24") ?? "", "node_modules");
        assert.deepEqual(readdirSync(shared).sort(), [".bin", ".package-lock.json", "@scope", "eslint"]);
        assert.ok(existsSync(join(shared, "eslint", "index.js")));
    } finally {
        w.done();
    }
});

test("つながない: 依存が雛形と違う・node_modules がある・package-lock.json がある・package.json がない", async () => {
    const w = world();
    try {
        const other = w.project("other", JSON.stringify({ devDependencies: { eslint: "^8" } }));
        assert.equal(await linkSharedTools(w.t.box, w.paths, other), false);
        const has = w.project("has");
        mkdirSync(join(has, "node_modules"));
        assert.equal(await linkSharedTools(w.t.box, w.paths, has), false);
        const locked = w.project("locked");
        writeFileSync(join(locked, "package-lock.json"), "mine");
        assert.equal(await linkSharedTools(w.t.box, w.paths, locked), false);
        assert.equal(readFileSync(join(locked, "package-lock.json"), "utf8"), "mine");
        assert.equal(await linkSharedTools(w.t.box, w.paths, join(w.dir, "none")), false);
        assert.equal(w.installs.length, 0);
    } finally {
        w.done();
    }
});

test("npm が失敗したら、つながず、プロジェクトに何も残さない。次の回に、入れ直す", async () => {
    const w = world(1);
    try {
        const one = w.project("job1");
        assert.equal(await linkSharedTools(w.t.box, w.paths, one), false);
        assert.ok(!existsSync(join(one, "node_modules")));
        assert.ok(!existsSync(join(one, "package-lock.json")));
        assert.equal(await prepareSharedTools(w.t.box, w.paths), null);
        assert.equal(w.installs.length, 2);
    } finally {
        w.done();
    }
});
