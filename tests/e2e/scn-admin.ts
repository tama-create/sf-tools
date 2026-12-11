// tests/e2e/scn-admin.ts - e2e のシナリオ（管理者用のクローンで、sft project の管理コマンドを動かすもの）: update-secret・sync-wf
// tests/e2e/scenario.sh の scn_update_secret・scn_sync_wf の移し先（段階 6 の C。doc/stage6-plan.md）。
// 書き込むものは、書き込む前に、元に戻す処理を登録する（scenario-core.ts の Restorer）。
import { join } from "node:path";
import { nativePath } from "./guards.ts";
import { execSft, runOk, runRefused } from "./run-core.ts";
import { delegInput, gitOut } from "./run-project.ts";
import type { Scenario, ScnEnv } from "./scenario-core.ts";

const secretUpdatedAt = async (s: ScnEnv, name: string): Promise<string> =>
    (await s.repo.gh.gh(["api", `repos/${s.repo.repo}/actions/secrets/${name}`, "--jq", ".updated_at"]))?.replace(
        /\s/g,
        "",
    ) ?? "";
const secretNames = async (s: ScnEnv): Promise<string | null> => {
    const out = await s.repo.gh.gh(["secret", "list", "-R", s.repo.repo, "--json", "name", "--jq", ".[].name"]);
    return out === null ? null : `${out.split("\n").filter(Boolean).sort().join(",")},`;
};

// ------------------------------------------------------------------------------
// update-secret: sft project update-secret（B2）。管理者用のクローンから、「1) 秘密鍵」を、sft project create が作った同じ秘密鍵で実行する
//   確認: Secret SF_PRIVATE_KEY の更新日時（updated_at）が進む・Secret の名前の一覧は変わらない・出力に、秘密鍵の中身（PEM の見出し）が出ない・
//         存在しない鍵のパスを渡すと、拒否され（終了コード 0 以外）、更新日時は変わらない
//   書き込み: Secret SF_PRIVATE_KEY を、同じ値で上書きする（値は変わらない。元に戻す必要がない）
// ------------------------------------------------------------------------------
export async function updateSecret(s: ScnEnv): Promise<string | null> {
    const { rc, chk, info } = s;
    const clone = `${info.work}/admin/${info.repoName}`;
    const key = join(rc.homeDir, ".sf-jwt", info.repoName, "server.key");
    if (rc.fs.kind(nativePath(`${clone}/.git`)) === "missing")
        return `管理者用のクローン（${clone}）がありません（run.ts が作ります）`;
    if (!rc.exists(key)) return `秘密鍵（${key}）がありません（sft project create が作るものです）`;
    const before = await secretUpdatedAt(s, "SF_PRIVATE_KEY");
    if (before === "") return "Secret SF_PRIVATE_KEY の更新日時を取得できません（Secret がありません）";
    const namesBefore = await secretNames(s);
    if (namesBefore === null) return "Secret の一覧を取得できません";
    const deleg = delegInput(rc, clone);

    // --- 存在しないパス: 拒否され、更新されない ---
    await chk.chk("存在しない鍵のパスは、拒否された（終了コード 0 以外）", () =>
        runRefused(rc, "sft-update-secret-badpath", clone, ["project", "update-secret"], {
            input: `${deleg}Y\n1\n${info.work}/no-such-dir/server.key\n`,
            tee: false,
        }),
    );
    await chk.chk(
        "拒否されたとき、SF_PRIVATE_KEY は更新されていない",
        async () => (await secretUpdatedAt(s, "SF_PRIVATE_KEY")) === before,
    );

    // --- 同じ秘密鍵で上書き: 更新日時が進む（更新日時は、秒の単位のため、少し待ってから行う）---
    await rc.sleep(Number(rc.env.E2E_SECRET_WAIT ?? "2") * 1000);
    await chk.chk("sft project update-secret で、秘密鍵を、同じ鍵で上書きした", () =>
        runOk(rc, "sft-update-secret-key", clone, ["project", "update-secret"], {
            input: `Y\n1\n${key}\nY\n`,
            tee: false,
        }),
    );
    const after = await secretUpdatedAt(s, "SF_PRIVATE_KEY");
    await chk.chk(
        `SF_PRIVATE_KEY の更新日時が、進んだ（${before} → ${after === "" ? "取得できません" : after}）`,
        () => after !== "" && after > before,
    );
    await chk.chk(
        "Secret の名前の一覧は、変わらない（ほかの Secret を、触っていない）",
        async () => (await secretNames(s)) === namesBefore,
    );
    await chk.chk(
        "出力に、秘密鍵の中身（PEM の見出し）が出ていない",
        () => !(rc.readFile(`${rc.tmp}/sft-update-secret-key.out`) ?? "").includes("BEGIN"),
    );
    return null;
}

// ------------------------------------------------------------------------------
// sync-wf: 管理者用のクローン（admin ブランチ）で、ワークフローを改変 → sft project update-workflows --check が見つける → 雛形の内容に直す
//   （コミット・push はしない）→ 雛形にあるファイルの --remove は拒否される・雛形にない不要なファイルは --remove で消せる（B4）。
//   クローンの中だけ（GitHub・組織へは、書き込まない）。終了時に、クローンの .github/workflows を、元（HEAD）に戻す
// ------------------------------------------------------------------------------
const WF_DIR = ".github/workflows";
const TARGET = "wf-validate.yml";
const OBSOLETE = "e2e-obsolete.yml";

export async function syncWf(s: ScnEnv): Promise<string | null> {
    const { rc, chk, info, restore } = s;
    const clone = `${info.work}/admin/${info.repoName}`;
    const git = (...a: string[]): Promise<string | null> => gitOut(rc, clone, a, nativePath);
    const target = nativePath(`${clone}/${WF_DIR}/${TARGET}`);
    if (rc.fs.kind(nativePath(`${clone}/.git`)) === "missing")
        return `管理者用のクローン（${clone}）がありません（run.ts が作ります）`;
    if (rc.fs.kind(target) === "missing") return `${WF_DIR}/${TARGET} が、クローンにありません`;
    const branch0 = (await git("symbolic-ref", "--short", "HEAD")) ?? "";
    if (["", "main", "staging", "develop"].includes(branch0))
        return `クローンのブランチが、環境ブランチ（または、ブランチの上ではない）です（${branch0 === "" ? "なし" : branch0}）。sft project update-workflows は、環境ブランチでは動きません`;
    if (((await git("status", "--porcelain")) ?? "x") !== "")
        return "管理者用のクローンに、未コミットの変更があります（元に戻せなくなるため、実行しません）";
    const head0 = await git("rev-parse", "HEAD");
    const deleg = delegInput(rc, clone);
    const wf = (label: string, extra: string[], input: string): Promise<number> =>
        execSft(rc, label, clone, ["project", "update-workflows", ...extra], { input: `${deleg}${input}`, tee: false });

    // 改変する前に登録する（途中で止まっても、終了時に、HEAD の状態へ戻し、作った不要なファイルを消す。この 2 つだけ）
    restore.add("管理者用のクローンの .github/workflows（HEAD の状態）", async () => {
        const ok = (await git("checkout", "--", WF_DIR)) !== null;
        rc.removeFile(nativePath(`${clone}/${WF_DIR}/${OBSOLETE}`));
        return ok;
    });

    // --- 1. 改変なし: 差分なし ---
    await chk.chk(
        "改変なしで、sft project update-workflows --check が成功した（差分なし）",
        async () => (await wf("sft-sync-wf-base", ["--check"], "")) === 0,
    );

    // --- 2. 改変 → --check が見つける ---
    rc.appendFile(target, "\n# e2e: sync-wf の改変（雛形と違う）\n");
    await chk.chk("改変したワークフローを、--check が見つけた（終了コード 0 以外）", async () => {
        const code = await wf("sft-sync-wf-drift", ["--check"], "");
        return code !== 0 && code < 125;
    });
    await chk.chk(`差分の表示に、改変したファイル名（${TARGET}）が出た`, () =>
        (rc.readFile(`${rc.tmp}/sft-sync-wf-drift.out`) ?? "").includes(TARGET),
    );

    // --- 3. 雛形の内容に直す（確認に Y。コミット・push はしない）---
    await chk.chk(
        "sft project update-workflows が、雛形の内容で上書きした",
        async () => (await wf("sft-sync-wf-fix", [], "Y\nY\n")) === 0,
    );
    await chk.chk(
        "上書きのあと、--check が成功した（差分なし）",
        async () => (await wf("sft-sync-wf-recheck", ["--check"], "")) === 0,
    );
    await chk.chk(
        "改変が消え、コミット済みの内容と同じに戻った",
        async () => (await git("diff", "--quiet", "--", `${WF_DIR}/${TARGET}`)) !== null,
    );
    await chk.chk("コミットしていない（HEAD が変わらない）", async () => (await git("rev-parse", "HEAD")) === head0);

    // --- 4. --remove: 雛形にあるファイルは拒否され、雛形にないファイルだけ消せる ---
    await chk.chk("雛形にあるワークフローの --remove は、拒否された", async () => {
        const code = await wf("sft-sync-wf-remove-tpl", ["--remove", TARGET], "Y\nY\nY\n");
        return code !== 0 && code < 125;
    });
    await chk.chk("拒否されたファイルは、残っている", () => rc.fs.kind(target) === "file");
    rc.writeFile(nativePath(`${clone}/${WF_DIR}/${OBSOLETE}`), "name: e2e obsolete\non: workflow_dispatch\njobs: {}\n");
    await wf("sft-sync-wf-extra", ["--check"], "");
    await chk.chk(`雛形にないワークフロー（${OBSOLETE}）が、案内に出た`, () =>
        (rc.readFile(`${rc.tmp}/sft-sync-wf-extra.out`) ?? "").includes(OBSOLETE),
    );
    await chk.chk(
        "雛形にないワークフローを、--remove で削除した",
        async () => (await wf("sft-sync-wf-remove-extra", ["--remove", OBSOLETE], "Y\nY\nY\n")) === 0,
    );
    await chk.chk(
        "削除されて、ファイルがない",
        () => rc.fs.kind(nativePath(`${clone}/${WF_DIR}/${OBSOLETE}`)) === "missing",
    );
    await chk.chk(
        "作業ツリーが、きれいに戻っている（コミット・push はしていない）",
        async () => (await git("status", "--porcelain")) === "",
    );
    return null;
}

export const ADMIN_SCENARIOS: Scenario[] = [
    {
        name: "update-secret",
        desc: "sft project update-secret で秘密鍵を同じ鍵で上書き → 更新日時が進む・ほかは変わらない・誤ったパスは拒否される（同じ値で上書き）",
        writes: "Secret SF_PRIVATE_KEY を、同じ秘密鍵で上書きします（値は変わりません。更新日時だけが進みます）",
        run: updateSecret,
    },
    {
        name: "sync-wf",
        desc: "sft project update-workflows が、改変したワークフローを見つけて、雛形に戻す。--remove は、雛形にあるファイルを拒否し、不要なファイルだけ消す（クローンの中だけ）",
        writes: "管理者用のクローンの .github/workflows を、一時的に改変し（wf-validate.yml に 1 行・不要なファイル e2e-obsolete.yml）、sft project update-workflows で直します。GitHub・組織へは書き込みません。終了時に、HEAD の状態へ戻します",
        run: syncWf,
    },
];
