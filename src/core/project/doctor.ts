/**
 * sft doctor: 手元の準備と確認（architecture.md 2.4.1）。止めるのは設定ファイルがないときだけで、ほかは警告して続ける。
 *   1. sf-tools/config/metadata.txt・branches.txt がなければ止める（プロジェクトの破損。生成はしない）
 *   2. sf の確認（npm 版か: sf --version の終了コード。入れ替えが途中で切れた印も表示）・Java 17 以上の確認（警告のみ）。どちらも Actions 上は省く。
 *      sf が入っていないときは、何も出さない（使うコマンドの側で失敗する）。
 *      Java の成功は、記録のファイル（~/.sf-tools-java-check）に、調べたもの（java の場所と PATH）を書き、同じなら 24 時間は確認を省く
 *      （失敗は記録せず、毎回確認する）。sf は、毎回確かめる
 *   3. フック: 入っているものが、この版のフックと違えば入れ直す（sft の凍結した入口がない・core.hooksPath や独自のフックがあるときは、入れない）
 *   4. release/ と release/<ブランチ>/（deploy-target.txt・remove-target.txt・README.md。あるものは上書きしない）と branch_name.txt。
 *      main では release/<ブランチ>/ を作らず、branch_name.txt も書き換えない（前のブランチ名が残る）。detached HEAD では、何も作らない
 *   5. LWC の部品（force-* の package.json）: node_modules/.package-lock.json が package-lock.json より古ければ、PC に 1 つの共有の道具をつなぐ
 *      （条件は src/io/shared-tools.ts。新しいクローンで、依存が雛形のままのとき）。つなげなければ npm install
 * sft（引数なし）の起動では、フックと release/ だけを先に済ませ（runDoctorQuick）、sf・Java の確認と 5 は、ランチャーの裏で並べて動かす（runDoctorSlow）。
 * 不明なオプションは、終了コード 1（-v・--verbose は受け付けるだけ）。
 * 版は固定: ここでは、sft 自身も CLI も更新しない（architecture.md 1.2 の 4。パソコンの sft を固定した版にそろえるのは、src/commands/start.ts）。環境変数: SF_TOOLS_SKIP_JAVA_CHECK=1（Java の確認を省く）・SF_TOOLS_JAVA_MIN_MAJOR（Java の最低の版。既定 17）。
 *
 * @packageDocumentation
 */

import type { Toolbox } from "../shared/toolbox.ts";
import { foreignHooksPath, HOOK_ENTRY, HOOK_MARKER, hookScript, runHookInstall } from "./hook-install.ts";

/** sft doctor が使う部品（雛形の場所・OS・実行できるかの確認など） */
export type DoctorDeps = {
    /** config/install/release/ の場所（雛形のコピー元） */
    releaseTemplateDir: string;
    /** 更新時刻（エポックのミリ秒）。なければ 0 */
    mtime: (path: string) => number;
    /** 今の node の絶対パス（フックに書く） */
    nodePath: string;
    makeExecutable: (path: string) => void;
    /** win32 / darwin / linux など（Java の案内を分ける） */
    platform: string;
    /** sf の入れ替えが途中で切れた印のファイル（~/.sf-tools-sf-broken） */
    sfBrokenMark: string;
    /** 実行できるファイルか（JAVA_HOME/bin/java） */
    isExecutable: (path: string) => boolean;
    /** Java の確認の成功の記録（24 時間、確認を省く）。省くと、毎回確認する */
    javaCheckStamp?: string;
    /** 今のフォルダに、PC に 1 つの共有の道具をつなぐ。つないだら true。省くと、つながない */
    linkTools?: () => Promise<boolean>;
};

const DAY_MS = 86_400_000;

/** 記録が、同じものについて 24 時間以内の成功か */
function recentlyOk(box: Toolbox, deps: Pick<DoctorDeps, "mtime">, stamp: string | undefined, key: string): boolean {
    if (stamp === undefined || !box.files.exists(stamp)) return false;
    try {
        return box.files.readText(stamp) === key && box.clock.now().getTime() - deps.mtime(stamp) < DAY_MS;
    } catch {
        return false;
    }
}

function rememberOk(box: Toolbox, stamp: string | undefined, key: string): void {
    if (stamp === undefined) return;
    try {
        box.files.writeText(stamp, key);
    } catch {
        // 書けなくても続ける（次回も確認するだけ）
    }
}

/** java -version の出力から、主なバージョン（1.8.0_351 → 8・17.0.2 → 17・17-ea → 17）。読めなければ null */
export function javaMajor(output: string): number | null {
    const m = /version "([^"]*)"/.exec(output.replace(/\r/g, ""));
    if (!m) return null;
    let ver = m[1] as string;
    if (/^1\./.test(ver)) ver = ver.slice(2);
    const n = /^(\d+)/.exec(ver);
    return n ? Number(n[1]) : null;
}

function javaGuidance(box: Toolbox, min: number, platform: string, level: "WARNING" | "ERROR"): void {
    const w = (s: string): void => box.output.err(`[${level}] ${s}`);
    w("  このままだと、Apex の言語サーバーが起動せず、VS Code に「telemetry handler is null」などのエラーが出ます。");
    w(
        `  対処: JDK ${min} 以上（例: Microsoft OpenJDK ${min}）をインストールし、環境変数 JAVA_HOME に、そのフォルダを設定してください。`,
    );
    if (platform === "win32") {
        w("    管理者権限が使えないときは、zip 版を展開し、ユーザーの環境変数に設定できます（管理者権限は不要）。");
        w(
            `      例: setx JAVA_HOME 'C:\\Users\\（ユーザー名）\\tools\\jdk-${min}'（設定後に開く、新しいターミナルと VS Code から有効）`,
        );
    } else if (platform === "darwin") {
        w(
            `    macOS: ~/.zshrc に export JAVA_HOME=$(/usr/libexec/java_home -v ${min}) を書き、ターミナルを開き直してください。`,
        );
    } else {
        w("    ~/.bashrc などに export JAVA_HOME=（JDK のフォルダ）を書き、ターミナルを開き直してください。");
    }
    w(
        "  VS Code の設定（salesforcedx-vscode-apex.java.home）で別の JDK を指していて、この確認を省くときは、環境変数 SF_TOOLS_SKIP_JAVA_CHECK=1 を設定します。",
    );
}

async function checkSf(box: Toolbox, deps: DoctorDeps): Promise<void> {
    if (box.files.exists(deps.sfBrokenMark)) {
        box.output.err("[WARNING] Salesforce CLI の入れ替えが、途中で切れています（sft update-cli が見つけました）:");
        for (const line of box.files.readText(deps.sfBrokenMark).split("\n")) {
            // 表示を崩す制御文字を除く
            const clean = [...line].filter((ch) => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f).join("");
            if (clean !== "") box.output.err(`[WARNING]   ${clean}`);
        }
        box.output.err(
            "[WARNING]   直し方: 退避された元の版（.cli-* のフォルダ）を cli に名前を戻すか、npm install -g @salesforce/cli で入れ直してください",
        );
    }
    const r = await box.run("sf", ["--version"]).catch(() => null);
    if (r === null) return; // sf が入っていない（各コマンドの確認が扱う）
    if (r.code === 0) return;
    box.output.err(
        `[ERROR] sf（Salesforce CLI）の終了コードが 0 ではありません（sf --version: 終了コード ${r.code}）。`,
    );
    const first = r.output.split("\n")[0] ?? "";
    if (first !== "") box.output.err(`[ERROR]   出力: ${first}`);
    box.output.err(
        "[ERROR]   SF-TOOLS は、npm 版の Salesforce CLI を前提としています（Windows の公式インストーラー版は、成功しても終了コード 1 になります）。",
    );
    box.output.err(
        "[ERROR]   対処: インストーラー版をアンインストールし、npm install -g @salesforce/cli で入れ直してください。",
    );
}

/**
 * Java が min 以上か（SF_TOOLS_SKIP_JAVA_CHECK=1 で省く）。足りなければ、案内を level で出して false。sft project create は ERROR で使う。
 * mtime と javaCheckStamp を渡すと、24 時間以内の成功の記録があれば確かめない
 */
export async function checkJava(
    box: Toolbox,
    deps: Pick<DoctorDeps, "platform" | "isExecutable"> & Partial<Pick<DoctorDeps, "mtime" | "javaCheckStamp">>,
    level: "WARNING" | "ERROR" = "WARNING",
): Promise<boolean> {
    if (box.env("SF_TOOLS_SKIP_JAVA_CHECK") === "1") return true;
    const e = (s: string): void => box.output.err(`[${level}] ${s}`);
    const min = Number.parseInt(box.env("SF_TOOLS_JAVA_MIN_MAJOR") ?? "17", 10) || 17;
    const home = box.env("JAVA_HOME") ?? "";
    // Windows の実体は java.exe（シェルの -x は .exe を補うが、Node の確認は補わない）
    const homeJava = deps.platform === "win32" ? `${home}/bin/java.exe` : `${home}/bin/java`;
    const java = home !== "" && deps.isExecutable(homeJava) ? homeJava : "java";
    // 同じ java の場所・同じ PATH なら、同じ Java とみなす
    const stamp = deps.mtime ? deps.javaCheckStamp : undefined;
    const key = `${java}\n${box.env("PATH") ?? ""}`;
    if (deps.mtime && recentlyOk(box, { mtime: deps.mtime }, stamp, key)) return true;
    const r = await box.run(java, ["-version"]).catch(() => null);
    if (r === null) {
        e(`Java が見つかりません。Salesforce の Apex 拡張（VS Code）は、Java ${min} 以上が必要です。`);
        javaGuidance(box, min, deps.platform, level);
        return false;
    }
    const major = javaMajor(r.output);
    if (major === null) {
        e(`Java のバージョンを判定できませんでした（${java}）。Apex 拡張は、Java ${min} 以上が必要です。`);
        javaGuidance(box, min, deps.platform, level);
        return false;
    }
    if (major < min) {
        e(`Java ${major} が使われます（${java}）。Salesforce の Apex 拡張（VS Code）は、Java ${min} 以上が必要です。`);
        javaGuidance(box, min, deps.platform, level);
        return false;
    }
    rememberOk(box, stamp, key);
    return true;
}

/** フック: 入っているものが、この版のフックと違えば入れ直す（sft project create も使う） */
export async function setupHooks(box: Toolbox, deps: Pick<DoctorDeps, "nodePath" | "makeExecutable">): Promise<void> {
    if (!box.files.exists(HOOK_ENTRY)) {
        box.output.err(
            "[INFO] このフォルダの sf-tools/ には sft が入っていないため、Git のフックは入れません（開発は、sft job で作るフォルダで行います）。",
        );
        return;
    }
    const same = (["pre-commit", "pre-push"] as const).every((w) => {
        const p = `.git/hooks/${w}`;
        return box.files.exists(p) && box.files.readText(p) === hookScript(w, deps.nodePath);
    });
    // 独自のフックの置き場所（husky など）を設定しているプロジェクトは、勝手に外さない（入れてあっても、動かないことは知らせる）
    const configured = await foreignHooksPath(box);
    if (configured !== "") {
        box.output.err(
            `[WARNING] core.hooksPath（${configured}）があるため、sft のフックは動きません（使うときは sft hook install）。`,
        );
        return;
    }
    if (same) return;
    // sft が入れたのではないフックは、勝手に上書きしない
    const custom = (["pre-commit", "pre-push"] as const)
        .map((w) => `.git/hooks/${w}`)
        .filter((p) => box.files.exists(p) && !box.files.readText(p).includes(HOOK_MARKER));
    if (custom.length > 0) {
        box.output.err(
            `[WARNING] 独自の Git フックがあるため、sft のフックは入れません: ${custom.join("・")}（上書きしてよければ sft hook install）`,
        );
        return;
    }
    if ((await runHookInstall(box, deps)) !== 0)
        box.output.err("[WARNING] Git フックのインストールに失敗しました（続行します）");
}

/** release/ と release/<ブランチ>/ の準備（sft project create も使う） */
export async function setupReleaseDir(box: Toolbox, deps: Pick<DoctorDeps, "releaseTemplateDir">): Promise<void> {
    const r = await box.run("git", ["symbolic-ref", "-q", "--short", "HEAD"]).catch(() => null);
    const branch = r !== null && r.code === 0 ? r.stdout.trim() : "";
    if (branch === "") {
        box.output.err(
            "[WARNING] 現在のブランチ名を取得できませんでした（detached HEAD など）。リリース管理ディレクトリの準備をスキップします。",
        );
        return;
    }
    const { files } = box;
    // 作れなくても、警告にして続ける
    try {
        files.makeDir("sf-tools/release");
    } catch {
        box.output.err("[WARNING] sf-tools/release を作れませんでした（続行します）");
        return;
    }
    if (branch === "main") return; // main はリリースの対象外
    const dir = `sf-tools/release/${branch}`;
    try {
        files.makeDir(dir);
    } catch {
        box.output.err(`[WARNING] ${dir} を作れませんでした（続行します）`);
        return;
    }
    try {
        for (const name of ["deploy-target.txt", "remove-target.txt", "README.md"]) {
            // あるものは上書きしない（書いた内容を消さないため）
            if (!files.exists(`${dir}/${name}`))
                files.writeText(`${dir}/${name}`, files.readText(`${deps.releaseTemplateDir}/${name}`));
        }
        files.writeText("sf-tools/release/branch_name.txt", `${branch}\n`);
    } catch {
        box.output.err("[WARNING] リリース管理ディレクトリの準備に失敗しました（続行します）");
        return;
    }
    box.output.err(`[INFO] ブランチ: ${branch} / branch_name.txt を保存しました`);
}

async function npmInstall(box: Toolbox, deps: DoctorDeps): Promise<void> {
    if (!box.files.exists("package.json")) return;
    const lock = deps.mtime("package-lock.json");
    if (lock > 0 && deps.mtime("node_modules/.package-lock.json") >= lock) return;
    if (deps.linkTools !== undefined && (await deps.linkTools())) return;
    box.output.err("[INFO] npm install を実行します...");
    const r = await box.run("npm", ["install"]).catch(() => null);
    if (r === null || r.code !== 0) box.output.err("[WARNING] npm install に失敗しました（続行します）");
}

function hasConfig(box: Toolbox): boolean {
    for (const cfg of ["sf-tools/config/metadata.txt", "sf-tools/config/branches.txt"]) {
        if (!box.files.exists(cfg)) {
            box.output.err(`[ERROR] 設定ファイルが見つかりません: ${cfg}`);
            return false;
        }
    }
    return true;
}

async function checkTools(box: Toolbox, deps: DoctorDeps): Promise<void> {
    if (box.env("GITHUB_ACTIONS") === "true") return;
    await checkSf(box, deps);
    await checkJava(box, deps);
}

/** 手元の準備のうち、すぐ終わり、ランチャーの前に要る分（設定ファイルの有無・フック・release/）。終了コードを返す */
export async function runDoctorQuick(box: Toolbox, deps: DoctorDeps): Promise<number> {
    if (!hasConfig(box)) return 1;
    await setupHooks(box, deps);
    await setupReleaseDir(box, deps);
    return 0;
}

/** 手元の準備のうち、時間のかかる分（sf・Java の確認と、LWC の部品）。並べて動かす。ランチャーの裏で動かす */
export async function runDoctorSlow(box: Toolbox, deps: DoctorDeps): Promise<void> {
    await Promise.all([checkTools(box, deps), npmInstall(box, deps)]);
}

/** sft doctor の本体。手元の準備と確認をする（止めるのは設定ファイルがないときだけ）。終了コードを返す */
export async function runDoctor(args: readonly string[], box: Toolbox, deps: DoctorDeps): Promise<number> {
    const rest = args.filter((a) => a !== "-v" && a !== "--verbose");
    if (rest.length > 0) {
        box.output.err(`[ERROR] 不明なオプションです: ${rest[0]}`);
        return 1;
    }
    if (!hasConfig(box)) return 1;
    await checkTools(box, deps);
    await setupHooks(box, deps);
    await setupReleaseDir(box, deps);
    await npmInstall(box, deps);
    box.output.out("[SUCCESS] 手元の準備と確認が完了しました。");
    return 0;
}
