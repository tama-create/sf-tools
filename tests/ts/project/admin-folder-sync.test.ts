// 管理者用のフォルダを、最新の main にそろえる（src/core/project/admin-folder-sync.ts）。git は本物（GitHub の代わりに、手元のリポジトリ）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { promisify } from "node:util";
import { syncAdminFolder } from "../../../src/core/project/admin-folder-sync.ts";
import { isWorktreeTop } from "../../../src/core/shared/origin.ts";
import { realToolbox } from "../../../src/io/toolbox.ts";
import { fakeToolbox } from "../fake-toolbox.ts";

const base = realpathSync.native(mkdtempSync(join(tmpdir(), "sft-sync-")));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

// git が遅いので、3 つのテストを同時に動かす（そのため、同期の起動は使わない）
const run = async (...args: string[]) => (await promisify(execFile)("git", args, { encoding: "utf8" })).stdout.trim();
const git = (dir: string, ...args: string[]) =>
    run("-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args);

/** GitHub の代わりのリポジトリ（main は版 1。remoteAdmin なら admin も）と、そのクローン。advance で、main を次の版にする */
async function setup(name: string, { remoteAdmin = true } = {}) {
    const remote = join(base, `${name}-remote`);
    const dir = join(base, name);
    await run("init", "-q", "-b", "main", remote);
    const commit = async (version: string) => {
        writeFileSync(join(remote, "version.txt"), version);
        await git(remote, "add", ".");
        await git(remote, "commit", "-q", "-m", version);
    };
    await commit("1");
    if (remoteAdmin) await git(remote, "branch", "admin");
    await run("clone", "-q", remote, dir);
    const fake = fakeToolbox();
    const box = { ...fake.box, run: realToolbox().run };
    return {
        dir,
        remote,
        advance: commit,
        sync: async (fresh = false) => {
            fake.err.length = 0;
            await syncAdminFolder(box, dir, fresh);
            return fake.err.join("\n");
        },
        now: async () =>
            `${await git(dir, "branch", "--show-current")} ${readFileSync(join(dir, "version.txt"), "utf8")}`,
    };
}

describe("管理者用のフォルダをそろえる", { concurrency: true }, () => {
    test("main のまま残っていたら、admin に切り替えて、最新の main を取り込む。そのあとは、取り込むだけ（変わらなければ、黙っている）", async () => {
        const s = await setup("a");
        await s.advance("2");
        assert.match(await s.sync(), /^\[INFO\] 管理者用のフォルダに、最新の main を取り込みました。$/);
        assert.equal(await s.now(), "admin 2");
        assert.equal(await s.sync(), "");
        await s.advance("3");
        assert.match(await s.sync(), /^\[INFO\]/);
        assert.equal(await s.now(), "admin 3");
    });

    test("作った直後（fresh）は、取得せずに、admin に切り替えて main を取り込む。GitHub に admin がなければ、main のまま", async () => {
        const s = await setup("b");
        await s.advance("2");
        assert.equal(await s.sync(true), "");
        assert.equal(await s.now(), "admin 1");
        const none = await setup("c", { remoteAdmin: false });
        await none.advance("2");
        await none.sync();
        assert.equal(await none.now(), "main 2");
        // admin がなくても、ほかのブランチ・ブランチの外なら、触らずに、毎回知らせる
        await git(none.dir, "checkout", "-q", "-b", "system-x");
        for (const fresh of [false, true])
            assert.match(await none.sync(fresh), /main ブランチではありません（今: system-x）.*git checkout main/);
        await git(none.dir, "checkout", "-q", "--detach");
        assert.match(await none.sync(), /main ブランチではありません（今: ブランチの外）/);
        await assert.rejects(git(none.dir, "rev-parse", "--verify", "--quiet", "refs/heads/admin"));
    });

    test("壊れた .git（空のフォルダ）だと、git は、上のフォルダのリポジトリを答える。それを、一番上ではないと見分ける", async () => {
        const outer = join(base, "outer");
        const inner = join(outer, "force-a");
        await run("init", "-q", outer);
        mkdirSync(join(inner, ".git"), { recursive: true });
        const box = realToolbox();
        assert.deepEqual(
            [await isWorktreeTop(box, outer), await isWorktreeTop(box, inner), await isWorktreeTop(box, base)],
            [true, false, false],
        );
    });

    test("できないときは、理由と直し方を毎回出し、中身には触らない。直したら、次の実行でそろう", async () => {
        const s = await setup("d");
        await s.advance("2");
        // 編集中
        writeFileSync(join(s.dir, "version.txt"), "編集中");
        for (let i = 0; i < 2; i++)
            assert.match(
                await s.sync(),
                /\[WARNING\] .*コミットしていない変更があるため.*直し方: .*git checkout admin/,
            );
        assert.equal(await s.now(), "main 編集中");
        await git(s.dir, "checkout", "-q", "--", "version.txt");
        // 作業の途中のブランチ
        await git(s.dir, "checkout", "-q", "-b", "system-x");
        assert.match(await s.sync(), /admin ブランチではありません（今: system-x）/);
        assert.equal(await s.now(), "system-x 1");
        // admin に、main にないコミットがある
        await git(s.dir, "checkout", "-q", "admin");
        await git(s.dir, "commit", "-q", "--allow-empty", "-m", "手元だけ");
        assert.match(await s.sync(), /main を取り込めませんでした.*直し方: .*git merge origin\/main/);
        assert.equal(await s.now(), "admin 1");
        await git(s.dir, "reset", "-q", "--hard", "HEAD~1");
        await s.sync();
        assert.equal(await s.now(), "admin 2");
        // GitHub につながらない
        await git(s.dir, "remote", "set-url", "origin", join(base, "ない"));
        assert.match(await s.sync(), /取得できませんでした.*直し方: .*git fetch origin/);
        assert.equal(await s.now(), "admin 2");
    });
});
