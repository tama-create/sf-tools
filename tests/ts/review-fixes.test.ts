// 独立レビューで直した欠陥の、再発を防ぐテスト（どのファイルにも属さない小さなものをまとめる）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { validateCommentBody } from "../../src/core/ci/ci-validate-steps.ts";
import { claimCollector, releaseCollector } from "../../src/core/log/log-collector.ts";
import { capSummary, parseSummaryArgs, writeSummary } from "../../src/core/log/log-summarize.ts";
import { generateJwtCert, phaseInitialCommit } from "../../src/core/project/create-connect.ts";
import { assertOnlyGeneratedChanges } from "../../src/core/project/create-setup.ts";
import { linkedKeyPath } from "../../src/core/project/create-state.ts";
import { type EcaDeps, registerJwtSecretEca } from "../../src/core/project/eca.ts";
import { foreignHooksPath } from "../../src/core/project/hook-install.ts";
import { VerifyGh } from "../../src/core/project/verify-gh.ts";
import { createAsk, forgetSpentAnswers } from "../../src/core/shared/ai-answers.ts";
import { releaseBranchName } from "../../src/core/shared/branches.ts";
import { folderLock } from "../../src/io/log-deps.ts";
import { realToolbox } from "../../src/io/toolbox.ts";
import { ENV, makeCtx, REPO, stateText } from "./create-fixture.ts";
import { fakeToolbox, result } from "./fake-toolbox.ts";

test("branch_name.txt: release/ の下を指せない値は使わない", () => {
    assert.equal(releaseBranchName("feature/a\r\n"), "feature/a");
    for (const bad of ["", ".", "..", "../x", "a/../b", "/a", "a//b", "C:x", "a\\b", "feature/a\nfeature/b"])
        assert.equal(releaseBranchName(bad), null, bad);
});

test("AI の答えは、入力の部品が別でも、1 回の実行で 1 回だけ", async () => {
    forgetSpentAnswers();
    const env = { SF_TOOLS_AI: "1", SF_TOOLS_ANSWERS: "deploy.force=y" };
    const ask = () => createAsk(fakeToolbox(undefined, [], env).box, "deploy", async () => "no");
    assert.equal(await ask()("deploy.force", "?"), "yes");
    assert.equal(await ask()("deploy.force", "?"), "need");
    forgetSpentAnswers();
});

test("PR のコメント: ログの中の秘密を伏せ、``` があっても囲みが閉じない", () => {
    const token = `ghp_${"a".repeat(36)}`;
    const body = validateCommentBody({ head: "h", base: "b", sha: "s", exitCode: "1", log: `${token}\n\`\`\`` });
    assert.equal(body.includes(token), false);
    assert.match(body, /^````$/m);
});

test("書き込み: 途中のフォルダがリンクなら、その先に書かない・消さない", () => {
    const base = mkdtempSync(join(tmpdir(), "sft-link-"));
    const before = process.cwd();
    try {
        mkdirSync(join(base, "project"));
        mkdirSync(join(base, "outside"));
        writeFileSync(join(base, "outside", "keep.txt"), "keep");
        symlinkSync(join(base, "outside"), join(base, "project", "logs"), "junction");
        process.chdir(join(base, "project"));
        const { files } = realToolbox();
        assert.throws(() => files.writeText("logs/new.txt", "x"), /リンク/);
        assert.throws(() => files.makeDir("logs/sub"), /リンク/);
        assert.throws(() => files.removeFile("logs/keep.txt"), /リンク/);
        assert.equal(existsSync(join(base, "outside", "new.txt")), false);
        assert.equal(readFileSync(join(base, "outside", "keep.txt"), "utf8"), "keep");
    } finally {
        process.chdir(before);
        rmSync(base, { recursive: true, force: true });
    }
});

test("metasync の計画: 取得結果が .gitkeep だけのフォルダは、削除を保留する。status のない応答も保留する", async () => {
    const base = mkdtempSync(join(tmpdir(), "sft-plan-"));
    try {
        const dir = "force-app/main/default/classes";
        for (const side of ["repo", "fetched"]) mkdirSync(join(base, side, dir), { recursive: true });
        writeFileSync(join(base, "repo", "sfdx-project.json"), '{"packageDirectories":[{"path":"force-app"}]}');
        writeFileSync(join(base, "repo", dir, "A.cls"), "a");
        writeFileSync(join(base, "fetched", dir, ".gitkeep"), "");
        writeFileSync(join(base, "types.txt"), "ApexClass\n");
        writeFileSync(join(base, "recent.txt"), "");
        const plan = async (json: string) => {
            writeFileSync(join(base, "retrieve.json"), json);
            await promisify(execFile)(process.execPath, [
                fileURLToPath(new URL("../../lib/metasync.js", import.meta.url)),
                "plan",
                "--repo",
                join(base, "repo"),
                "--fetched",
                join(base, "fetched"),
                "--types-file",
                join(base, "types.txt"),
                "--dirs-table",
                fileURLToPath(new URL("../../config/metadata-dirs.txt", import.meta.url)),
                "--out",
                join(base, "plan.tsv"),
                "--recent-files",
                join(base, "recent.txt"),
                "--retrieve-json",
                join(base, "retrieve.json"),
            ]).catch((e: { code?: number; stderr?: string }) => {
                if (e.code !== 3) throw new Error(`${e.code}: ${e.stderr}`); // 削除の保留ありは、決まった終了コード
            });
            return readFileSync(join(base, "plan.tsv"), "utf8");
        };
        assert.match(await plan('{"status":0,"result":{}}'), /^H\t.*A\.cls\tS3/m);
        writeFileSync(join(base, "fetched", dir, "B.cls"), "b");
        assert.match(await plan('{"result":{}}'), /^H\t.*A\.cls/m);
        assert.match(await plan('{"status":0,"result":{"success":false}}'), /^H\t.*A\.cls/m);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test("ログの要約: 秘密を伏せ、長い行と多すぎる行は省く", async () => {
    const token = `ghp_${"a".repeat(36)}`;
    const t = fakeToolbox(() => result({ stdout: `# 要約\n${token}\n` }));
    await writeSummary(t.box, { apexlogJs: "apexlog.js" }, { max: 1, since: null, notes: [], advance: false });
    assert.equal((t.files.get("logs/apex/latest.md") ?? "").includes(token), false);
    const capped = capSummary(`${"x".repeat(1000)}\n${"y\n".repeat(600)}`);
    assert.ok(capped.split("\n").length <= 502);
    assert.ok((capped.split("\n")[0] ?? "").length < 700);
    assert.match(capped, /行は省略しました/);
});

test("project create: 作るもの以外の未コミットの変更があれば、止める（リリースのファイルは作るもの）", async () => {
    let status = "?? sf-tools/release/feat/README.md\0 M sfdx-project.json\0";
    const s = makeCtx({
        extra: (c) => (c.args.includes("--porcelain") ? result({ stdout: status }) : undefined),
    });
    await assertOnlyGeneratedChanges(s.ctx, REPO);
    status = "?? secret.txt\0";
    await assert.rejects(assertOnlyGeneratedChanges(s.ctx, REPO), /secret\.txt/);
});

test("project verify: 実行は、PR の先端のコミットで絞って待つ", async () => {
    const t = fakeToolbox((c) => result({ stdout: c.args[1] === "list" ? "7\n" : "completed\n" }));
    await new VerifyGh(t.box, "o/r", {
        findTries: 1,
        conclusionTries: 1,
        waitTries: 1,
        interval: 0,
    } as never).waitPrRun("wf-validate.yml", "b", 1, "abc123");
    assert.ok(t.calls.some((c) => c.args.join(" ").includes("--commit abc123")));
});

test("project create --only 8: コミット済みの変更だけでも、見せて確認し、No なら add も push もしない", async () => {
    const s = makeCtx(
        {
            extra: (c) =>
                c.args[0] === "log" ? result({ stdout: "abc123 手で足した変更\n secret.txt | 1 +\n" }) : undefined,
        },
        [],
        async () => "no",
    );
    s.ctx.tierResume = false;
    s.t.files.set(ENV, `${stateText}PAT_TOKEN_VALUE="x"\n`);
    await assert.rejects(phaseInitialCommit(s.ctx), /中断しました/);
    assert.match(s.t.err.join("\n"), /secret\.txt/);
    assert.equal(
        s.t.calls.some((c) => c.args.includes("add") || c.args.includes("push")),
        false,
    );
});

test("JWT の鍵の置き場所: 途中や鍵がリンクなら、知らせる", () => {
    const t = fakeToolbox();
    assert.equal(linkedKeyPath(t.box, "/h", "r"), null);
    t.box.files.isLink = (p) => p === "/h/.sf-jwt/r/server.key";
    assert.equal(linkedKeyPath(t.box, "/h", "r"), "/h/.sf-jwt/r/server.key");
});

test("ロック: 自分が取った内容でなければ、外さない", async () => {
    const base = mkdtempSync(join(tmpdir(), "sft-lock-"));
    try {
        const dir = join(base, "lock");
        const lock = folderLock();
        assert.equal(await lock.take(dir, 1), true);
        writeFileSync(join(dir, "pid"), `${process.pid} node 1\n`); // 別の取り直し
        lock.drop(dir);
        assert.equal(existsSync(dir), true);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test("ログの要約の上限: 600 行でも 500 行以内・1 行 600 文字以内。--since の大きすぎる値は断る", () => {
    const capped = capSummary(`${"x".repeat(1000)}\n${"y\n".repeat(600)}`);
    const lines = capped.replace(/\n$/, "").split("\n");
    assert.equal(lines.length, 500);
    assert.ok(lines.every((l) => l.length <= 600));
    assert.equal(typeof parseSummaryArgs(["--since", "9".repeat(20)]), "string");
});

test("ECA: 組織に同じアプリがなくても、反映の前に確認し、N なら deploy しない", async () => {
    const t = fakeToolbox(
        (c) => {
            const a = c.args.join(" ");
            if (a.startsWith("org display")) return result({ stdout: '{"result":{"username":"u@x"}}' });
            if (a.includes("FROM Organization"))
                return result({
                    stdout: '{"result":{"records":[{"Id":"00D000000000001","Name":"A","IsSandbox":true}]}}',
                });
            if (a.includes("FROM User")) return result({ stdout: '{"result":{"records":[{"Profile":{"Name":"P"}}]}}' });
            if (a.startsWith("org list metadata")) return result({ stdout: '{"result":[]}' });
            return result();
        },
        [],
        { SF_INIT_LOGIN_URL_PROD: "login" },
    );
    t.files.set("/k/server.crt", "-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n");
    const deps = { makeTempDir: () => "W", removeDir: () => {}, prompts: {} } as unknown as EcaDeps;
    let asked = 0;
    await assert.rejects(
        registerJwtSecretEca(
            t.box,
            deps,
            async () => {
                asked++;
                return "no";
            },
            {
                suffix: "PROD",
                alias: "main",
                tier: "main",
                label: "本番",
                repo: "acme/force-shop",
                keyFile: "/k/server.key",
                certFile: "/k/server.crt",
            },
        ),
        /中断しました/,
    );
    assert.equal(asked, 1);
    assert.equal(
        t.calls.some((c) => c.args[1] === "deploy"),
        false,
    );
});

test("JWT の鍵の作り直し: openssl の前に、出力先を消す（リンクの先に書かないため）", async () => {
    const t = fakeToolbox(() => result({ code: 1 }));
    const done: string[] = [];
    const remove = t.box.files.removeFile;
    t.box.files.removeFile = (p) => {
        done.push(`rm ${p}`);
        remove(p);
    };
    const run = t.box.run;
    t.box.run = async (command, args, options) => {
        done.push(args[0] as string);
        return run(command, args, options);
    };
    await assert.rejects(generateJwtCert(t.box, () => {}, "/d", "r"));
    assert.deepEqual(done.slice(0, 4), [
        "rm /d/server.key.tmp",
        "rm /d/server.key.new",
        "rm /d/server.crt.new",
        "genrsa",
    ]);
});

test("取得役: 合図の古い記録は引き継ぐ。止めの依頼で止まるときは stopped を書く。要らなくなったら取らない", async () => {
    const t = fakeToolbox();
    const now = Math.floor(t.box.clock.now().getTime() / 1000);
    t.files.set("logs/apex/.state", "ORG=dev\nUSER_ID=005000000000001\n");
    t.files.set("logs/apex/.collector", `PID=7\nSTARTED=${now - 9000}\nHEARTBEAT=${now - 9000}\nRUNTIME=node\n`);
    const deps = {
        lock: { take: async () => true, drop: () => {} },
        pid: 8,
        pidAlive: () => true,
    } as unknown as Parameters<typeof claimCollector>[1];
    assert.equal(typeof (await claimCollector(t.box, deps, () => false)), "string");
    const c = await claimCollector(t.box, deps);
    assert.ok(typeof c !== "string");
    c.quit = "停止の依頼で止まります";
    await releaseCollector(c);
    assert.match(t.files.get("logs/apex/.status") ?? "", /^STATE=stopped$/m);
});

test("core.hooksPath: git が .git/hooks を指すと解決するなら、問題にしない", async () => {
    const box = (used: string) =>
        fakeToolbox((c) => {
            if (c.args[0] === "config") return result({ stdout: "x/hooks\n" });
            if (c.args.includes("--git-path")) return result({ stdout: `${used}\n` });
            return result({ stdout: "/r/.git\n" });
        }).box;
    assert.equal(await foreignHooksPath(box("/r/.git/hooks")), "");
    assert.equal(await foreignHooksPath(box("/r/.husky")), "x/hooks");
});

test("書き込み: ~/.sf-jwt がリンクなら、その先に書かない", () => {
    const base = mkdtempSync(join(tmpdir(), "sft-home-"));
    const saved = [process.env.HOME, process.env.USERPROFILE];
    try {
        mkdirSync(join(base, "outside"));
        mkdirSync(join(base, "home"));
        symlinkSync(join(base, "outside"), join(base, "home", ".sf-jwt"), "junction");
        process.env.HOME = process.env.USERPROFILE = join(base, "home");
        assert.throws(() => realToolbox().files.makeDir(join(base, "home", ".sf-jwt", "r")), /リンク/);
    } finally {
        [process.env.HOME, process.env.USERPROFILE] = saved;
        for (const k of ["HOME", "USERPROFILE"]) if (process.env[k] === "undefined") delete process.env[k];
        rmSync(base, { recursive: true, force: true });
    }
});

test("typecheck: --list と一緒でも、知らない種類・空の --only は失敗にする", async () => {
    const script = fileURLToPath(new URL("../../lib/typecheck.js", import.meta.url));
    for (const only of ["Nope", ","])
        await assert.rejects(promisify(execFile)(process.execPath, [script, "--list", "--only", only]));
});

test("core.hooksPath: 空の値は問題にする。Windows のドライブのパスは、大文字小文字を区別しない", async () => {
    const box = (value: string, used: string) =>
        fakeToolbox((c) => {
            if (c.args.includes("core.ignorecase")) return result({ stdout: "true\n" });
            if (c.args[0] === "config") return result({ stdout: value });
            if (c.args.includes("--git-path")) return result({ stdout: `${used}\n` });
            return result({ stdout: "C:/r/.git\n" });
        }).box;
    assert.equal(await foreignHooksPath(box("\n", "/")), "（空の値）");
    assert.equal(await foreignHooksPath(box("x\n", "c:/R/.git/hooks")), "");
});

test("core.hooksPath: 前後の空白は値の一部。読めない設定は、問題にする", async () => {
    const box = (code: number, value: string) =>
        fakeToolbox((c) => {
            if (c.args[0] === "config") return result({ code, stdout: value });
            return result({ code: 1 });
        }).box;
    assert.equal(await foreignHooksPath(box(0, ".git/hooks \n")), '".git/hooks "');
    assert.match(await foreignHooksPath(box(3, "")), /読めません/);
    assert.equal(await foreignHooksPath(box(1, "")), "");
});

test("ロック: 持ち主のいないロックは回収して取る。回収中の印があるあいだは取らない（空回りしない）", async () => {
    const base = mkdtempSync(join(tmpdir(), "sft-lock-"));
    try {
        const dir = join(base, "lock");
        const stale = () => {
            mkdirSync(dir);
            writeFileSync(join(dir, "pid"), "999999999 node 1\n");
        };
        stale();
        const guard = `${dir}.reclaim.999999999-node-1`;
        writeFileSync(`${guard}.0`, String(process.pid)); // 生きているプロセスが回収中
        assert.equal(await folderLock().take(dir, 2), false);
        writeFileSync(`${guard}.0`, "999999998"); // 回収の途中で終わった: 次の番号の印で進む
        assert.equal(await folderLock().take(dir, 1), true);
        assert.equal(existsSync(`${guard}.0`) || existsSync(`${guard}.1`), false);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test("ログの要約の上限: ちょうど 500 行（末尾の改行つき）は、省かない", () => {
    const text = "y\n".repeat(500);
    assert.equal(capSummary(text), text);
});

test("core.hooksPath: git を起動できなければ問題にする。大文字小文字は core.ignorecase で決める", async () => {
    const box = (ignoreCase: string) =>
        fakeToolbox((c) => {
            if (c.args.includes("core.ignorecase"))
                return result({ stdout: c.args.includes("--bool") ? ignoreCase : "yes\n" });
            if (c.args[0] === "config") return result({ stdout: "x\n" });
            if (c.args.includes("--git-path")) return result({ stdout: "/r/.GIT/hooks\n" });
            return result({ stdout: "/r/.git\n" });
        }).box;
    assert.equal(await foreignHooksPath(box("true\n")), "");
    assert.equal(await foreignHooksPath(box("false\n")), "x");
    const broken = fakeToolbox(() => result()).box;
    broken.run = async () => {
        throw new Error("no git");
    };
    assert.match(await foreignHooksPath(broken), /読めません/);
});

test("package.xml の判定: 空白つき・複数の name・コメントの中の types は、読めないものとする", () => {
    const js = readFileSync(new URL("../../lib/metasync.js", import.meta.url), "utf8");
    const source = /function hasTypes[\s\S]*?\n}\n/.exec(js)?.[0] ?? "";
    const has = (xml: string) =>
        new Function("fs", `${source}; return hasTypes("p");`)({ readFileSync: () => `<Package>${xml}</Package>` });
    const types = (name: string) => `<types><members>a</members><name>${name}</name></types>`;
    assert.equal(has(types("Flow")), true);
    assert.equal(has(types(" Flow ")), false);
    assert.equal(has("<types><members>a</members><name>A</name><name>B</name></types>"), false);
    assert.equal(has("<types><members> a </members><name>A</name></types>"), false);
    assert.equal(has("<types><members></members><members>a</members><name>A</name></types>"), false);
    assert.equal(has("<types><members/><members>a</members><name>A</name></types>"), false);
    assert.equal(has('<types><members>a</members><name>A</name><name x="1"> </name></types>'), false);
    assert.equal(has(`<!--${types("Flow")}-->`), false);
});

test("ロック: 回収の印が 10 分より古ければ、PID が生きていても次の番号で回収する", async () => {
    const base = mkdtempSync(join(tmpdir(), "sft-lock-"));
    try {
        const dir = join(base, "lock");
        mkdirSync(dir);
        writeFileSync(join(dir, "pid"), "999999999 node 1\n");
        const guard = `${dir}.reclaim.999999999-node-1.0`;
        writeFileSync(guard, String(process.pid));
        const old = new Date(Date.now() - 11 * 60_000);
        utimesSync(guard, old, old);
        assert.equal(await folderLock().take(dir, 1), true);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});
