// sft の起動の前に、main の版が違えば取り込む（src/core/daily/work-branch-sync.ts）。git は本物（GitHub の代わりに、手元のリポジトリ）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
    appendFileSync,
    copyFileSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";
import { syncWorkBranch } from "../../../src/core/daily/work-branch-sync.ts";
import { PACKAGE_NAME } from "../../../src/core/shared/delegate.ts";
import { realToolbox } from "../../../src/io/toolbox.ts";
import { fakeToolbox } from "../fake-toolbox.ts";

const base = realpathSync.native(mkdtempSync(join(tmpdir(), "sft-work-sync-")));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const run = async (...args: string[]) => (await promisify(execFile)("git", args, { encoding: "utf8" })).stdout.trim();

const PIN = "sf-tools/package.json";
const pinned = (v: string) => JSON.stringify({ dependencies: { [PACKAGE_NAME]: v } });

// git の起動が遅い PC でも時間切れにならないように、もとになる 1 組だけを git で作り、テストごとにファイルを写す
const seed = join(base, "seed");
before(async () => {
    const remote = `${seed}-remote`;
    await run("init", "-q", "-b", "main", remote);
    const config = "[user]\n\tname = t\n\temail = t@example.com\n[core]\n\tautocrlf = false\n";
    appendFileSync(join(remote, ".git", "config"), config);
    mkdirSync(join(remote, "sf-tools"));
    for (const [f, text] of [
        [PIN, pinned("1.0.0")],
        ["a.txt", "1\n"],
        ["b.txt", "1\n"],
    ] as const)
        writeFileSync(join(remote, f), text);
    await run("-C", remote, "add", ".");
    await run("-C", remote, "commit", "-q", "-m", "x");
    await run("clone", "-q", "-c", "core.autocrlf=false", remote, seed);
    appendFileSync(join(seed, ".git", "config"), config);
});

/** フォルダのコピー。fs.cpSync は、Windows の日本語のパスで黙って失敗することがあるので使わない */
function copyFolder(from: string, to: string) {
    mkdirSync(to, { recursive: true });
    for (const item of readdirSync(from, { withFileTypes: true })) {
        if (item.isDirectory()) copyFolder(join(from, item.name), join(to, item.name));
        else copyFileSync(join(from, item.name), join(to, item.name));
    }
}

async function setup(name: string, branch = "JOB-1") {
    const remote = join(base, `${name}-remote`);
    const dir = join(base, name);
    copyFolder(`${seed}-remote`, remote);
    copyFolder(seed, dir);
    const save = (top: string, file: string, text: string) => writeFileSync(join(top, file), text);
    const commit = async (top: string, files: Record<string, string>) => {
        for (const [f, text] of Object.entries(files)) save(top, f, text);
        await run("-C", top, "commit", "-q", "-a", "-m", "x");
    };
    const version = (v: string) => ({ [PIN]: pinned(v) });
    await run("-C", dir, "remote", "set-url", "origin", remote);
    if (branch !== "main") await run("-C", dir, "checkout", "-q", "-b", branch);
    const fake = fakeToolbox();
    const box = { ...fake.box, run: realToolbox().run };
    return {
        dir,
        remote,
        upgrade: (v: string, more: Record<string, string> = {}) => commit(remote, { ...version(v), ...more }),
        main: (files: Record<string, string>) => commit(remote, files),
        work: (files: Record<string, string>) => commit(dir, files),
        edit: (file: string, text: string) => save(dir, file, text),
        read: (file: string) => readFileSync(join(dir, file), "utf8"),
        pinned: () => JSON.parse(readFileSync(join(dir, PIN), "utf8")).dependencies[PACKAGE_NAME] as string,
        head: () => run("-C", dir, "rev-parse", "HEAD"),
        status: () => run("-C", dir, "status", "--porcelain"),
        sync: async () => {
            fake.err.length = 0;
            await syncWorkBranch(box, dir);
            return fake.err.join("\n");
        },
    };
}

describe("起動の前に、main の版を取り込む", { concurrency: true }, () => {
    test("版が上がっていれば取り込む。2 回目は何もしない。戻したとき（rollback）も、そろう", async () => {
        const s = await setup("up");
        await s.work({ "b.txt": "work" });
        await s.upgrade("1.1.0");
        assert.match(await s.sync(), /^\[INFO\] main を取り込みました（SF-TOOLS 1\.0\.0 → 1\.1\.0）。$/);
        assert.equal(s.pinned(), "1.1.0");
        assert.equal(s.read("b.txt"), "work");
        assert.equal(await s.sync(), "");
        await s.upgrade("1.0.0");
        assert.match(await s.sync(), /1\.1\.0 → 1\.0\.0/);
        assert.equal(s.pinned(), "1.0.0");
    });

    test("版が同じなら、main が進んでいても取り込まない", async () => {
        const s = await setup("same");
        const before = await s.head();
        await s.main({ "a.txt": "2\n" });
        assert.equal(await s.sync(), "");
        assert.equal(await s.head(), before);
    });

    test("関係のない未コミットの変更は、残したまま取り込む", async () => {
        const s = await setup("dirty");
        s.edit("b.txt", "editing\n");
        await s.upgrade("1.1.0", { "a.txt": "2\n" });
        assert.match(await s.sync(), /^\[INFO\]/);
        assert.equal(s.pinned(), "1.1.0");
        assert.equal(s.read("b.txt"), "editing\n");
    });

    test("未コミットの変更と重なる・ぶつかるときは、何も変えずに知らせて続ける", async () => {
        const [over, clash] = await Promise.all([setup("overlap"), setup("clash")]);
        over.edit("a.txt", "editing\n");
        await clash.work({ "a.txt": "mine\n" });
        for (const [s, text, reason] of [
            [over, "editing\n", /重なっている/],
            [clash, "mine\n", /ぶつかっています/],
        ] as const) {
            await s.upgrade("1.1.0", { "a.txt": "2\n" });
            const [head, status] = [await s.head(), await s.status()];
            assert.match(await s.sync(), reason);
            assert.equal(s.read("a.txt"), text);
            assert.equal(s.pinned(), "1.0.0");
            assert.equal(await s.head(), head);
            assert.equal(await s.status(), status);
        }
    });

    test("main は早送り。staging・develop・通信できないときは、黙って何もしない", async () => {
        const [main, staging, develop, offline] = await Promise.all([
            setup("on-main", "main"),
            setup("on-staging", "staging"),
            setup("on-develop", "develop"),
            setup("offline"),
        ]);
        for (const s of [main, staging, develop, offline]) await s.upgrade("1.1.0");
        await run("-C", offline.dir, "remote", "set-url", "origin", join(base, "none"));
        assert.match(await main.sync(), /^\[INFO\]/);
        assert.equal(main.pinned(), "1.1.0");
        for (const s of [staging, develop, offline]) {
            assert.equal(await s.sync(), "");
            assert.equal(s.pinned(), "1.0.0");
        }
    });
});
