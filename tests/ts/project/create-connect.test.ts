import assert from "node:assert/strict";
import { test } from "node:test";
import {
    phaseInitialCommit,
    phasePatToken,
    phaseRepoRules,
    phaseSfAuth,
    phaseSlack,
    rulesetBody,
    verifyPat,
} from "../../../src/core/project/create-connect.ts";
import { parseKv } from "../../../src/core/project/create-state.ts";
import { ADMIN, ENV, makeCtx, REPO, stateText } from "../create-fixture.ts";
import { type Call, result } from "../fake-toolbox.ts";

const TOKEN = "ghp_SECRETTOKEN";
const PROGRESS = `${ADMIN}/.sf-init-shop.progress`;

function ghPat(scopes: string, admin = "true") {
    return (c: Call) => {
        if (c.command !== "gh") return undefined;
        const a = c.args.join(" ");
        if (a === "api user --jq .login") return result({ stdout: c.options?.env?.GH_TOKEN === TOKEN ? "acme\n" : "" });
        if (a === "api user --include")
            return result({ stdout: scopes === "" ? "HTTP/2 200\r\n" : `HTTP/2 200\r\nX-OAuth-Scopes: ${scopes}\r\n` });
        if (a === "api repos/acme/force-shop --jq .permissions.admin") return result({ stdout: `${admin}\n` });
        return undefined;
    };
}

/** 偽物の openssl はファイルを作らないので、genrsa と req の出力（-out）を、代わりに置く */
function fakeOpenssl(s: ReturnType<typeof makeCtx>, keyText = "NEWKEY") {
    const run = s.t.box.run;
    s.t.box.run = async (command, args, options) => {
        const r = await run(command, args, options);
        if (command === "openssl" && r.code === 0 && (args[0] === "genrsa" || args[0] === "req"))
            s.t.files.set(args[args.indexOf("-out") + 1] as string, args[0] === "genrsa" ? keyText : "CERT");
        return r;
    };
}

test("verifyPat: Classic・repo と workflow・リポジトリの管理者を確かめる", async () => {
    const check = async (scopes: string, admin = "true", token = TOKEN) => {
        const s = makeCtx({ extra: ghPat(scopes, admin) });
        return [await verifyPat(s.ctx.admin, token, "acme/force-shop", "shop"), s.t.err.join("\n")] as const;
    };
    assert.equal((await check("repo, workflow, gist"))[0], true);
    assert.match((await check(""))[1], /Classic/);
    assert.match((await check("repo"))[1], /「workflow」の権限/);
    assert.match((await check("repo, workflow", "false"))[1], /管理者ではありません/);
    assert.match((await check("repo, workflow", "true", "bad"))[1], /確認できませんでした/);
});

test("Phase 6: 3 回まで貼り直させ、Token は標準入力で登録して、状態ファイルに残す（画面には出さない）", async () => {
    const s = makeCtx({ extra: ghPat("repo, workflow") });
    s.t.files.set(ENV, stateText);
    const secrets = ["bad", TOKEN];
    s.ctx.deps.prompts.secret = async () => secrets.shift() ?? "quit";
    await phasePatToken(s.ctx);
    const set = s.t.calls.find((c) => c.args.join(" ") === "secret set PAT_TOKEN -R acme/force-shop");
    assert.equal(set?.options?.input, TOKEN);
    assert.equal(parseKv(s.t.files.get(ENV) ?? "").PAT_TOKEN_VALUE, TOKEN);
    assert.ok(!s.t.err.join("\n").includes(TOKEN));
    const f = makeCtx({ extra: ghPat("repo, workflow") });
    f.t.files.set(ENV, stateText);
    f.ctx.deps.prompts.secret = async () => "bad";
    await assert.rejects(phasePatToken(f.ctx), /3 回失敗/);
});

test("Phase 7: xoxb- の Token と、C / G で始まるチャンネル ID だけを受け付ける", async () => {
    const s = makeCtx({});
    s.t.files.set(ENV, stateText);
    const secrets = ["nope", "xoxb-123-abc"];
    const texts = ["D0123456789", "C0123456789"];
    s.ctx.deps.prompts.secret = async () => secrets.shift() ?? "quit";
    s.ctx.deps.prompts.text = async () => texts.shift() ?? "quit";
    await phaseSlack(s.ctx);
    assert.equal(
        s.t.calls.find((c) => c.args[1] === "set" && c.args[2] === "SLACK_BOT_TOKEN")?.options?.input,
        "xoxb-123-abc",
    );
    assert.equal(s.t.calls.find((c) => c.args[2] === "SLACK_CHANNEL_ID")?.options?.input, "C0123456789");
    assert.match(s.t.err.join("\n"), /D0123456789」はチャンネル ID の形式ではありません/);
    assert.match(s.t.err.join("\n"), /\/invite @sf-notify-shop/);
    const q = makeCtx({});
    q.t.files.set(ENV, stateText);
    q.ctx.deps.prompts.enter = async () => false;
    await assert.rejects(phaseSlack(q.ctx), /中断/);
});

test("Phase 8: コミットし、PAT を環境変数で渡して push し、ないブランチを作り、Token の行を消す", async () => {
    const s = makeCtx({
        extra: (c) => {
            const a = c.args.join(" ");
            if (a === "diff --cached --quiet") return result({ code: 1 });
            if (a.includes("ls-remote --exit-code --heads origin staging")) return result();
            if (a.includes("ls-remote --exit-code --heads origin develop")) return result({ code: 2 });
            return undefined;
        },
    });
    s.t.files.set(ENV, `${stateText}PAT_TOKEN_VALUE="${TOKEN}"\nBRANCH_COUNT="3"\n`);
    s.t.files.set(`${REPO}/sf-tools/config/branches.txt`, "# c\nmain\nstaging\ndevelop\n");
    await phaseInitialCommit(s.ctx);
    const git = s.t.calls.filter((c) => c.command === "git");
    assert.ok(git.some((c) => c.args.join(" ") === "commit -m chore: SF-TOOLS 初期セットアップ"));
    const pushes = git.filter((c) => c.args.includes("push"));
    assert.deepEqual(
        pushes.map((c) => c.args.slice(4).join(" ")),
        [
            "push --no-verify origin refs/heads/main:refs/heads/main",
            "push --no-verify -u origin refs/heads/develop:refs/heads/develop",
        ],
    );
    for (const p of pushes) {
        assert.equal(p.options?.env?.SF_INIT_PUSH_TOKEN, TOKEN);
        assert.ok(!p.args.join(" ").includes(TOKEN), "Token を引数に出さない");
        assert.equal(p.options?.cwd, REPO);
    }
    assert.ok(git.some((c) => c.args.join(" ") === "checkout -B develop"));
    const kv = parseKv(s.t.files.get(ENV) ?? "");
    assert.equal(kv.PAT_TOKEN_VALUE, undefined);
    assert.equal(kv.BRANCH_COUNT, "3");
    const n = makeCtx({});
    n.t.files.set(ENV, stateText);
    await assert.rejects(phaseInitialCommit(n.ctx), /PAT_TOKEN_VALUE が未設定/);
});

test("Phase 9: protect-develop は、「デプロイ検証」だけを必須にする（検証が終わるまで、develop への PR もマージできない）", async () => {
    const body = JSON.parse(rulesetBody("protect-develop", "develop"));
    assert.deepEqual(body.conditions.ref_name.include, ["refs/heads/develop"]);
    assert.deepEqual(
        body.rules[2].parameters.required_status_checks.map((c: { context: string }) => c.context),
        ["デプロイ検証"],
    );
    const s = makeCtx({});
    s.t.files.set(ENV, stateText);
    await phaseRepoRules(s.ctx);
    const posted = s.t.calls
        .filter((c) => c.command === "gh" && c.args.join(" ").startsWith("api --method POST"))
        .map((c) => (JSON.parse(c.options?.input ?? "{}") as { name?: string }).name);
    assert.deepEqual(posted, ["protect-main", "protect-staging", "protect-develop"]);
});

test("Phase 9: 同名の Ruleset を消してから作る（SF_TOOLS_BRANCH は登録しない）", async () => {
    const body = JSON.parse(rulesetBody("protect-main", "main"));
    assert.deepEqual(body.conditions.ref_name.include, ["refs/heads/main"]);
    assert.deepEqual(
        body.rules[2].parameters.required_status_checks.map((c: { context: string }) => c.context),
        ["デプロイ検証", "順序チェック"],
    );
    const s = makeCtx({
        extra: (c) => {
            const a = c.args.join(" ");
            if (a.startsWith("api repos/acme/force-shop/rulesets --paginate") && a.includes("protect-main"))
                return result({ stdout: "7\n8\n" });
            if (a.startsWith("api repos/acme/force-shop/rulesets --paginate")) return result({ stdout: "<html>\n" });
            if (a.startsWith("api --method POST") && c.options?.input?.includes("protect-staging"))
                return result({ code: 1 });
            return undefined;
        },
    });
    s.t.files.set(ENV, stateText);
    await phaseRepoRules(s.ctx);
    const gh = s.t.calls.filter((c) => c.command === "gh").map((c) => c.args.join(" "));
    assert.ok(gh.includes("api --method DELETE repos/acme/force-shop/rulesets/7"));
    assert.ok(gh.includes("api --method DELETE repos/acme/force-shop/rulesets/8"));
    assert.ok(!gh.some((a) => a.includes("SF_TOOLS_BRANCH")));
    const text = s.t.err.join("\n");
    assert.match(text, /既存の protect-staging を確認できなかった/);
    assert.match(text, /protect-staging の作成に失敗/);
    assert.match(text, /protect-main を作成しました/);
});

test("Phase 9: 無料プランの非公開リポジトリでは、Ruleset を 1 行の知らせで飛ばす（警告を出さない）", async () => {
    const s = makeCtx({
        extra: (c) =>
            c.args.join(" ") === "api repos/acme/force-shop/rulesets --jq length"
                ? result({ code: 1, stderr: "gh: Upgrade to GitHub Pro or make this repository public (HTTP 403)" })
                : undefined,
    });
    s.t.files.set(ENV, stateText);
    await phaseRepoRules(s.ctx);
    assert.ok(!s.t.calls.some((c) => c.args.join(" ").includes("--method POST")));
    const text = s.t.err.join("\n");
    assert.match(text, /無料プランの非公開リポジトリでは使えないため/);
    assert.doesNotMatch(text, /WARNING/);
});

function sfWorld(subject = "subject=CN = sf-jwt-force-shop") {
    return (c: Call) => {
        const a = c.args.join(" ");
        if (c.command === "openssl") {
            if (a.startsWith("x509")) return result({ stdout: `${subject}\n` });
            if (a.startsWith("rsa")) return result({ code: 1 }); // OpenSSL 1.x（-traditional がない）: genrsa の出力をそのまま使う
            return result();
        }
        if (c.command === "gh" && a === "secret list -R acme/force-shop")
            return result({ stdout: "SF_CONSUMER_KEY_PROD\t2026-12-01\n" });
        if (c.command === "sf") {
            if (a.startsWith("org display"))
                return result({ stdout: JSON.stringify({ result: { username: "admin@acme.com" } }) });
            if (a.includes("FROM Organization"))
                return result({
                    stdout: JSON.stringify({
                        result: {
                            records: [
                                { Id: "00DX", Name: "Acme", IsSandbox: true, OrganizationType: "Developer Edition" },
                            ],
                        },
                    }),
                });
            if (a.includes("Profile.Name"))
                return result({ stdout: JSON.stringify({ result: { records: [{ Profile: { Name: "Admin" } }] } }) });
            return result();
        }
        return undefined;
    };
}

test("Phase 10: 前回終えた段階は飛ばす（鍵が同じとき）", async () => {
    const s = makeCtx({ extra: sfWorld() }, [], async () => "yes", {
        SF_INIT_LOGIN_URL_STG: "test",
        SF_INIT_JWT_RETRIES: "1",
    });
    s.t.files.set(ENV, `${stateText}BRANCH_COUNT="2"\n`);
    s.t.files.set(PROGRESS, "SF_INIT_DONE_PHASE=9\nSF_INIT_DONE_TIER_PROD=1\n");
    s.t.files.set("/home/u/.sf-jwt/force-shop/server.key", "K");
    s.t.files.set("/home/u/.sf-jwt/force-shop/server.crt", "C");
    await assert.rejects(phaseSfAuth(s.ctx), /コンシューマー鍵/);
    const text = s.t.err.join("\n");
    assert.match(text, /メイン組織（PROD）は、前回、設定が完了している/);
    assert.match(text, /ステージング組織（SF_\*_STG）の設定/);
});

test("Phase 10: 鍵を作り、SF_PRIVATE_KEY を base64 で登録する。新しい鍵のときは、前回の段階の記録を消す", async () => {
    const s = makeCtx({ extra: sfWorld() }, [], async () => "yes", {
        SF_INIT_LOGIN_URL_PROD: "login",
        SF_INIT_JWT_RETRIES: "1",
    });
    s.t.files.set(ENV, `${stateText}BRANCH_COUNT="2"\n`);
    s.t.files.set(PROGRESS, "SF_INIT_DONE_PHASE=9\nSF_INIT_DONE_TIER_PROD=1\n");
    const dir = "/home/u/.sf-jwt/force-shop";
    fakeOpenssl(s, "-----BEGIN RSA PRIVATE KEY-----\r\nAAA\r\n-----END RSA PRIVATE KEY-----\r\n");
    await assert.rejects(phaseSfAuth(s.ctx), /コンシューマー鍵/); // STG まで進み、組織の設定で止まる
    const openssl = s.t.calls.filter((c) => c.command === "openssl").map((c) => c.args.join(" "));
    assert.ok(openssl.includes(`genrsa -out ${dir}/server.key.tmp 2048`));
    assert.ok(
        openssl.includes(
            `req -new -x509 -days 3650 -key ${dir}/server.key.new -out ${dir}/server.crt.new -subj /CN=sf-jwt-force-shop`,
        ),
    );
    const key = s.t.calls.find((c) => c.args.join(" ") === "secret set SF_PRIVATE_KEY -R acme/force-shop");
    assert.equal(
        key?.options?.input,
        Buffer.from("-----BEGIN RSA PRIVATE KEY-----\nAAA\n-----END RSA PRIVATE KEY-----\n").toString("base64"),
    );
    const text = s.t.err.join("\n");
    assert.match(text, /メイン組織（SF_\*_PROD）の設定/);
    assert.doesNotMatch(s.t.files.get(PROGRESS) ?? "", /SF_INIT_DONE_TIER_/);
});

test("Phase 10: 既存の鍵を作り直すと、前回終えた段階も設定し直す。発行先が空の証明書は作り直す", async () => {
    const dir = "/home/u/.sf-jwt/force-shop";
    let s = makeCtx({ extra: sfWorld() }, [], async (_n, q) => (q.includes("再利用") ? "no" : "yes"), {
        SF_INIT_LOGIN_URL_PROD: "login",
    });
    s.t.files.set(ENV, stateText);
    s.t.files.set(PROGRESS, "SF_INIT_DONE_TIER_PROD=1\n");
    s.t.files.set(`${dir}/server.key`, "OLD");
    s.t.files.set(`${dir}/server.crt`, "OLD");
    fakeOpenssl(s);
    await assert.rejects(phaseSfAuth(s.ctx), /コンシューマー鍵/);
    assert.equal(s.t.files.get(`${dir}/server.key`), "NEWKEY");
    assert.equal(s.t.files.get(`${dir}/server.crt`), "CERT");
    assert.equal(s.t.files.get(`${dir}/server.key.new`), undefined);
    assert.match(s.t.err.join("\n"), /設定しなおします/);
    assert.match(s.t.err.join("\n"), /メイン組織（SF_\*_PROD）の設定/);
    s = makeCtx({ extra: sfWorld("subject=") }, [], async () => "yes", { SF_INIT_LOGIN_URL_PROD: "login" });
    s.t.files.set(ENV, stateText);
    s.t.files.set(`${dir}/server.key`, "K");
    s.t.files.set(`${dir}/server.crt`, "C");
    await assert.rejects(phaseSfAuth(s.ctx), /再発行した証明書の発行先/);
    assert.ok(s.t.calls.some((c) => c.command === "openssl" && c.args.includes(`${dir}/server.crt.tmp`)));
});

test("鍵の作り直しに失敗しても、古い鍵と証明書は残り、作りかけは消える", async () => {
    const dir = "/home/u/.sf-jwt/force-shop";
    const base = sfWorld();
    const s = makeCtx(
        {
            extra: (c) => (c.command === "openssl" && c.args[0] === "req" ? result({ code: 1 }) : base(c)),
        },
        [],
        async (_n, q) => (q.includes("再利用") ? "no" : "yes"),
        { SF_INIT_LOGIN_URL_PROD: "login" },
    );
    s.t.files.set(ENV, stateText);
    s.t.files.set(`${dir}/server.key`, "OLD");
    s.t.files.set(`${dir}/server.crt`, "OLDCRT");
    fakeOpenssl(s);
    await assert.rejects(phaseSfAuth(s.ctx), /証明書の生成に失敗/);
    assert.equal(s.t.files.get(`${dir}/server.key`), "OLD");
    assert.equal(s.t.files.get(`${dir}/server.crt`), "OLDCRT");
    assert.equal(s.t.files.get(`${dir}/server.key.new`), undefined);
});

test("鍵の置き換えで証明書を書けなくても、元の組に戻し、食い違わせない", async () => {
    const dir = "/home/u/.sf-jwt/force-shop";
    const s = makeCtx({ extra: sfWorld() }, [], async (_n, q) => (q.includes("再利用") ? "no" : "yes"), {
        SF_INIT_LOGIN_URL_PROD: "login",
    });
    s.t.files.set(ENV, stateText);
    s.t.files.set(`${dir}/server.key`, "OLD");
    s.t.files.set(`${dir}/server.crt`, "OLDCRT");
    fakeOpenssl(s);
    const write = s.t.box.files.writeText;
    s.t.box.files.writeText = (path, text) => {
        if (path === `${dir}/server.crt` && text === "CERT") throw new Error("disk full");
        write(path, text);
    };
    await assert.rejects(phaseSfAuth(s.ctx), /元の状態に戻しました/);
    assert.equal(s.t.files.get(`${dir}/server.key`), "OLD");
    assert.equal(s.t.files.get(`${dir}/server.crt`), "OLDCRT");
    assert.equal(s.t.files.get(`${dir}/server.key.new`), undefined);
});
