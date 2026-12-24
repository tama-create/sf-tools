import assert from "node:assert/strict";
import { test } from "node:test";
import { runUpdateCli, sfInterruptedTraces } from "../../../src/core/shared/update-cli.ts";
import { type Call, fakeToolbox, result } from "../fake-toolbox.ts";

type W = {
    npmCur?: string;
    npmNew?: string;
    npmInstall?: { code: number; output?: string };
    sfLs?: string | null;
    sfNew?: string;
    sf?: boolean;
    /** npm に公開中の SF-TOOLS の版 */
    sftNew?: string;
    sftInstall?: number;
};

function respond(w: W) {
    return (c: Call) => {
        const a = `${c.command} ${c.args.join(" ")}`;
        if (a === "npm --version") return result({ stdout: `${w.npmCur ?? "10.0.0"}\n` });
        if (a === "npm view npm version") return result({ stdout: `${w.npmNew ?? w.npmCur ?? "10.0.0"}\n` });
        if (a === "npm install -g npm@latest")
            return result({ code: w.npmInstall?.code ?? 0, stdout: w.npmInstall?.output ?? "" });
        if (a === "npm root -g") return result({ stdout: "/g/lib/node_modules\n" });
        if (a === "npm ls -g @salesforce/cli --depth=0")
            return w.sfLs === null
                ? result({ code: 1 })
                : result({ stdout: `/g\n└── @salesforce/cli@${w.sfLs ?? "2.1.0"}\n` });
        if (a === "npm view @salesforce/cli version") return result({ stdout: `${w.sfNew ?? "2.1.0"}\n` });
        if (a === "npm view @tama-create/sf-tools version") return result({ stdout: `${w.sftNew ?? "1.4.9"}\n` });
        if (a.startsWith("npm install -g @tama-create/sf-tools@")) return result({ code: w.sftInstall ?? 0 });
        if (a === "sf --version") {
            if (w.sf === false) throw new Error("ENOENT");
            return result();
        }
        if (a === "node --version") return result({ stdout: "v18.0.0\n" });
        return result();
    };
}

function setup(w: W, lock: "ok" | "busy" | "unwritable" = "ok", platform = "linux") {
    const t = fakeToolbox(respond(w));
    let released = 0;
    const deps = {
        acquireLock: () => (lock === "busy" ? { kind: "busy" as const, pid: "42" } : { kind: lock }),
        releaseLock: () => void released++,
        dirWritable: () => true,
        sfBrokenMark: "/h/.sf-tools-sf-broken",
        home: "/h",
        platform,
    };
    return { t, deps, released: () => released };
}

const ran = (t: ReturnType<typeof fakeToolbox>, s: string) =>
    t.calls.some((c) => `${c.command} ${c.args.join(" ")}` === s);

test("最新なら何も入れ直さず、ロックを外す", async () => {
    const s = setup({});
    assert.equal(await runUpdateCli([], s.t.box, s.deps), 0);
    assert.equal(ran(s.t, "npm install -g npm@latest"), false);
    assert.equal(ran(s.t, "npm install -g @salesforce/cli@latest"), false);
    assert.equal(s.released(), 1);
    assert.match(s.t.err.join("\n"), /すべてのアップデートが完了しました/);
});

test("ほかが動いていれば何もしない", async () => {
    const s = setup({}, "busy");
    assert.equal(await runUpdateCli([], s.t.box, s.deps), 0);
    assert.equal(s.t.calls.length, 0);
    assert.equal(s.released(), 0);
});

test("版が違えば更新する。Not compatible は案内だけで失敗に数えない", async () => {
    const s = setup({
        npmCur: "10.0.0",
        npmNew: "11.0.0",
        npmInstall: { code: 1, output: "Not compatible with your version of node" },
        sfLs: "2.0.0",
        sfNew: "2.1.0",
    });
    await runUpdateCli([], s.t.box, s.deps);
    assert.equal(ran(s.t, "npm install -g @salesforce/cli@latest"), true);
    const text = s.t.err.join("\n");
    assert.match(text, /今の Node（v18\.0\.0）では入れられません/);
    assert.match(text, /すべてのアップデートが完了しました/);
});

test("npm の失敗は末尾を表示し、一覧する。npm 版でなければ sf update", async () => {
    const s = setup({
        npmCur: "10.0.0",
        npmNew: "11.0.0",
        npmInstall: { code: 1, output: "a\nb\nc\nd\ne\nf\n" },
        sfLs: null,
    });
    await runUpdateCli([], s.t.box, s.deps);
    const text = s.t.err.join("\n");
    assert.doesNotMatch(text, /\[WARNING\] {3}a$/m);
    assert.match(text, /\[WARNING\] {3}f/);
    assert.equal(ran(s.t, "sf update"), true);
    assert.match(text, /更新できなかったものがあります: npm/);
});

test("入れ替えが途中で切れた跡があれば、sf を更新せず、印に書く", async () => {
    const s = setup({ sfLs: "2.0.0", sfNew: "2.1.0" });
    s.t.files.set("/g/lib/node_modules/@salesforce/.cli-abc/x", "");
    s.t.files.set("/g/lib/node_modules/@salesforce/cli/package.json", "{}");
    assert.deepEqual(sfInterruptedTraces(s.t.box, "/g/lib/node_modules"), [
        "/g/lib/node_modules/@salesforce/.cli-abc",
        "/g/lib/node_modules/@salesforce/cli",
    ]);
    await runUpdateCli([], s.t.box, s.deps);
    assert.equal(ran(s.t, "npm install -g @salesforce/cli@latest"), false);
    assert.match(s.t.files.get("/h/.sf-tools-sf-broken") ?? "", /\.cli-abc/);
    assert.match(s.t.err.join("\n"), /更新できなかったものがあります: Salesforce CLI/);
});

test("跡がなければ印を消す。Windows では Git を更新する", async () => {
    const s = setup({}, "ok", "win32");
    s.t.files.set("/h/.sf-tools-sf-broken", "old\n");
    await runUpdateCli([], s.t.box, s.deps);
    assert.equal(s.t.files.has("/h/.sf-tools-sf-broken"), false);
    assert.equal(ran(s.t, "git update-git-for-windows --yes"), true);
});

test("不明なオプションは 1", async () => {
    const s = setup({});
    assert.equal(await runUpdateCli(["--x"], s.t.box, s.deps), 1);
});

const SFT_PKG = "/g/lib/node_modules/@tama-create/sf-tools/package.json";

test("SF-TOOLS: 公開中の安定版より古ければ入れ替える。同じ・新しい・npm で入れていないなら、そのまま", async () => {
    const old = setup({ sftNew: "1.5.0" });
    old.t.files.set(SFT_PKG, JSON.stringify({ version: "1.4.9" }));
    await runUpdateCli([], old.t.box, old.deps);
    const calls = old.t.calls.map((c) => c.args.join(" "));
    assert.ok(calls.includes("cache add @tama-create/sf-tools@1.5.0"));
    assert.ok(calls.some((a) => a.startsWith("install -g @tama-create/sf-tools@1.5.0 --ignore-scripts")));
    for (const version of ["1.5.0", "1.6.0-dev.1", null]) {
        const s = setup({ sftNew: "1.5.0" });
        if (version !== null) s.t.files.set(SFT_PKG, JSON.stringify({ version }));
        await runUpdateCli([], s.t.box, s.deps);
        assert.ok(!s.t.calls.some((c) => c.args.join(" ").startsWith("install -g @tama-create")), String(version));
        assert.match(s.t.err.join("\n"), /すべてのアップデートが完了しました/);
    }
});

test("SF-TOOLS: 入れ替えに失敗しても続け、一覧に出す", async () => {
    const s = setup({ sftNew: "1.5.0", sftInstall: 1 }, "ok", "win32");
    s.t.files.set(SFT_PKG, JSON.stringify({ version: "1.4.9" }));
    assert.equal(await runUpdateCli([], s.t.box, s.deps), 0);
    assert.ok(ran(s.t, "git update-git-for-windows --yes"), "続きの Git も動かす");
    assert.match(s.t.err.join("\n"), /更新できなかったものがあります: SF-TOOLS/);
});
