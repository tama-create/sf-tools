// tests/e2e/scn-github.ts - e2e のシナリオ（GitHub だけを使うもの）: log-secrets・manual-delete・validate-fail
// tests/e2e/scenario.sh の scn_log_secrets・scn_manual_delete・scn_validate_fail の移し先（段階 6 の C。doc/stage6-plan.md）。
// 書き込むものは、書き込む前に、元に戻す処理を登録する（scenario-core.ts の Restorer）。
import { EMPTY_TARGET, HELLO_SET, VERIFY_APEX_HELLO } from "../../src/core/project/verify-gh.ts";
import { nativePath } from "./guards.ts";
import { scanSecrets } from "./report.ts";
import { execSft } from "./run-core.ts";
import { delegInput } from "./run-project.ts";
import type { Scenario, ScnEnv } from "./scenario-core.ts";

const ESC = String.fromCharCode(27);
/** 色の指定を除く */
const stripAnsi = (t: string): string => t.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
const hms = (d: Date): string =>
    `${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}`;
const num = (v: string | undefined, d: number): number =>
    v !== undefined && /^[0-9]+$/.test(v) && Number(v) >= 1 ? Number(v) : d;

// ------------------------------------------------------------------------------
// log-secrets: 直近の Actions の実行ログと、PR のコメント・本文に、秘密情報が出ていない（読み取りのみ）
//   検査できなかったもの（実行が 0 件・ログが空）は、成功にしない（実行できないとして報告する）
// ------------------------------------------------------------------------------
export async function logSecrets(s: ScnEnv): Promise<string | null> {
    const { repo, chk, rc } = s;
    const max = num(rc.env.E2E_LOG_RUNS, 10);
    const ids = await repo.gh.gh([
        "run",
        "list",
        "-R",
        repo.repo,
        "--limit",
        String(max),
        "--json",
        "databaseId",
        "--jq",
        ".[].databaseId",
    ]);
    if (ids === null) return "Actions の実行の一覧を取得できません";
    const prs = await repo.gh.gh([
        "pr",
        "list",
        "-R",
        repo.repo,
        "--state",
        "all",
        "--limit",
        "30",
        "--json",
        "number",
        "--jq",
        ".[].number",
    ]);
    if (prs === null) return "PR の一覧を取得できません";
    let nRuns = 0;
    let nPrs = 0;
    for (const id of ids.split("\n").filter((x) => /^[0-9]+$/.test(x))) {
        const log = await repo.gh.gh(["run", "view", id, "-R", repo.repo, "--log"]);
        if (log === null || log === "") continue;
        nRuns++;
        const found = scanSecrets(log, rc.env);
        await chk.chk(
            `実行 ${id} のログに、秘密情報が出ていない${found.length > 0 ? `（見つかった種類: ${found.join("、")}）` : ""}`,
            () => found.length === 0,
        );
    }
    for (const n of prs.split("\n").filter((x) => /^[0-9]+$/.test(x))) {
        const text = await repo.gh.gh([
            "pr",
            "view",
            n,
            "-R",
            repo.repo,
            "--json",
            "body,comments",
            "--jq",
            '[.body, (.comments[].body)] | join("\\n---\\n")',
        ]);
        if (text === null) continue;
        nPrs++;
        const found = scanSecrets(text, rc.env);
        await chk.chk(
            `PR #${n} の本文・コメントに、秘密情報が出ていない${found.length > 0 ? `（見つかった種類: ${found.join("、")}）` : ""}`,
            () => found.length === 0,
        );
    }
    if (nRuns === 0)
        return "検査できる Actions のログがありません（実行が 0 件、またはログを取得できません。run.ts を、--no-actions なしで実行すると、できます）";
    rc.log("INFO", `  検査した範囲: Actions の実行 ${nRuns} 件・PR ${nPrs} 件`);
    return null;
}

// ------------------------------------------------------------------------------
// manual-delete: Secret・Variable を手で削除 → sft project status が、不足を見つけ、直し方を示す → 元に戻す → 診断が、元に戻る
//   status は、管理者用のクローン（admin/force-XXXX）で実行する。もともと診断が通らないとき（不足がある）は、確認の意味がないため、実行できないとする
// ------------------------------------------------------------------------------
async function statusRun(s: ScnEnv): Promise<{ code: number; out: string }> {
    const { rc, info } = s;
    const clone = `${info.work}/admin/${info.repoName}`;
    const code = await execSft(rc, "sft-status", clone, ["project", "status"], {
        input: `${delegInput(rc, clone)}Y\n`,
        tee: false,
    });
    return { code, out: stripAnsi(rc.readFile(`${rc.tmp}/sft-status.out`) ?? "") };
}

const namesOf = async (s: ScnEnv, kind: "secret" | "variable"): Promise<string | null> => {
    const out = await s.repo.gh.gh([kind, "list", "-R", s.repo.repo, "--json", "name", "--jq", ".[].name"]);
    return out === null ? null : `${out.split("\n").filter(Boolean).sort().join(",")},`;
};

export async function manualDelete(s: ScnEnv): Promise<string | null> {
    const { rc, repo, chk, info, restore } = s;
    const clone = `${info.work}/admin/${info.repoName}`;
    if (rc.fs.kind(nativePath(`${clone}/.git`)) === "missing")
        return `管理者用のクローンがありません（${clone}）。run.ts で、リポジトリを作り直してください`;
    let st = await statusRun(s);
    if (st.code !== 0)
        return `もともと、診断（sft project status）が、不足を報告しています（終了コード ${st.code}）。確認の前提が、満たされていません`;
    const secretsBefore = await namesOf(s, "secret");
    if (secretsBefore === null) return "Secret の一覧を取得できません";
    const varsBefore = await namesOf(s, "variable");
    if (varsBefore === null) return "Variable の一覧を取得できません";
    if (!secretsBefore.includes("SLACK_BOT_TOKEN") || !varsBefore.includes("SLACK_CHANNEL_ID"))
        return "削除する対象（Secret SLACK_BOT_TOKEN・Variable SLACK_CHANNEL_ID）が、リポジトリにありません";
    const saved = await repo.gh.gh(["variable", "get", "SLACK_CHANNEL_ID", "-R", repo.repo]);
    if (saved === null || saved === "") return "Variable SLACK_CHANNEL_ID の値を、読み取れません";
    const tries = num(rc.env.E2E_STATUS_TRIES, 5);
    const pollMs = num(rc.env.E2E_POLL_SEC, 5) * 1000;
    const untilNg = async (): Promise<{ code: number; out: string }> => {
        let r = await statusRun(s);
        for (let i = 1; i < tries && r.code === 0; i++) {
            await rc.sleep(pollMs); // 反映の待機
            r = await statusRun(s);
        }
        return r;
    };

    // --- Secret を削除 → 検出（Secret の値は読めない。鍵一式の値で戻せる SLACK_BOT_TOKEN だけを、削除の対象にしている）---
    const restoreSecret = restore.add(
        "Secret SLACK_BOT_TOKEN",
        async () =>
            (await repo.gh.gh(
                ["secret", "set", "SLACK_BOT_TOKEN", "-R", repo.repo],
                rc.env.E2E_SLACK_BOT_TOKEN ?? "",
            )) !== null,
    );
    await chk.chk(
        "Secret SLACK_BOT_TOKEN を削除した",
        async () => (await repo.gh.gh(["secret", "delete", "SLACK_BOT_TOKEN", "-R", repo.repo])) !== null,
    );
    st = await untilNg();
    await chk.chk(`Secret を削除すると、--status が、不足として終了する（終了コード ${st.code}）`, () => st.code !== 0);
    await chk.chk("不足の一覧に、SLACK_BOT_TOKEN が出る", () => /✗.*SLACK_BOT_TOKEN/.test(st.out));
    await chk.chk("直し方（gh secret set SLACK_BOT_TOKEN）が、表示される", () =>
        st.out.includes("gh secret set SLACK_BOT_TOKEN"),
    );
    await chk.chk("--status の出力に、秘密情報が出ていない", () => scanSecrets(st.out, rc.env).length === 0);
    await chk.chk("Secret SLACK_BOT_TOKEN を、元に戻した", () => restoreSecret.now());
    st = await statusRun(s);
    await chk.chk(`戻すと、--status が、不足なしに戻る（終了コード ${st.code}）`, () => st.code === 0);

    // --- Variable を削除 → 検出 ---
    const restoreVar = restore.add(
        "Variable SLACK_CHANNEL_ID",
        async () =>
            (await repo.gh.gh(["variable", "set", "SLACK_CHANNEL_ID", "-R", repo.repo, "--body", saved])) !== null,
    );
    await chk.chk(
        "Variable SLACK_CHANNEL_ID を削除した",
        async () => (await repo.gh.gh(["variable", "delete", "SLACK_CHANNEL_ID", "-R", repo.repo])) !== null,
    );
    st = await untilNg();
    await chk.chk(
        `Variable を削除すると、--status が、不足として終了する（終了コード ${st.code}）`,
        () => st.code !== 0,
    );
    await chk.chk("不足の一覧に、SLACK_CHANNEL_ID が出る", () => /✗.*SLACK_CHANNEL_ID/.test(st.out));
    await chk.chk("Variable SLACK_CHANNEL_ID を、元に戻した", () => restoreVar.now());
    st = await statusRun(s);
    await chk.chk(`戻すと、--status が、不足なしに戻る（終了コード ${st.code}）`, () => st.code === 0);

    // --- 元の状態に戻ったこと（名前の一覧と、Variable の値）---
    await chk.chk("Secret の名前の一覧が、実行前と同じ", async () => (await namesOf(s, "secret")) === secretsBefore);
    await chk.chk("Variable の名前の一覧が、実行前と同じ", async () => (await namesOf(s, "variable")) === varsBefore);
    await chk.chk(
        "Variable SLACK_CHANNEL_ID の値が、実行前と同じ",
        async () => (await repo.gh.gh(["variable", "get", "SLACK_CHANNEL_ID", "-R", repo.repo])) === saved,
    );
    return null;
}

// ------------------------------------------------------------------------------
// validate-fail: 壊れた Apex の PR → wf-validate が失敗し、PR に「検証失敗」のコメントが付く → 直して push → 再検証が成功する
//   GitHub の API でブランチ・ファイルを作る（ローカルに clone しない）。組織へは dry-run（検証のみ）。PR は、マージせずに閉じ、ブランチを削除する
// ------------------------------------------------------------------------------
const CLS = `force-app/main/default/classes/${VERIFY_APEX_HELLO}.cls`;

/** ブランチに、リリース対象と Hello World の Apex を追加する（GitHub の API）。broken のとき、クラスに文法の誤りを入れる */
export async function putHello(s: ScnEnv, branch: string, broken = false): Promise<boolean> {
    const { repo } = s;
    let ok = await repo.gh.filePut(
        branch,
        `sf-tools/release/${branch}/deploy-target.txt`,
        HELLO_SET.deployTarget(),
        "e2e: deploy-target",
    );
    ok =
        (await repo.gh.filePut(
            branch,
            `sf-tools/release/${branch}/remove-target.txt`,
            EMPTY_TARGET,
            "e2e: remove-target",
        )) && ok;
    for (const p of HELLO_SET.paths("all")) {
        let text = HELLO_SET.content(p) ?? "";
        // 壊れたクラス: 閉じる括弧の前に、文法の誤りを 1 行足す
        if (broken && p === CLS)
            text = `${text.replace(/\n$/, "").split("\n").slice(0, -1).join("\n")}\n    Integer broken = ;\n}\n`;
        ok =
            (await repo.gh.filePut(
                branch,
                p,
                text,
                broken && p === CLS ? "e2e: 壊れた Apex" : `e2e: ${p.split("/").pop()}`,
            )) && ok;
    }
    return ok;
}

export async function validateFail(s: ScnEnv): Promise<string | null> {
    const { repo, chk, restore, state } = s;
    const br = `e2e-vf-${hms(new Date())}`;
    const sha = await repo.gh.branchSha("main");
    if (sha === null || sha === "") return "main の SHA を取得できません";
    let prn: string | null = null;
    // 作る前に登録する（途中で止まっても、終了時に、PR を閉じ、ブランチを削除する）。削除してよいのは、このシナリオが作る名前の形式だけ
    const restoreAll = restore.add(`ブランチ ${br} と PR`, async () => {
        if (!/^e2e-vf-[0-9]{6}$/.test(br)) throw new Error(`削除対象外のブランチ名です: ${br}`);
        let ok = true;
        if (prn !== null && !(await repo.prClose(prn))) ok = false;
        await repo.cancelPrRuns(br); // 走り出した検証を止める（取り消せなくても、続ける）
        if ((await state.hasBranch(br)) && !(await repo.gh.branchDelete(br))) ok = false;
        return ok;
    });
    if (!(await chk.chk(`テスト用ブランチ（${br}）を作った`, () => repo.gh.branchCreate(br, sha)))) return null;
    if (!(await chk.chk("リリース対象と、壊れた Apex を、ブランチに追加した", () => putHello(s, br, true))))
        return null;
    const b1 = await repo.gh.latestPrRun("wf-validate.yml", br);
    prn = await repo.prCreate(br, `e2e: validate-fail (${br})`);
    if (!(await chk.chk("PR を作った", () => prn !== null)) || prn === null) return null;
    const run1 = await repo.gh.waitPrRun("wf-validate.yml", br, b1);
    if (!(await chk.chk("wf-validate が実行され、完了した（壊れた Apex）", () => run1 !== null)) || run1 === null)
        return null;
    await chk.chk(
        "wf-validate が失敗した（壊れた Apex。成功してはいけない）",
        async () => (await repo.gh.conclusion(run1)) === "failure",
    );
    const pr = prn;
    await chk.chk("PR に、「検証失敗」のコメントが付いた", () => repo.commentHas(pr, "検証失敗"));
    await chk.chk(`コメントに、失敗したクラス名（${VERIFY_APEX_HELLO}）が出ている`, () =>
        repo.commentHas(pr, VERIFY_APEX_HELLO),
    );

    // 直して push → 再検証が成功する
    if (
        !(await chk.chk("壊れたクラスを直して、push した", () =>
            repo.gh.filePut(br, CLS, HELLO_SET.content(CLS) ?? "", "e2e: 直した"),
        ))
    )
        return null;
    const run2 = await repo.gh.waitPrRun("wf-validate.yml", br, run1);
    if (!(await chk.chk("wf-validate が実行され、完了した（直したあと）", () => run2 !== null)) || run2 === null)
        return null;
    await chk.chk("wf-validate が成功した（直したあと）", async () => (await repo.gh.conclusion(run2)) === "success");
    await chk.chk("PR に、「検証成功」のコメントが付いた", () => repo.commentHas(pr, "検証成功"));

    // 後始末（PR は、マージせずに閉じる。ブランチを削除する）
    await chk.chk("PR とテスト用ブランチを、元に戻した（PR を、マージせずに閉じ、ブランチを削除した）", () =>
        restoreAll.now(),
    );
    return null;
}

export const GITHUB_SCENARIOS: Scenario[] = [
    {
        name: "log-secrets",
        desc: "Actions のログ・PR のコメントに、秘密情報が出ていない（読み取りのみ）",
        writes: "",
        run: logSecrets,
    },
    {
        name: "manual-delete",
        desc: "Secret・Variable を手で削除 → sft project status が見つけ、直し方を示す → 元に戻す（書き込みあり）",
        writes: "Secret（SLACK_BOT_TOKEN）と Variable（SLACK_CHANNEL_ID）を、一時的に削除し、すぐに元に戻します",
        run: manualDelete,
    },
    {
        name: "validate-fail",
        desc: "壊れた Apex の PR で wf-validate が失敗し、コメントが付く → 直すと成功する（ブランチと PR を作り、後で閉じる）",
        writes: "テスト用ブランチ（e2e-vf-時刻）と PR を作り、wf-validate を動かします（組織へは dry-run のみ。マージしない）。終了時に、PR を閉じ、ブランチを削除します",
        run: validateFail,
    },
];
