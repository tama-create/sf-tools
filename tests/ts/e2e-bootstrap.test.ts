// tests/e2e/bootstrap.ts のテスト（鍵一式の追記・組織の追加と取り直し・最初の登録。sf・gh は偽物で、組織の対応表で動かす）
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    addOrgs,
    type BootstrapCtx,
    createFixture,
    fixtureLine,
    loginViaBrowser,
    putFixture,
    refreshOrgs,
    refreshPat,
} from "../e2e/bootstrap.ts";
import { parseFixture } from "../e2e/guards.ts";
import { result } from "./fake-toolbox.ts";

const tok = (c: string): string => c.repeat(30);
const urlOf = (c: string): string => `force://PlatformCLI::${tok(c)}@${c}.my.salesforce.com`;
const ORG: Record<string, string> = {
    a: "00Dxx0000000000AAA",
    b: "00Dxx0000000000BBB",
    c: "00Dxx0000000000CCC",
    d: "00Dxx0000000000DDD",
};
const FILE = "F/fixture.env";

type World = {
    ctx: BootstrapCtx;
    files: Map<string, string>;
    log: string[];
    calls: string[];
    /** 残っているエイリアス（組織の ID を持つ） */
    aliases: Map<string, string>;
};

/**
 * 偽物の世界: 認証 URL の先頭の文字（a・b・c・d）で、組織が決まる。
 * 失効した URL（invalid）は、sfdx-url のログインに失敗する。ブラウザのログインは、webOrgs を順に使う。answers は、y/N の答え（順に）
 */
function world(
    opts: {
        webOrgs?: string[];
        invalid?: string[];
        answers?: boolean[];
        texts?: string[];
        secrets?: string[];
        ghLogin?: string;
    } = {},
): World {
    const files = new Map<string, string>();
    const log: string[] = [];
    const calls: string[] = [];
    const aliases = new Map<string, string>();
    const webOrgs = [...(opts.webOrgs ?? [])];
    const answers = [...(opts.answers ?? [])];
    const texts = [...(opts.texts ?? [])];
    const secrets = [...(opts.secrets ?? [])];
    let seq = 0;
    const ctx: BootstrapCtx = {
        run: async (command, args) => {
            calls.push(`${command} ${args.join(" ")}`);
            if (command === "gh") return result({ stdout: `${opts.ghLogin ?? "my-admin"}\n` });
            const a = args.join(" ");
            if (a.startsWith("org login web")) {
                const letter = webOrgs.shift();
                if (letter === undefined) return result({ code: 1, stderr: "browser failed" });
                aliases.set(args[args.indexOf("--alias") + 1] as string, letter);
                return result();
            }
            if (a.startsWith("org login sfdx-url")) {
                const url = files.get(args[args.indexOf("--sfdx-url-file") + 1] as string) ?? "";
                if ((opts.invalid ?? []).some((l) => url.includes(`@${l}.`)))
                    return result({ code: 1, stderr: "RefreshTokenAuthError" });
                aliases.set(args[args.indexOf("--alias") + 1] as string, /@([a-z])\./.exec(url)?.[1] ?? "?");
                return result();
            }
            if (a.startsWith("org auth show-sfdx-auth-url")) {
                const letter = aliases.get(args[args.indexOf("--target-org") + 1] as string);
                return letter === undefined
                    ? result({ code: 1 })
                    : result({ stdout: JSON.stringify({ result: { sfdxAuthUrl: urlOf(letter) } }) });
            }
            if (a.startsWith("org display")) {
                const letter = aliases.get(args[args.indexOf("--target-org") + 1] as string);
                return letter === undefined
                    ? result({ code: 1 })
                    : result({ stdout: JSON.stringify({ result: { id: ORG[letter] } }) });
            }
            if (a.startsWith("alias unset")) {
                aliases.delete(args[2] as string);
                return result();
            }
            return result({ code: 1, stderr: `unexpected: ${command} ${a}` });
        },
        env: {},
        sleep: async () => {},
        log: (level, text) => log.push(`${level} ${text}`),
        readFile: (p) => files.get(p) ?? null,
        writeFile: (p, t) => {
            files.set(p, t);
        },
        removeFile: (p) => {
            files.delete(p);
        },
        exists: (p) => files.has(p),
        makeTempFile: () => `T/e2e-sfdx-url.${String(seq++).padStart(6, "x")}`,
        askYn: async () => answers.shift() ?? false,
        readText: async (p) => {
            const t = texts.shift();
            if (t === undefined) throw new Error(`入力がありません: ${p}`);
            return t;
        },
        readSecret: async (p) => {
            const t = secrets.shift();
            if (t === undefined) throw new Error(`入力がありません: ${p}`);
            return t;
        },
        writeSecureFile: (p, t) => {
            files.set(p, t);
        },
    };
    return { ctx, files, log, calls, aliases };
}

const BASE = ["E2E_OWNER='my-org'", "E2E_GH_USER='my-admin'", `E2E_SFDX_AUTH_URL='${urlOf("a")}'`].join("\n");

test("鍵一式の 1 行: 単一引用符で囲む。使えない文字（単一引用符・改行）・不正な変数名は拒否", () => {
    assert.equal(fixtureLine("E2E_X", "v w"), "E2E_X='v w'");
    assert.throws(() => fixtureLine("E2E_X", "a'b"), /使えない文字/);
    assert.throws(() => fixtureLine("E2E_X", "a\nb"), /使えない文字/);
    assert.throws(() => fixtureLine("1X", "v"), /変数名が不正/);
});

test("鍵一式への追記: 同じ名前の行は置き換え、ほかは残す。読み取りで元の値に戻る", () => {
    const w = world();
    w.files.set(FILE, `${BASE}\nE2E_SFDX_AUTH_URL_STG='old'\n`);
    putFixture(w.ctx, FILE, "E2E_SFDX_AUTH_URL_STG", urlOf("b"));
    putFixture(w.ctx, FILE, "E2E_SFDX_AUTH_URL_DEV", urlOf("c"));
    const parsed = parseFixture(w.files.get(FILE) as string);
    assert.equal(parsed.E2E_OWNER, "my-org");
    assert.equal(parsed.E2E_SFDX_AUTH_URL, urlOf("a"));
    assert.equal(parsed.E2E_SFDX_AUTH_URL_STG, urlOf("b"));
    assert.equal(parsed.E2E_SFDX_AUTH_URL_DEV, urlOf("c"));
    assert.equal((w.files.get(FILE) as string).match(/E2E_SFDX_AUTH_URL_STG=/g)?.length, 1);
});

test("ブラウザでのログイン: 認証 URL と組織 ID を返し、仮のエイリアスは外す。失敗は例外で、認証 URL は画面・ログに出さない", async () => {
    const w = world({ webOrgs: ["b"] });
    const r = await loginViaBrowser(w.ctx, "alias-x", "staging 用の");
    assert.deepEqual(r, { url: urlOf("b"), orgId: ORG.b });
    assert.equal(w.aliases.size, 0);
    assert.ok(!w.log.join("\n").includes(tok("b")));
    assert.match(w.log.join("\n"), new RegExp(ORG.b as string));
    const w2 = world();
    await assert.rejects(loginViaBrowser(w2.ctx, "alias-x", ""), /ログインに失敗/);
});

test("組織の追加: 別々の組織なら、まとめて保存する。登録済みの組織との重複は、保存せずに例外", async () => {
    const w = world({ webOrgs: ["b", "c"], answers: [true, true] });
    w.files.set(FILE, BASE);
    const env = parseFixture(BASE);
    assert.equal(await addOrgs(w.ctx, FILE, env), 2);
    const parsed = parseFixture(w.files.get(FILE) as string);
    assert.equal(parsed.E2E_SFDX_AUTH_URL_STG, urlOf("b"));
    assert.equal(parsed.E2E_SFDX_AUTH_URL_DEV, urlOf("c"));
    assert.equal(w.files.size, 1, "一時ファイルは、残らない");

    // develop が main と同じ組織（a）: 例外・staging も保存しない
    const dup = world({ webOrgs: ["b", "a"], answers: [true, true] });
    dup.files.set(FILE, BASE);
    await assert.rejects(addOrgs(dup.ctx, FILE, env), /ほかの段階（main・staging）と同じ組織/);
    assert.equal(dup.files.get(FILE), BASE, "鍵一式は、更新されない");

    // 登録済みの staging が main と同じ組織
    const envDup = { ...env, E2E_SFDX_AUTH_URL_STG: urlOf("a") };
    await assert.rejects(addOrgs(world().ctx, FILE, envDup), /登録済みの staging が、main と同じ組織/);

    // 何も追加しない
    const none = world({ answers: [false, false] });
    none.files.set(FILE, BASE);
    assert.equal(await addOrgs(none.ctx, FILE, env), 0);
    assert.ok(none.log.some((l) => l.includes("何も追加しませんでした")));
});

test("組織の追加: main の認証 URL が使えなければ、例外（ブラウザは開かない）", async () => {
    const w = world({ invalid: ["a"] });
    await assert.rejects(addOrgs(w.ctx, FILE, parseFixture(BASE)), /main の組織へのログイン/);
    assert.ok(!w.calls.some((c) => c.includes("login web")));
});

test("認証 URL の取り直し: すべて有効なら、何も変えない（true）", async () => {
    const w = world();
    const text = `${BASE}\nE2E_SFDX_AUTH_URL_STG='${urlOf("b")}'\n`;
    w.files.set(FILE, text);
    assert.equal(await refreshOrgs(w.ctx, FILE, parseFixture(text)), true);
    assert.equal(w.files.get(FILE), text);
    assert.ok(!w.calls.some((c) => c.includes("login web")));
    assert.equal(w.aliases.size, 0, "確認用のエイリアスは、外す");
});

test("認証 URL の取り直し: 無効なものだけ、確認のうえ、ブラウザで取り直して保存する。断ると false で、そのまま", async () => {
    const text = `${BASE}\nE2E_SFDX_AUTH_URL_STG='${urlOf("b")}'\n`;
    const env = parseFixture(text);
    // staging（b）が失効。取り直すと、同じ組織の新しい URL（b2: ここでは、同じ組織を、別の URL で表せないため、d を使う）
    const w = world({ invalid: ["b"], answers: [true], webOrgs: ["d"] });
    w.files.set(FILE, text);
    assert.equal(await refreshOrgs(w.ctx, FILE, env), true);
    const parsed = parseFixture(w.files.get(FILE) as string);
    assert.equal(parsed.E2E_SFDX_AUTH_URL_STG, urlOf("d"));
    assert.equal(parsed.E2E_SFDX_AUTH_URL, urlOf("a"), "有効な main は、そのまま");

    const declined = world({ invalid: ["b"], answers: [false] });
    declined.files.set(FILE, text);
    assert.equal(await refreshOrgs(declined.ctx, FILE, env), false);
    assert.equal(declined.files.get(FILE), text);

    // 取り直した組織が、main と同じ組織（a）: 例外・保存しない
    const same = world({ invalid: ["b"], answers: [true], webOrgs: ["a"] });
    same.files.set(FILE, text);
    await assert.rejects(refreshOrgs(same.ctx, FILE, env), /main と同じ組織/);
    assert.equal(same.files.get(FILE), text);
});

test("認証 URL の取り直し: 有効なものどうしが同じ組織なら、鍵一式の誤りとして例外", async () => {
    const text = `${BASE}\nE2E_SFDX_AUTH_URL_STG='${urlOf("a")}'\n`;
    await assert.rejects(refreshOrgs(world().ctx, FILE, parseFixture(text)), /staging が、main と同じ組織/);
});

test("最初の登録: 入力を順に受け、保存する。保存した内容は、読み取りで元の値に戻る。ログに Token を出さない", async () => {
    const w = world({
        texts: ["my-org", "/c/home", "C0123456789"],
        secrets: ["ghp_secret", "xoxb-secret"],
        answers: [true],
        webOrgs: ["a"],
    });
    await createFixture(w.ctx, FILE);
    const parsed = parseFixture(w.files.get(FILE) as string);
    assert.deepEqual(
        { ...parsed },
        {
            E2E_OWNER: "my-org",
            E2E_GH_USER: "my-admin",
            E2E_HOME_ROOT: "/c/home",
            E2E_PAT_TOKEN: "ghp_secret",
            E2E_SLACK_BOT_TOKEN: "xoxb-secret",
            E2E_SLACK_CHANNEL_ID: "C0123456789",
            E2E_SFDX_AUTH_URL: urlOf("a"),
        },
    );
    const logs = w.log.join("\n");
    assert.ok(!logs.includes("ghp_secret") && !logs.includes("xoxb-secret") && !logs.includes(tok("a")));
});

test("最初の登録: gh のユーザーを使わないなら入力する。チャンネル ID の形式が違えば、入力し直す。root は /home で終わること。上書きは確認する", async () => {
    const w = world({
        texts: ["my-org", "other-user", "/c/home", "bad", "G0123456789"],
        secrets: ["p", "s"],
        answers: [false],
        webOrgs: ["a"],
    });
    await createFixture(w.ctx, FILE);
    const parsed = parseFixture(w.files.get(FILE) as string);
    assert.equal(parsed.E2E_GH_USER, "other-user");
    assert.equal(parsed.E2E_SLACK_CHANNEL_ID, "G0123456789");
    assert.ok(w.log.some((l) => l.includes("チャンネル ID の形式ではありません")));

    const badRoot = world({ texts: ["my-org", "/c/work"], answers: [true] });
    await assert.rejects(createFixture(badRoot.ctx, FILE), /\/home で終わる/);
    assert.equal(badRoot.files.size, 0, "何も保存しない");

    const exists = world({ answers: [false] });
    exists.files.set(FILE, "old");
    await assert.rejects(createFixture(exists.ctx, FILE), /中断しました/);
    assert.equal(exists.files.get(FILE), "old");
});

test("最初の登録: Token に使えない文字があれば、ブラウザのログインのあとでも、何も保存しない", async () => {
    const w = world({
        texts: ["my-org", "/c/home", "C0123456789"],
        secrets: ["bad'token", "s"],
        answers: [true],
        webOrgs: ["a"],
    });
    await assert.rejects(createFixture(w.ctx, FILE), /使えない文字/);
    assert.equal(w.files.size, 0);
});

function patWorld(opts: { login?: string; scopes?: string | null; code?: number; token?: string }) {
    const w = world({ secrets: [opts.token ?? "ghp_newtoken"] });
    const inner = w.ctx.run;
    w.ctx.run = async (command, args, options) => {
        if (command === "gh" && options?.env?.GH_TOKEN !== undefined) {
            w.calls.push(`gh-with-token ${args.join(" ")}`);
            if ((opts.code ?? 0) !== 0) return result({ code: 1 });
            if (args.includes("--jq")) return result({ stdout: `${opts.login ?? "my-admin"}\n` });
            const scopeLine = opts.scopes === null ? "" : `X-Oauth-Scopes: ${opts.scopes ?? "repo, workflow"}\r\n`;
            return result({ stdout: `HTTP/2.0 200 OK\r\n${scopeLine}\r\n{}` });
        }
        return inner(command, args, options);
    };
    w.files.set(FILE, `${BASE}\nE2E_PAT_TOKEN='ghp_old'\n`);
    return w;
}
const ENV_PAT = parseFixture(`${BASE}`);

test("Classic PAT の取り替え: 持ち主・Classic・repo と workflow の権限を確かめてから保存する。ログに値を出さない", async () => {
    const w = patWorld({});
    assert.equal(await refreshPat(w.ctx, FILE, ENV_PAT), "my-admin");
    assert.equal(parseFixture(w.files.get(FILE) as string).E2E_PAT_TOKEN, "ghp_newtoken");
    assert.equal(parseFixture(w.files.get(FILE) as string).E2E_OWNER, "my-org", "ほかの行は、そのまま");
    assert.ok(!w.log.join("\n").includes("ghp_newtoken"));
});

test("Classic PAT の取り替え: 使えない・別のユーザー・Classic でない・権限が足りない Token は、保存しない", async () => {
    const before = `${BASE}\nE2E_PAT_TOKEN='ghp_old'\n`;
    for (const [opts, re] of [
        [{ code: 1 }, /使えません/],
        [{ login: "someone" }, /someone のものです/],
        [{ scopes: null }, /Classic ではありません/],
        [{ scopes: "repo" }, /workflow の権限がありません/],
        [{ scopes: "workflow" }, /repo の権限がありません/],
    ] as const) {
        const w = patWorld(opts);
        await assert.rejects(refreshPat(w.ctx, FILE, ENV_PAT), re);
        assert.equal(w.files.get(FILE), before, "鍵一式は、変わらない");
    }
});
