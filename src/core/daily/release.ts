/**
 * sft ci release / sft release: ターゲットファイルから、組織へ検証（既定）またはリリースする。
 *
 * 【使い方】 release [--validate|--dry-run] [-r|--release] [-n|--no-open] [-f|--force] [-t|--target ALIAS] [-j|--json] [-v]
 *   既定は検証モード（sf project deploy start --dry-run）。-r で、実際に組織へ反映する。
 *
 * 【安全ガード】（落とさないこと。doc/dev-reference.md の「共有環境の保護」）
 *   - 本物の GitHub Actions の外では、接続先が予約名（prod / staging / develop / main）なら、検証でも中断する。
 *     名前を付け替えた本番組織も止めるため、組織の種類も確認し、本番・種類を確認できない組織は、中断する（止める側に倒す）
 *   - 本物の Actions の外で、-r（リリース）のとき（sft deploy で確認が済んでいなければ）、確認（Y/N/q）を出す。
 *     確認の前に、ブランチと削除するものを表示する。
 *     AI 操作（SF_TOOLS_AI=1）では、最後の守りとして答えを受け付けず、終了コード 20（確認待ち）で止まる
 *   - 本物の Actions の外では（検証だけでも）、branch_name.txt のブランチが今のブランチと違えば中断する（sft deploy で確認が済んでいれば調べない）。
 *
 * 【処理の流れ】
 *   1. sf が動くことを確かめる 2. 接続先を決める（引数 > SF_TARGET_ORG > sf org display）3. 保護ガード 4. 確認
 *   5. sf-tools/release/branch_name.txt のブランチの deploy-target.txt・remove-target.txt を、checkTargets で検査する
 *   6. \@isTest のテストクラスを検出して表示する（あれば、9 で RunSpecifiedTests にする。マニフェストの作成の前に行う）
 *   7. マニフェストを作る（対象が 1 件もなければ、何もせず 0 で終わる）。反映と削除の両方にあるものがあれば、中断する
 *   8. 削除の対象のうち、組織にないもの（すでに消えたもの）を外す（# \@ignore-missing があれば、しない）
 *      （あれば、9 で --ignore-warnings も付ける）
 *   9. -n でなければ、ブラウザで組織のリリース状況の画面を開いて 5 秒待つ → sf project deploy start を実行する
 * 終了コード: 0 = 成功（対象なしを含む）／ 1 = 中断・失敗／ 20 = 確認待ち（AI 操作）
 *
 * @packageDocumentation
 */

import { isReservedOrgAlias, releaseBranchName } from "../shared/branches.ts";
import { EXIT } from "../shared/exit-codes.ts";
import { getTargetOrg, isRealGithubActions, orgLocalReleaseCheck } from "../shared/org.ts";
import { manifestDropPairs, manifestMissingInOrg, manifestOverlap, manifestPairs } from "../shared/package-xml.ts";
import type { Toolbox } from "../shared/toolbox.ts";
import { checkTargets } from "./check-targets.ts";
import { buildManifest, parseTargetList } from "./manifest-build.ts";
import type { CapabilityRow } from "./metadata-types.ts";

/** リリースが使う部品（可否の表の読み込みなど） */
export type ReleaseDeps = {
    /** 可否の表（なければ null = 可否の確認をしない） */
    loadCapability: () => ReadonlyMap<string, CapabilityRow> | null;
    /** [Y/N/q] の確認。yes のときだけ進む（画面の部品は src/ui/confirm.ts。core は画面を持たない） */
    confirm: (question: string) => Promise<"yes" | "no" | "quit" | "interrupted">;
};

const FOLDERED_TYPES = new Set(["Report", "Dashboard", "Document", "EmailTemplate"]);

/** 組織にある名前の一覧（種類ごと）。取れなければ null（ある、とみなして、削除の対象から外さない） */
async function listOrgNames(box: Toolbox, org: string, type: string): Promise<string[] | null> {
    const r = await box
        .run("sf", ["org", "list", "metadata", "--metadata-type", type, "--target-org", org, "--json"], { input: "" })
        .catch(() => null);
    if (r === null || r.code !== 0) return null;
    try {
        const data = JSON.parse(r.stdout) as { status?: unknown; result?: unknown };
        if (String(data.status) !== "0") return null;
        const items = Array.isArray(data.result) ? data.result : data.result ? [data.result] : [];
        return items.map((i) => String((i as { fullName?: unknown }).fullName ?? "")).filter((n) => n !== "");
    } catch {
        return null;
    }
}

const BRANCH_FILE = "sf-tools/release/branch_name.txt";

/** remove-target.txt の中身を、確認の前に見せるための行（種類の見出しつき。削除するものがなければ空） */
export function removalLines(box: Toolbox, file: string): string[] {
    const lines = (box.files.exists(file) ? box.files.readText(file) : "")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "" && !l.startsWith("#"));
    return lines.some((l) => !l.startsWith("[")) ? lines : [];
}

/** sft release・sft ci release の本体。ターゲットファイルから、組織へ検証またはリリースする。終了コードを返す */
export async function runRelease(
    args: readonly string[],
    box: Toolbox,
    deps: ReleaseDeps,
    /** 呼び出し元（sft deploy）で確認が済んでいる。環境変数では渡せない（外から与えて、確認を飛ばせないように） */
    confirmed = false,
): Promise<number> {
    const log = (level: string, text: string) => box.output.err(`[${level}] ${text}`);
    const die = (text: string): number => {
        log("ERROR", text);
        return EXIT.failure;
    };

    // --- 引数（既定は、最も安全な設定: 検証のみ・ブラウザを開く） ---
    let validate = true;
    let open = true;
    let force = false;
    let target = "";
    let json = false;
    for (let i = 0; i < args.length; i++) {
        const a = args[i] as string;
        if (a === "--validate" || a === "--dry-run") validate = true;
        else if (a === "--release" || a === "-r") validate = false;
        else if (a === "--no-open" || a === "-n") open = false;
        else if (a === "--force" || a === "-f") force = true;
        else if (a === "--json" || a === "-j") json = true;
        else if (a === "--verbose" || a === "-v") continue;
        else if (a === "--target" || a === "-t") {
            const v = args[i + 1] ?? "";
            if (v === "" || v.startsWith("-"))
                return die("-t / --target の値（組織のエイリアス）がない、または - で始まっています。");
            target = v;
            i++;
        } else return die(a.startsWith("--") ? `不明なオプションです: ${a}` : `不明な引数です: ${a}`);
    }
    const extra = json ? ["--json"] : [];

    log("HEADER", "リリース・検証処理を開始します (sft release)");
    const version = await box.run("sf", ["--version"]).catch(() => null);
    if (version === null || version.code !== 0)
        return die("sf（Salesforce CLI）を動かせません。npm 版の sf が必要です。");

    const org = await getTargetOrg(box, target);
    if (org === null) return die("接続先の組織エイリアスを特定できません。");
    log("INFO", `接続先組織: ${org}`);

    // --- 保護組織へのローカル直接実行を禁止（共有環境と本番は、GitHub Actions 専用） ---
    const real = isRealGithubActions(box);
    if (!real) {
        if (isReservedOrgAlias(org)) return die(`${org} は共有環境（予約名）のため、ローカルから実行できません。`);
        const kind = await orgLocalReleaseCheck(box, org);
        if (kind === 1) return die(`${org} は本番組織のため、ローカルから実行できません。`);
        if (kind === 3)
            return die(`${org} は共有環境（本番・staging・develop）の組織のため、ローカルから実行できません。`);
        if (kind === 2) return die(`${org} の組織の種類を確認できないため、ローカルから実行できません。`);
    }

    // --- 対象のブランチ ---
    if (!box.files.exists(BRANCH_FILE)) return die(`ブランチ情報ファイルが見つかりません (${BRANCH_FILE})。`);
    const branch = releaseBranchName(box.files.readText(BRANCH_FILE));
    if (branch === null) return die(`${BRANCH_FILE} のブランチ名が正しくありません。`);
    const dir = `sf-tools/release/${branch}`;

    // --- ローカル: 対象のブランチが今のブランチか（検証だけのときも） ---
    if (!real && !confirmed) {
        const head = await box.run("git", ["symbolic-ref", "--short", "HEAD"]).catch(() => null);
        const current = head?.code === 0 ? head.stdout.trim() : "";
        if (current !== branch)
            return die(
                `${BRANCH_FILE}（${branch}）が、今のブランチ（${current || "不明"}）と違います。sft doctor を実行してください。`,
            );
    }

    // --- ローカルでのリリースの確認 ---
    if (!real && !validate && !confirmed) {
        log("INFO", `反映先の組織: ${org}（ブランチ: ${branch}）`);
        const removals = removalLines(box, `${dir}/remove-target.txt`);
        if (removals.length > 0) {
            log("WARNING", `組織から削除するもの（${dir}/remove-target.txt）:`);
            for (const l of removals) log("WARNING", `  ${l}`);
        }
        if (force)
            log("WARNING", "--force（--ignore-conflicts）が指定されています。コンフリクトは強制上書きされます。");
        if (box.env("SF_TOOLS_AI") === "1") {
            box.output.err(
                "[確認待ち] (名前なし): リリースを実行します（実際に、組織へ反映されます）。続行しますか？（sft release は最後の守りなので、AI 操作では答えを受け付けません。人が実行してください）",
            );
            return EXIT.needAnswer;
        }
        const answer = await deps.confirm("リリースを実行します（実際に、組織へ反映されます）。続行しますか？");
        if (answer !== "yes") return die("中断しました。");
    }

    // --- パス ---
    const deployList = `${dir}/deploy-target.txt`;
    const removeList = `${dir}/remove-target.txt`;
    const deployXml = `${dir}/package.xml`;
    const removeXml = `${dir}/destructiveChanges.xml`;
    log("INFO", `リリース処理開始 (Target: ${org}, Branch: ${branch})`);

    // --- CHECK ---
    box.files.makeDir(dir);
    for (const f of [deployList, removeList]) {
        if (!box.files.exists(f)) return die(`ターゲットファイルが見つかりません: ${f}`);
    }
    if (checkTargets(box, deployList, removeList, deps.loadCapability()) > 0)
        return die("ターゲットファイルの検証（sft check）でエラーがありました。");
    log("SUCCESS", "対象リストの確認完了");

    // --- MANIFEST ---
    const tests: string[] = [];
    for (const item of parseTargetList(box.files.readText(deployList))) {
        if (item.kind !== "source-dir" || !item.value.endsWith(".cls") || !box.files.exists(item.value)) continue;
        if (!box.files.readText(item.value).toLowerCase().includes("@istest")) continue;
        const name = (item.value.split("/").pop() as string).replace(/\.cls$/, "");
        tests.push(name);
        log("INFO", `  テストクラス検出: ${name}`);
    }
    if (tests.length > 0) log("INFO", `テストクラス合計: ${tests.length}件 → --tests に自動設定します`);
    const built = await buildManifest(box, ".", dir, dir, extra);
    if (built.kind === "nochange") {
        log("WARNING", `デプロイ対象がありません。${deployList} または ${removeList} にパスを記入してください。`);
        log("SUCCESS", "デプロイ対象なし。正常終了します。");
        return EXIT.ok;
    }
    if (built.kind === "error") {
        log("ERROR", built.message);
        return die("マニフェスト生成に失敗しました。");
    }
    log("SUCCESS", "マニフェスト生成完了");
    let destructive = built.destructiveXml;

    // 反映と削除の両方に同じものがあれば、止める（先に消して、反映で作り直す。項目なら、データだけが黙って消える）
    if (destructive !== null) {
        const overlap = manifestOverlap(built.packageXml, destructive);
        if (overlap.length > 0) {
            log("ERROR", "反映（package.xml）と削除（destructiveChanges.xml）の両方に、同じものがあります:");
            for (const item of overlap) log("ERROR", `  ${item}`);
            log(
                "ERROR",
                "このまま進めると、削除のあとの反映で、作り直されます（項目なら、中のデータだけが消えます）。",
            );
            log(
                "ERROR",
                "deploy-target.txt に書いたオブジェクトの本体（*.object-meta.xml）やフォルダは、配下の項目などを、すべて反映に含めます。",
            );
            return die("マニフェスト生成に失敗しました。");
        }
    }

    // --- PRUNE: 削除の対象のうち、組織にないものを外す（remove-target.txt に「# @ignore-missing」があれば、しない） ---
    const pruned: string[] = [];
    const report = (summary: boolean): void => {
        if (pruned.length === 0) return;
        log(
            "WARNING",
            `組織（${org}）にないため、削除の対象から外しました（すでに消えているもの）: ${pruned.length} 件`,
        );
        for (const p of pruned) log("WARNING", `  ${p}`);
        log(
            "WARNING",
            "  remove-target.txt の [members] の名前の書き間違いも、ここに出ます。消したいものが、ここにないかを確かめてください。",
        );
        const summaryFile = box.env("GITHUB_STEP_SUMMARY");
        if (summary && summaryFile) {
            try {
                box.files.appendText(
                    summaryFile,
                    `### 削除の対象から外したもの（組織 ${org} にないため）\n\n${pruned.map((p) => `- \`${p}\``).join("\n")}\n\nremove-target.txt の [members] の名前の書き間違いも、ここに出ます。\n\n`,
                );
            } catch {
                // 要約に書けなくても、リリースは進める
            }
        }
    };
    const ignoreMissing = /^\s*#\s*@ignore-missing/m.test(box.files.readText(removeList));
    if (destructive !== null && !ignoreMissing) {
        log("INFO", `削除の対象が、組織（${org}）にあるかを確かめます...`);
        const names = new Map<string, string[] | null>();
        for (const type of new Set(manifestPairs(destructive).map((p) => p.slice(0, p.indexOf(":"))))) {
            if (FOLDERED_TYPES.has(type)) continue;
            log("CMD", `[sft release] sf org list metadata --metadata-type ${type} --target-org ${org} --json`);
            const list = await listOrgNames(box, org, type);
            if (list === null)
                log(
                    "WARNING",
                    `  ${type}: 組織にあるかを確かめられませんでした（一覧が取れません）。削除の対象から外しません。`,
                );
            names.set(type, list);
        }
        const missing = manifestMissingInOrg(destructive, (type) => names.get(type) ?? null);
        if (missing.length === 0) {
            log("SUCCESS", "削除の対象は、すべて組織にあります（確かめられなかったものは、上の WARNING）。");
        } else {
            destructive = manifestDropPairs(destructive, missing);
            box.files.writeText(removeXml, destructive);
            pruned.push(...missing);
            report(true);
            if (!destructive.includes("<members>")) {
                box.files.removeFile(removeXml);
                destructive = null;
                log(
                    "INFO",
                    "削除の対象が、すべて組織にないため、削除は行いません（--pre-destructive-changes を付けません）。",
                );
                if (!built.packageXml.includes("<members>")) {
                    log(
                        "SUCCESS",
                        "反映・削除するものがありません（削除の対象は、すべて組織にありません）。正常終了します。",
                    );
                    return EXIT.ok;
                }
            }
        }
    }

    // Actions のログには確認の表示が出ないため、何を消すかを、ここで必ず残す（sf の出力には、消すものの名前が出ない）
    if (destructive !== null) {
        for (const item of manifestPairs(destructive)) log("INFO", `  削除するもの: ${item}`);
    }

    // --- RELEASE ---
    const deploy = ["project", "deploy", "start", "--target-org", org, "--manifest", deployXml, ...extra];
    if (destructive !== null) deploy.push("--pre-destructive-changes", removeXml);
    if (force) deploy.push("--ignore-conflicts");
    if (ignoreMissing) {
        deploy.push("--ignore-warnings");
        log(
            "INFO",
            "remove-target.txt に @ignore-missing があるため、存在しない削除対象は、エラーにしません（--ignore-warnings）",
        );
    }
    if (tests.length > 0) {
        deploy.push("--test-level", "RunSpecifiedTests", ...tests.flatMap((t) => ["--tests", t]));
        log("INFO", `テスト実行: --test-level RunSpecifiedTests ${tests.map((t) => `--tests ${t}`).join(" ")}`);
    }
    if (validate) {
        log("INFO", "検証モード (Dry-Run) を開始します");
        deploy.push("--dry-run");
    } else {
        log("INFO", "組織へのリリースを実行します！");
    }
    if (open) {
        log("INFO", "リリース状況画面をブラウザで表示します...");
        await box
            .run("sf", ["org", "open", "--target-org", org, "--path", "lightning/setup/DeployStatus/home", ...extra])
            .catch(() => null);
        log("INFO", "ブラウザ描画待機 (5秒)");
        await box.clock.sleep(5000);
    }
    const result = await box
        .run("sf", deploy, { onChunk: (text) => box.output.out(text.replace(/\n$/, "")) })
        .catch(() => null);
    report(false); // 外したものは、最後にもう一度表示する（デプロイの出力の上に流れて、見落とさないように）
    if (result === null || result.code !== 0) return die("Salesforce へのデプロイ/検証の実行に失敗しました。");
    log("SUCCESS", "デプロイ/検証が完了しました。");
    return EXIT.ok;
}
