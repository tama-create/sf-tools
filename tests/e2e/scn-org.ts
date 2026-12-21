// tests/e2e/scn-org.ts - e2e のシナリオ（sf の差し替えと、手元のクローンを使うもの）: cross-os・restart-org・shared-org
// 書き込むものは、書き込む前に、元に戻す処理を登録する（scenario-core.ts の Restorer）。
import { statSync } from "node:fs";
import { join } from "node:path";
import { HOOK_ENTRY } from "../../src/core/project/hook-install.ts";
import { HELLO_SET, VERIFY_APEX_HELLO, VERIFY_APEX_HELLO_TEST } from "../../src/core/project/verify-gh.ts";
import { nativePath, tierAvailable, tierUrl } from "./guards.ts";
import { apexCount, deleteApex, deployHello } from "./remote.ts";
import { execSft, insideTestWork, runOk, runRefused } from "./run-core.ts";
import { gitOut } from "./run-project.ts";
import type { Scenario, ScnEnv } from "./scenario-core.ts";
import { aliasRestore, aliasSnapshot, sfAdminLogin } from "./session.ts";
import { installShims } from "./shims.ts";

const stamp = (): string => {
    const d = new Date();
    const p = (n: number): string => String(n).padStart(2, "0");
    return `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

// ------------------------------------------------------------------------------
// cross-os: リポジトリを、いまの OS で clone し直して、OS をまたいで壊れやすいものを確かめる（読み取りのみ。clone は、作業フォルダの中の一時フォルダ）
//   確認: 記録されたテキストファイルに CRLF（または混在）がない → sft hook install で入れたフックに CR がない・凍結した入口を呼ぶ・実行できる（Windows 以外）
//         → sft project update-workflows --check が成功する（ワークフローが雛形と同じ）
//   書き込み: 作業フォルダの中の一時フォルダだけ（終了時に消す）。GitHub・組織へは、書き込まない
// ------------------------------------------------------------------------------
export async function crossOs(s: ScnEnv): Promise<string | null> {
    const { rc, chk, info, restore, repo } = s;
    rc.log(
        "INFO",
        `  この確認を動かす OS: ${process.platform}（リポジトリを作った OS とは別の OS で動かすと、OS 混在の確認になります）`,
    );
    const dir = `${info.work}/xos-${stamp()}`;
    const clone = `${dir}/${info.repoName}`;
    if (!insideTestWork(rc.env, dir)) return `作業フォルダの外です: ${dir}`;
    // clone する前に登録する（途中で止まっても、終了時に消す。このシナリオが作った、決まった名前のフォルダだけ）
    restore.add(`一時フォルダ（${dir}）`, async () => {
        try {
            rc.removeDir(nativePath(dir));
            return true;
        } catch {
            return false;
        }
    });
    rc.makeDir(nativePath(dir));
    // core.longpaths=true: 通常の運用（sft job・sft project create）と同じ。Windows のパスの長さの上限（260 文字）対策
    const cloned = await repo.gh.gh([
        "repo",
        "clone",
        repo.repo,
        nativePath(clone),
        "--",
        "-c",
        "core.longpaths=true",
        "--quiet",
    ]);
    if (cloned === null || rc.fs.kind(nativePath(`${clone}/.git`)) === "missing")
        return `リポジトリを clone できません（${repo.repo}）`;
    const git = (...a: string[]): Promise<string | null> => gitOut(rc, clone, a, nativePath);
    // 手元だけのブランチ（push しない）。環境ブランチの上では、sft project update-workflows が動かないため
    if ((await git("checkout", "-q", "-b", `e2e-xos-${stamp()}`)) === null)
        return "作業用のブランチを作れません（clone したリポジトリが、空かもしれません）";

    // --- 1. 記録されたテキストファイルに、CRLF がない（インデックスの改行。作業ツリーは、OS・設定で変わるため、見ない）---
    const eol = ((await git("ls-files", "--eol")) ?? "").split("\n").filter((l) => l.trim() !== "");
    const kindOf = (l: string): string => l.split(/\s+/)[0] ?? "";
    const bad = eol.filter((l) => /^i\/(crlf|mixed)$/.test(kindOf(l))).map((l) => l.split("\t")[1] ?? "");
    const lf = eol.filter((l) => kindOf(l) === "i/lf").length;
    await chk.chk(
        `記録されたテキストファイル（${lf} 件）に、CRLF（または、混在）がない${bad.length > 0 ? `（CRLF のファイル: ${bad.slice(0, 5).join(" ")}）` : ""}`,
        () => bad.length === 0,
    );
    await chk.chk("確認できるテキストファイルがある（0 件ではない）", () => lf > 0);

    // --- 2. フック: sft hook install で入れる → CR がない・凍結した入口を呼ぶ・実行できる（凍結した入口は、聞かれずに入る）---
    await chk.chk("sft hook install で、フックを入れた", () =>
        runOk(rc, "sft-xos-hook", clone, ["hook", "install"], { tee: false }),
    );
    for (const h of ["pre-commit", "pre-push"]) {
        const file = nativePath(`${clone}/.git/hooks/${h}`);
        const text = rc.readFile(file) ?? "";
        await chk.chk(`フック ${h} が、凍結した入口（${HOOK_ENTRY}）を呼ぶ`, () => text.includes(HOOK_ENTRY));
        await chk.chk(`フック ${h} に、CR がない`, () => text !== "" && !text.includes("\r"));
        if (process.platform !== "win32") {
            // Windows（Git Bash）は、ファイルの実行権限を、同じようには判定できないため、確認しない
            await chk.chk(`フック ${h} が、実行できる`, () => {
                try {
                    return (statSync(file).mode & 0o111) !== 0;
                } catch {
                    return false;
                }
            });
        }
    }

    // --- 3. ワークフローが、雛形と同じ（作業用のブランチの上で）---
    await chk.chk("sft project update-workflows --check が成功した（ワークフローが、雛形と同じ）", () =>
        runOk(rc, "sft-xos-sync", clone, ["project", "update-workflows", "--check"], {
            tee: false,
        }),
    );
    return null;
}

// ------------------------------------------------------------------------------
// 差し替えの sf を使うシナリオの準備: 差し替えのコマンド・認証 URL のファイルを置き、sf のエイリアスの一覧を保存する（終了時に戻す）
// ------------------------------------------------------------------------------
export async function prepareShims(s: ScnEnv): Promise<string | null> {
    const { rc, restore } = s;
    installShims(rc.shimDir, process.platform, ["sf", "code", "gh", "browser"]);
    for (const [tier, key] of [
        ["main", "E2E_SFDX_URL_FILE"],
        ["staging", "E2E_SFDX_URL_FILE_STG"],
        ["develop", "E2E_SFDX_URL_FILE_DEV"],
    ] as const) {
        const url = tierUrl(rc.env, tier) ?? "";
        const file = rc.extraEnv?.[key] ?? "";
        if (url !== "" && file !== "") rc.writeFile(file, url);
    }
    const saved = join(rc.tmp, "aliases.txt");
    if (!(await aliasSnapshot(rc, saved))) return "sf のエイリアスの保存に失敗しました";
    restore.add("sf のエイリアスの一覧", () => aliasRestore(rc, saved));
    return null;
}

/** その組織の接続ユーザー名（取得できなければ null） */
async function orgUser(s: ScnEnv, clone: string, alias: string): Promise<string | null> {
    const r = await s.rc
        .run("sf", ["org", "display", "--target-org", alias, "--json"], { cwd: nativePath(clone), timeoutMs: 120_000 })
        .catch(() => null);
    if (r === null || r.code !== 0) return null;
    try {
        const u = (JSON.parse(r.stdout) as { result?: { username?: string } }).result?.username;
        return typeof u === "string" && u !== "" ? u : null;
    } catch {
        return null;
    }
}

/** 接続済みのジョブのクローン（名前の並び順が、時刻順。最新が、最後）。なければ空 */
function latestJobClone(s: ScnEnv): string {
    const { rc, info } = s;
    const jobs = rc.fs
        .listDir(nativePath(info.work))
        .filter((n) => /^e2e-hello-[0-9]{6}$/.test(n))
        .sort();
    let clone = "";
    for (const n of jobs)
        if (rc.fs.kind(nativePath(`${info.work}/${n}/${info.repoName}/.sf/config.json`)) === "file")
            clone = `${info.work}/${n}/${info.repoName}`;
    return clone;
}

/** 接続先（.sf/config.json の target-org） */
function targetOrg(s: ScnEnv, clone: string): string {
    try {
        const v = (
            JSON.parse(s.rc.readFile(nativePath(`${clone}/.sf/config.json`)) ?? "{}") as Record<string, unknown>
        )["target-org"];
        return typeof v === "string" ? v : "";
    } catch {
        return "";
    }
}

// ------------------------------------------------------------------------------
// restart-org: sft switch-org。リリースの確認が残した、接続済みのジョブのクローンの接続先を、staging の組織に切り替え → 元の組織に戻す
//   確認: 接続先（.sf/config.json の target-org）が変わる・新しい接続先のユーザーが、SF_USERNAME_STG と同じ・元の組織のユーザーとは違う・
//         sft dryrun が新しい組織で検証できる（出力に新しいエイリアス）→ 元に戻して、接続先とユーザーが元と同じになる
//   書き込み: そのクローンの接続設定（終了時に、元の組織へ戻す）。sf のエイリアス（終了時に、保存した一覧へ戻す）。GitHub へは、書き込まない
// ------------------------------------------------------------------------------
const ALIAS_NEW = "sf-tools-e2e-restart-STG";

export async function restartOrg(s: ScnEnv): Promise<string | null> {
    const { rc, chk, info, restore, repo } = s;
    if (!tierAvailable(rc.env, "staging"))
        return "鍵一式に、staging の組織がありません（bootstrap.ts --add-orgs で追加してください）";
    const clone = latestJobClone(s);
    if (clone === "")
        return `接続済みのジョブのクローン（${info.work}/e2e-hello-時刻/${info.repoName}/.sf/config.json）がありません（run.ts のリリースの確認が残すものです）`;
    const stgUser = ((await repo.gh.gh(["variable", "get", "SF_USERNAME_STG", "-R", repo.repo])) ?? "").replace(
        /\s/g,
        "",
    );
    if (stgUser === "")
        return "Variable SF_USERNAME_STG がありません（staging の組織が、このリポジトリに、接続されていません）";
    const prep = await prepareShims(s);
    if (prep !== null) return prep;

    const alias0 = targetOrg(s, clone);
    if (alias0 === "") return "クローンの接続先（target-org）を読み取れません";
    // run.ts の終わりに、sf のエイリアスは実行前へ戻るため、クローンの元の接続先は、いまは、つながっていない。
    //   main の組織に、元のエイリアスでログインし直してから、ユーザーを読む（このエイリアスは、終了時に、保存した一覧へ戻る）
    const login = await rc
        .run(
            "sf",
            ["org", "login", "sfdx-url", "--sfdx-url-file", rc.extraEnv?.E2E_SFDX_URL_FILE ?? "", "--alias", alias0],
            {
                timeoutMs: 120_000,
            },
        )
        .catch(() => null);
    if (login === null || login.code !== 0) return `元の接続先（${alias0}）に、認証 URL でログインできません`;
    const user0 = await orgUser(s, clone, alias0);
    if (user0 === null) return `元の接続先（${alias0}）の、ユーザーを取得できません（接続が切れています）`;
    if (user0 === stgUser) return "元の接続先が、すでに staging の組織です（切り替えの確認ができません）";

    const switchTo = (label: string, alias: string): Promise<number> =>
        execSft(rc, label, clone, ["switch-org"], { input: `${alias}\n2\n`, tee: false });
    // 切り替える前に登録する（途中で止まっても、終了時に戻す）
    const back = restore.add(`ジョブのクローンの接続先を、元の ${alias0} に戻す（${clone}）`, async () => {
        const code = await switchTo("sft-restart-back", alias0);
        return code === 0 && targetOrg(s, clone) === alias0;
    });

    // --- staging の組織へ切り替える ---
    if (
        !(await chk.chk(
            `sft switch-org で、接続先を ${ALIAS_NEW} に切り替えた`,
            async () => (await switchTo("sft-restart-stg", ALIAS_NEW)) === 0,
        ))
    )
        return null;
    await chk.chk(
        `接続先（.sf/config.json の target-org）が、${ALIAS_NEW} に変わった`,
        () => targetOrg(s, clone) === ALIAS_NEW,
    );
    const user1 = await orgUser(s, clone, ALIAS_NEW);
    await chk.chk(
        "新しい接続先のユーザーが、staging の組織のユーザー（SF_USERNAME_STG）である",
        () => user1 === stgUser,
    );
    await chk.chk("元の組織のユーザーとは、違う", () => user1 !== null && user1 !== user0);
    await chk.chk("sft dryrun が、新しい組織で、検証できた（dry-run）", () =>
        runOk(rc, "sft-dryrun-restart", clone, ["dryrun", "--no-open"], { tee: false }),
    );
    await chk.chk(`sft dryrun の接続先に、新しいエイリアス（${ALIAS_NEW}）が表示された`, () =>
        (rc.readFile(`${rc.tmp}/sft-dryrun-restart.out`) ?? "").includes(ALIAS_NEW),
    );

    // --- 元の組織へ戻す ---
    await chk.chk(`接続先を、元の組織（${alias0}）に戻した`, () => back.now());
    await chk.chk(`接続先（target-org）が、元の ${alias0} に戻った`, () => targetOrg(s, clone) === alias0);
    await chk.chk("元の組織のユーザーに、戻った", async () => (await orgUser(s, clone, alias0)) === user0);
    return null;
}

// ------------------------------------------------------------------------------
// shared-org: 共有の組織（組織 ID が、段階の組織と同じ）には、別の名前でログインしていても、手元から反映できない
//   e2e は、main の組織を「自分用の組織」として使うため、sft には、共有の組織の確認を外す差し替えの gh を使わせている（E2E_GH_NO_SHARED_IDS=1）。
//   ここでは、その差し替えを外して（本物の gh が、GitHub の Variable SF_ORG_ID_* を読む）、拒否されることを確かめる
//   確認: main の組織に、段階の名前でない別名でログイン → 差し替えなしの sft dryrun が、共有環境の組織として断る
//         → 差し替えありなら、同じ組織に dryrun できる（比べるため）
//   書き込み: sf のエイリアス（終了時に、保存した一覧へ戻す）。組織・GitHub へは、書き込まない（dryrun は検証だけ）
// ------------------------------------------------------------------------------
const ALIAS_SHARED = "sf-tools-e2e-shared-mine";

export async function sharedOrg(s: ScnEnv): Promise<string | null> {
    const { rc, chk } = s;
    const clone = latestJobClone(s);
    if (clone === "")
        return "接続済みのジョブのクローン（e2e-hello-時刻/.../.sf/config.json）がありません（run.ts のリリースの確認が残すものです）";
    const prep = await prepareShims(s);
    if (prep !== null) return prep;
    const login = await rc
        .run(
            "sf",
            [
                "org",
                "login",
                "sfdx-url",
                "--sfdx-url-file",
                rc.extraEnv?.E2E_SFDX_URL_FILE ?? "",
                "--alias",
                ALIAS_SHARED,
            ],
            { timeoutMs: 120_000 },
        )
        .catch(() => null);
    if (login === null || login.code !== 0) return `main の組織に、別名（${ALIAS_SHARED}）でログインできません`;
    const target = { SF_TARGET_ORG: ALIAS_SHARED };
    await chk.chk("別名でも、組織 ID が段階と同じなら、sft dryrun が断られた", () =>
        runRefused(rc, "sft-dryrun-shared", clone, ["dryrun", "--no-open"], {
            tee: false,
            env: { ...target, E2E_GH_NO_SHARED_IDS: "" },
        }),
    );
    await chk.chk("断られた理由が、共有環境の組織だった", () =>
        (rc.readFile(`${rc.tmp}/sft-dryrun-shared.out`) ?? "").includes("共有環境（本番・staging・develop）の組織"),
    );
    await chk.chk("（比べる）共有の組織の確認を外すと、同じ組織に dryrun できる", () =>
        runOk(rc, "sft-dryrun-shared-off", clone, ["dryrun", "--no-open"], { tee: false, env: target }),
    );
    return null;
}

// ------------------------------------------------------------------------------
// metasync-diff: 組織側だけにある差分（Git を通さずに、組織へ直接デプロイした Hello World）が、wf-metasync で main に反映される
//   確認: main から Hello World のファイルをいったん外す → 組織へ直接デプロイ → wf-metasync を起動して成功 → main に 4 ファイルが戻る（中身は Hello, World!）
//   書き込み: 組織の Apex（Hello World の 2 クラス）・main のファイル（wf-metasync の反映コミットを含む）。終了時に、実行前の状態へ戻す。main の SHA は、比べない
//   前提: 組織に、Hello World の Apex がない（あれば、実行できない。node tests/e2e/cleanup-cli.ts --yes で消す）
// ------------------------------------------------------------------------------
export async function metasyncDiff(s: ScnEnv): Promise<string | null> {
    const { rc, chk, repo, restore, allowMainCommits } = s;
    allowMainCommits.value = true; // wf-metasync が、main にコミットする
    const prep = await prepareShims(s);
    if (prep !== null) return prep;
    try {
        await sfAdminLogin(rc, "main");
    } catch {
        return "テスト用の組織に、ログインできません";
    }
    const cnt0 = await apexCount(rc, VERIFY_APEX_HELLO);
    if (cnt0 === null) return "組織の Apex の件数を取得できません";
    if (cnt0 !== 0)
        return "組織に、すでに Hello World の Apex があります（node tests/e2e/cleanup-cli.ts --yes で消してください）";

    // run.ts のあと、main には、リリースの履歴として、Hello World のファイルが残っている。組織側だけの差分にするため、いったん外す
    const paths = HELLO_SET.paths("all");
    const orig = new Map<string, string>();
    for (const p of paths) {
        const state = await repo.gh.fileProbe("main", p);
        if (state === "unknown")
            return `main の ${p} が有るか判断できません（実行前の状態を保存できないため、実行しません）`;
        if (state === "absent") continue;
        const text = await repo.gh.fileText("main", p);
        if (text === null) return `main の ${p} の中身を取得できません（実行前の状態を保存できないため、実行しません）`;
        orig.set(p, text);
    }
    // いじる前に登録する（途中で止まっても、終了時に、実行前の状態へ戻す）
    const back = restore.add("組織の Apex と、main の Hello World のファイル", async () => {
        let ok = true;
        try {
            await sfAdminLogin(rc, "main");
            if (
                (await apexCount(rc, VERIFY_APEX_HELLO)) !== 0 &&
                !(await deleteApex(rc, [VERIFY_APEX_HELLO, VERIFY_APEX_HELLO_TEST]))
            )
                ok = false;
        } catch {
            ok = false;
        }
        for (const p of paths) {
            const want = orig.get(p);
            const done =
                want === undefined
                    ? await repo.gh.fileDelete("main", p, `e2e: metasync-diff の後始末（${p.split("/").pop()} を消す）`)
                    : (await repo.gh.fileText("main", p)) === want ||
                      (await repo.gh.filePut(
                          "main",
                          p,
                          want,
                          `e2e: metasync-diff の後始末（${p.split("/").pop()} を戻す）`,
                      ));
            if (!done) ok = false;
        }
        return ok;
    });
    for (const p of orig.keys()) {
        const name = p.split("/").pop();
        if (
            !(await chk.chk(`（前提）main から ${name} を、いったん外した`, () =>
                repo.gh.fileDelete("main", p, `e2e: metasync-diff の前提の整備（${name} を、いったん外す）`),
            ))
        )
            return null;
    }
    if (!(await chk.chk("組織に、Hello World の Apex を直接デプロイした（Git を通さない）", () => deployHello(rc))))
        return null;
    if (
        !(await chk.chk(
            `組織に、${VERIFY_APEX_HELLO} が 1 つできた`,
            async () => (await apexCount(rc, VERIFY_APEX_HELLO)) === 1,
        ))
    )
        return null;
    const cls = `force-app/main/default/classes/${VERIFY_APEX_HELLO}.cls`;
    if (
        !(await chk.chk(
            `（前提）main には、まだ ${VERIFY_APEX_HELLO}.cls がない`,
            async () => (await repo.gh.fileSha("main", cls)) === null,
        ))
    )
        return null;

    const id = await repo.gh.dispatch("wf-metasync.yml", "main");
    if (!(await chk.chk("wf-metasync を起動した", () => id !== null)) || id === null) return null;
    if (!(await chk.chk("wf-metasync が完了した", () => repo.gh.waitRun(id)))) return null;
    if (!(await chk.chk("wf-metasync が成功した", async () => (await repo.gh.conclusion(id)) === "success")))
        return null;
    for (const p of paths)
        await chk.chk(
            `組織の差分が、main に反映された（${p.split("/").pop()}）`,
            async () => (await repo.gh.fileSha("main", p)) !== null,
        );
    await chk.chk("反映されたクラスの中身が、組織に作ったものと同じ（Hello, World!）", async () =>
        ((await repo.gh.fileText("main", cls)) ?? "").includes("Hello, World!"),
    );

    // 後始末（組織の Apex・main のファイル。sf のエイリアスは、終了時に戻す）
    await chk.chk("組織の Apex と、main のファイルを、実行前の状態に戻した", () => back.now());
    await chk.chk(`組織から、${VERIFY_APEX_HELLO} が消えた`, async () => {
        await sfAdminLogin(rc, "main");
        return (await apexCount(rc, VERIFY_APEX_HELLO)) === 0;
    });
    const now: string[] = [];
    for (const p of paths) if ((await repo.gh.fileSha("main", p)) !== null) now.push(p);
    await chk.chk(
        `main の Hello World のファイルが、実行前と同じ（${orig.size} 個）`,
        () => now.join(",") === [...orig.keys()].join(","),
    );
    return null;
}

export const ORG_SCENARIOS: Scenario[] = [
    {
        name: "cross-os",
        desc: "OS をまたぐ確認: clone した記録の改行（CRLF なし）・sft hook install のフック・ワークフローが雛形と同じ（読み取りのみ。clone は一時フォルダ）",
        writes: "作業フォルダの中の一時フォルダ（終了時に消す）",
        run: crossOs,
    },
    {
        name: "restart-org",
        desc: "sft switch-org: ジョブのクローンの接続先を staging の組織に切り替え、dryrun できて、元の組織に戻る",
        writes: "ジョブのクローンの接続設定・sf のエイリアス（終了時に、元の組織へ戻す）",
        run: restartOrg,
    },
    {
        name: "metasync-diff",
        desc: "wf-metasync: 組織だけにある差分（直接デプロイした Hello World）が、main に反映される",
        writes: "組織の Hello World の Apex・main の Hello World のファイル（wf-metasync の反映コミットを含む。終了時に、実行前の状態へ戻す）",
        run: metasyncDiff,
    },
    {
        name: "shared-org",
        desc: "共有の組織（組織 ID が段階と同じ）には、別の名前でログインしていても、手元の sft dryrun が断られる",
        writes: "sf のエイリアス（終了時に、元へ戻す）。組織・GitHub へは、書き込まない",
        run: sharedOrg,
    },
];
