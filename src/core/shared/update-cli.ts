/**
 * sft update-cli: npm・Salesforce CLI・Git（Windows のみ）・SF-TOOLS（全体の sft）を最新にする。人が単独で動かす（architecture.md 1.2 の 4。
 * 自動では動かさない）。どの手順が失敗しても続け、最後に、更新できなかったものを一覧する（終了コードは 0。不明なオプションだけは 1）。
 * ただし、npm の最新版が今の Node に合わず入れられないとき（Not compatible）は、一覧に入れず、「すべてのアップデートが完了しました」になる。
 *   0. sf の更新のロック（~/.sf-tools-upgrade.lock。sft log が、あるあいだ sf を呼ばずに待つ）を取る。ほかが動いていれば何もせずに終わる（一覧なし。0）
 *   1. npm: 今の版と最新が違えば npm install -g npm\@latest（--dry-run は使わない: npm/cli#9800）。「Not compatible」は Node の更新の案内だけ
 *   2. sf: 先に、npm の置き場所の \@salesforce/ の下に、入れ替えが途中で切れた跡がないかを見る（あれば更新せず、印のファイルに書く。
 *      自動では直さない）。npm 版なら、同じ版と確かめられたとき以外は npm install -g \@salesforce/cli\@latest
 *      （同じ版の入れ直しはしない。版か最新の版が読めないときも入れる）。それ以外は sf update
 *   3. SF-TOOLS: 全体の sft（npm で入れたもの）が、公開中の安定版（latest）より古ければ入れ替える（self-update.ts の replaceGlobalSft）。
 *      npm で入れた sft がないとき（npm link など）は、何もしない。プロジェクトに固定した版は変えない（上げるのは sft project upgrade）
 *   4. Git: Windows だけ git update-git-for-windows --yes
 *
 * @packageDocumentation
 */
import { PACKAGE_NAME } from "./delegate.ts";
import { isNewer } from "./new-version.ts";
import { globalSft, replaceGlobalSft } from "./self-update.ts";
import type { Toolbox } from "./toolbox.ts";

/** update-cli が使う部品（ロックの取得など） */
export type UpdateCliDeps = {
    /** ロックを取る。ok = 取れた・busy = ほかが動いている（PID）・unwritable = 書けない（ロックなしで続ける） */
    acquireLock: () => { kind: "ok" } | { kind: "busy"; pid: string } | { kind: "unwritable" };
    releaseLock: () => void;
    /** フォルダに書き込めるか（一時ファイルを作って確かめる） */
    dirWritable: (path: string) => boolean;
    /** 入れ替えが途中で切れた跡の印のファイル（~/.sf-tools-sf-broken） */
    sfBrokenMark: string;
    /** ホームフォルダ（全体の sft の入れ替えで、npm を動かす場所） */
    home: string;
    platform: string;
};

async function tryRun(box: Toolbox, cmd: string, args: string[]) {
    return box.run(cmd, args).catch(() => null);
}

/** npm の置き場所の @salesforce/ の下の、入れ替えが途中で切れた跡（退避の残り .cli-* と、中身の欠けた cli/） */
export function sfInterruptedTraces(box: Toolbox, root: string): string[] {
    const base = `${root}/@salesforce`;
    if (root === "" || !box.files.isDir(base)) return [];
    const traces = box.files
        .listDir(base)
        .filter((n) => n.startsWith(".cli-") && box.files.isDir(`${base}/${n}`))
        .map((n) => `${base}/${n}`);
    const cli = `${base}/cli`;
    if (box.files.isDir(cli) && (!box.files.exists(`${cli}/package.json`) || !box.files.exists(`${cli}/bin/run.js`)))
        traces.push(cli);
    return traces;
}

/** sft update-cli の本体。npm・Salesforce CLI・SF-TOOLS・Git を更新する。失敗しても続け、最後に一覧する。終了コードは 0 */
export async function runUpdateCli(args: readonly string[], box: Toolbox, deps: UpdateCliDeps): Promise<number> {
    const rest = args.filter((a) => a !== "-v" && a !== "--verbose");
    if (rest.length > 0) {
        box.output.err(`[ERROR] 不明なオプションです: ${rest[0]}`);
        return 1;
    }
    const info = (s: string): void => box.output.err(`[INFO] ${s}`);
    const warn = (s: string): void => box.output.err(`[WARNING] ${s}`);
    const lock = deps.acquireLock();
    if (lock.kind === "busy") {
        info(`ほかの sft update-cli（PID ${lock.pid}）が動いているため、何もせずに終わります。`);
        return 0;
    }
    if (lock.kind === "unwritable") warn("sf の更新のロックを書けません。続行します。");
    const failed: string[] = [];
    const prefixHint = async (): Promise<void> => {
        const p = (await tryRun(box, "npm", ["config", "get", "prefix"]))?.stdout.trim() ?? "";
        if (p !== "" && box.files.isDir(p) && !deps.dirWritable(p)) {
            warn(
                `npm のインストール先（${p}）に書き込めません。自分のフォルダに変えると、管理者権限なしで更新できます（npm config set prefix <自分のフォルダ>。sf は入れ直しが必要）`,
            );
        }
    };
    try {
        // 1. npm
        info("npm を確認します...");
        const npmCur = await tryRun(box, "npm", ["--version"]);
        if (npmCur === null) {
            warn("npm が見つかりません。Node.js のインストールを確認してください。");
            failed.push("npm");
        } else {
            const cur = npmCur.code === 0 ? npmCur.stdout.trim() : "";
            const latest = await tryRun(box, "npm", ["view", "npm", "version"]);
            const next = latest !== null && latest.code === 0 ? latest.stdout.trim() : "";
            if (cur === "" || next === "") {
                warn("npm の版を確認できませんでした（続行します）");
                failed.push("npm");
            } else if (cur === next) {
                info(`npm は最新です（${cur}）`);
            } else {
                info(`npm を ${cur} から ${next} に更新します（npm install -g npm@latest）...`);
                const r = await tryRun(box, "npm", ["install", "-g", "npm@latest"]);
                if (r !== null && r.code === 0) {
                    box.output.err(`[SUCCESS] npm を更新しました（${next}）`);
                } else if (r?.output.includes("Not compatible")) {
                    const node = (await tryRun(box, "node", ["--version"]))?.stdout.trim() ?? "";
                    info(
                        `npm の最新版（${next}）は、今の Node（${node}）では入れられません。現在の npm（${cur}）のままにします`,
                    );
                    info(
                        deps.platform === "win32"
                            ? "更新するには、Node を更新してください（winget upgrade --id OpenJS.NodeJS.LTS。管理者の確認画面が 1 回出ます）"
                            : "更新するには、Node を更新してください（お使いのパッケージマネージャーで）",
                    );
                } else {
                    warn("npm のアップデートに失敗しました（続行します）。npm の出力の末尾:");
                    for (const line of (r?.output ?? "").replace(/\n$/, "").split("\n").slice(-5)) warn(`  ${line}`);
                    await prefixHint();
                    failed.push("npm");
                }
            }
        }

        // 2. Salesforce CLI
        info("Salesforce CLI をアップデートします...");
        const rootR = npmCur === null ? null : await tryRun(box, "npm", ["root", "-g"]);
        const root = rootR !== null && rootR.code === 0 ? rootR.stdout.trim() : "";
        const traces = sfInterruptedTraces(box, root);
        if (traces.length > 0) {
            try {
                box.files.writeText(deps.sfBrokenMark, `${traces.join("\n")}\n`);
            } catch {
                warn(`印のファイルを書けません（${deps.sfBrokenMark}）。起動の画面には出ません。`);
            }
            warn("Salesforce CLI の入れ替えが、前回の途中で切れた跡があります。更新しません:");
            for (const t of traces) warn(`  ${t}`);
            warn(
                "  直し方: 退避された元の版（.cli-* のフォルダ）を cli に名前を戻す（中身の欠けた cli は、別の場所へよける）か、",
            );
            warn("  npm install -g @salesforce/cli で入れ直してください。直したら、sf --version で確かめます");
            failed.push("Salesforce CLI");
        } else {
            if (root !== "") box.files.removeFile(deps.sfBrokenMark); // 跡がなくなった（直った）→ 印を消す
            const sfv = await tryRun(box, "sf", ["--version"]);
            if (sfv === null) {
                warn("sf コマンドが見つかりません。Salesforce CLI のインストールを確認してください。");
                failed.push("Salesforce CLI");
            } else {
                const ls =
                    npmCur === null ? null : await tryRun(box, "npm", ["ls", "-g", "@salesforce/cli", "--depth=0"]);
                if (ls !== null && ls.code === 0) {
                    const sfCur = /@salesforce\/cli@([0-9][0-9A-Za-z.+-]*)/.exec(ls.stdout)?.[1] ?? "";
                    const sfNew =
                        ((await tryRun(box, "npm", ["view", "@salesforce/cli", "version"]))?.stdout.trim() ?? "").split(
                            "\n",
                        )[0] ?? "";
                    if (sfCur !== "" && sfCur === sfNew) {
                        info(`Salesforce CLI は最新です（${sfCur}）`);
                    } else {
                        const r = await tryRun(box, "npm", ["install", "-g", "@salesforce/cli@latest"]);
                        if (r === null || r.code !== 0) {
                            warn("Salesforce CLI のアップデートに失敗しました（続行します）");
                            await prefixHint();
                            failed.push("Salesforce CLI");
                        }
                    }
                } else {
                    const r = await tryRun(box, "sf", ["update"]);
                    if (r === null || r.code !== 0) {
                        warn("Salesforce CLI のアップデートに失敗しました（続行します）");
                        failed.push("Salesforce CLI");
                    }
                }
            }
        }

        // 3. SF-TOOLS（全体の sft）
        if (npmCur !== null) {
            info("SF-TOOLS を確認します...");
            const mine = await globalSft(box, deps.home);
            const view =
                mine && (await box.run("npm", ["view", PACKAGE_NAME, "version"], { cwd: deps.home }).catch(() => null));
            const newest = view?.code === 0 ? view.stdout.trim() : "";
            if (mine === null) info("SF-TOOLS は、npm install -g で入れたものがないので、そのままにします");
            else if (!/^\d+\.\d+\.\d+$/.test(newest)) {
                warn("SF-TOOLS の最新の版を確認できませんでした（続行します）");
                failed.push("SF-TOOLS");
            } else if (!isNewer(newest, mine.version)) info(`SF-TOOLS は最新です（${mine.version}）`);
            else {
                info(`SF-TOOLS を ${mine.version} から ${newest} に更新します...`);
                const problem = await replaceGlobalSft(box, deps, mine.folder, newest);
                if (problem === null) box.output.err(`[SUCCESS] SF-TOOLS を更新しました（${newest}）`);
                else {
                    warn(`SF-TOOLS のアップデートに失敗しました（${problem}。続行します）`);
                    await prefixHint();
                    failed.push("SF-TOOLS");
                }
            }
        }

        // 4. Git（最後。Windows では GUI のインストーラーが起動する）
        info("Git をアップデートします...");
        if (deps.platform === "win32") {
            const r = await tryRun(box, "git", ["update-git-for-windows", "--yes"]);
            if (r === null || r.code !== 0) {
                warn("Git のアップデートに失敗しました（続行します）");
                failed.push("Git");
            }
        } else {
            info("Git のアップデートはパッケージマネージャーで行ってください（スキップ）");
        }
    } finally {
        if (lock.kind === "ok") deps.releaseLock();
    }
    if (failed.length > 0) warn(`更新できなかったものがあります: ${failed.join("、")}`);
    else box.output.err("[SUCCESS] すべてのアップデートが完了しました");
    return 0;
}
