import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { matchGlobalSft, type SelfUpdateDeps } from "../../../src/core/shared/self-update.ts";
import { realToolbox } from "../../../src/io/toolbox.ts";
import { realUpdateCliDeps } from "../../../src/io/update-cli-deps.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

const ROOT = "/g/node_modules";
const PKG = `${ROOT}/@tama-create/sf-tools/package.json`;
const MARK = "/h/.sft-self-update-failed";

type W = { entry?: string; installed?: string | null; cache?: number; install?: number; env?: Record<string, string> };

function setup(w: W = {}, lock: "ok" | "busy" | "unwritable" = "ok", writable = true) {
    const respond = (c: Call) => {
        const a = c.args.join(" ");
        if (a === "root -g") return result({ stdout: `${ROOT}\n` });
        if (a.startsWith("cache add")) return result({ code: w.cache ?? 0 });
        if (a.startsWith("install -g")) {
            if ((w.install ?? 0) === 0)
                t.files.set(PKG, JSON.stringify({ version: /sf-tools@(\S+)/.exec(a)?.[1] ?? "" }));
            return result({ code: w.install ?? 0 });
        }
        return result({ code: 1 });
    };
    const t = fakeToolbox(respond, [], { SFT_ENTRY_VERSION: w.entry ?? "1.4.5", ...w.env });
    if (w.installed !== null) t.files.set(PKG, JSON.stringify({ version: w.installed ?? w.entry ?? "1.4.5" }));
    let released = 0;
    const deps: SelfUpdateDeps = {
        acquireLock: () => (lock === "busy" ? { kind: "busy", pid: "42" } : { kind: lock }),
        releaseLock: () => void released++,
        dirWritable: () => writable,
        home: "/h",
        failedMark: MARK,
    };
    const npm = () => t.calls.map((c) => c.args.join(" ")).filter((a) => a !== "root -g");
    return { t, deps, npm, released: () => released };
}

test("プロジェクトの版より古ければ、聞かずにそろえる。先に受け取ってから、ホームフォルダで入れ替える", async () => {
    const s = setup();
    await matchGlobalSft(s.t.box, s.deps, "1.5.0");
    assert.deepEqual(s.npm(), [
        "cache add @tama-create/sf-tools@1.5.0",
        "install -g @tama-create/sf-tools@1.5.0 --ignore-scripts --prefer-offline --no-audit --no-fund",
    ]);
    assert.ok(
        s.t.calls.every((c) => c.options?.cwd === "/h"),
        "プロジェクトの .npmrc を読まない",
    );
    assert.match(s.t.err.join("\n"), /1\.4\.5 → 1\.5\.0[\s\S]*\[SUCCESS\].*1\.5\.0 にしました/);
    assert.equal(s.released(), 1);
    assert.equal(s.t.prompts.length, 0);
});

test("入れ替えないとき: 同じ・新しい・試しの版・全体の sft から動いていない・Actions・AI・止める指定", async () => {
    const cases: [string, W, string][] = [
        ["同じ版", { entry: "1.5.0" }, "1.5.0"],
        ["全体のほうが新しい（古くしない）", { entry: "1.6.0" }, "1.5.0"],
        ["試しの版は入れない", {}, "1.5.0-dev.1"],
        ["ソースから動かした版", {}, "0.0.0-dev.0"],
        ["中の版を直接動かした（拡張機能など）", { entry: "" }, "1.5.0"],
        ["Actions", { env: { GITHUB_ACTIONS: "true" } }, "1.5.0"],
        ["AI 操作", { env: { SF_TOOLS_AI: "1" } }, "1.5.0"],
        ["止める指定", { env: { SFT_NO_SELF_UPDATE: "1" } }, "1.5.0"],
    ];
    for (const [name, w, version] of cases) {
        const s = setup(w);
        await matchGlobalSft(s.t.box, s.deps, version);
        assert.equal(s.t.calls.length, 0, name);
        assert.deepEqual(s.t.err, [], name);
    }
});

test("npm の全体の置き場所に sft がない・もう新しい・ほかが入れ替え中・ロックを書けないなら、何もしない", async () => {
    for (const s of [
        setup({ installed: null }),
        setup({ installed: "1.5.0" }),
        setup({}, "busy"),
        setup({}, "unwritable"),
    ]) {
        await matchGlobalSft(s.t.box, s.deps, "1.5.0");
        assert.deepEqual(s.npm(), []);
        assert.deepEqual(s.t.err, []);
    }
    // npm link で開発中のフォルダを指しているもの
    const linked = setup();
    linked.t.box.files.isLink = () => true;
    await matchGlobalSft(linked.t.box, linked.deps, "1.5.0");
    assert.deepEqual(linked.npm(), []);
});

test("入れられなくても止めずに、直し方を出す。同じ版は 1 日試さない。版が変われば試す", async () => {
    for (const [s, reason] of [
        [setup({ cache: 1 }), /受け取れませんでした/],
        [setup({ install: 1 }), /npm install -g が失敗/],
        [setup({}, "ok", false), /書き込めません/],
    ] as const) {
        await matchGlobalSft(s.t.box, s.deps, "1.5.0");
        const text = s.t.err.join("\n");
        assert.match(text, reason);
        assert.match(text, /続けられます/);
        assert.match(text, /npm install -g @tama-create\/sf-tools@1\.5\.0/);
        assert.equal(s.released(), 1);
        const before = s.t.calls.length;
        await matchGlobalSft(s.t.box, s.deps, "1.5.0");
        assert.equal(s.t.calls.length, before, "同じ版は、試し直さない");
        await matchGlobalSft(s.t.box, s.deps, "1.5.1");
        assert.ok(s.t.calls.length > before, "違う版は、試す");
    }
    // 受け取れないときは、入れ替えを始めない（今の sft を残す）
    const s = setup({ cache: 1 });
    await matchGlobalSft(s.t.box, s.deps, "1.5.0");
    assert.ok(!s.npm().some((a) => a.startsWith("install")));
});

// 実物の npm で、本当に入れ替わるか（3 つの OS の CI で動かす。手元では SFT_REAL_NPM=1）。置き場所は一時フォルダ（このパソコンの sft には触らない）
test(
    "実物の npm: 古い版を入れた置き場所が、新しい版に入れ替わる",
    { skip: process.env.CI === undefined && process.env.SFT_REAL_NPM !== "1", timeout: 300_000 },
    async () => {
        const prefix = mkdtempSync(join(tmpdir(), "sft-self-update-"));
        const old = { ...process.env };
        try {
            for (const k of Object.keys(process.env)) if (/^npm_/i.test(k)) delete process.env[k];
            process.env.npm_config_prefix = prefix;
            const real = realToolbox();
            const lines: string[] = [];
            const box = {
                ...real,
                env: (n: string) =>
                    n === "SFT_ENTRY_VERSION" ? "1.4.8" : n === "GITHUB_ACTIONS" ? undefined : real.env(n),
                output: { out: (l: string) => void lines.push(l), err: (l: string) => void lines.push(l) },
            };
            const first = await box.run(
                "npm",
                ["install", "-g", "@tama-create/sf-tools@1.4.8", "--ignore-scripts", "--no-audit", "--no-fund"],
                { cwd: tmpdir() },
            );
            assert.equal(first.code, 0, first.output);
            const root = (await box.run("npm", ["root", "-g"], { cwd: tmpdir() })).stdout.trim();
            const version = () =>
                (
                    JSON.parse(readFileSync(join(root, "@tama-create/sf-tools/package.json"), "utf8")) as {
                        version: string;
                    }
                ).version;
            assert.equal(version(), "1.4.8");
            await matchGlobalSft(
                box,
                {
                    acquireLock: () => ({ kind: "ok" }),
                    releaseLock: () => {},
                    dirWritable: realUpdateCliDeps(real).dirWritable,
                    home: tmpdir(),
                    failedMark: join(prefix, "failed"),
                },
                "1.4.9",
            );
            assert.equal(version(), "1.4.9", lines.join("\n"));
            assert.match(lines.join("\n"), /\[SUCCESS\]/);
        } finally {
            for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k];
            Object.assign(process.env, old);
            rmSync(prefix, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        }
    },
);
