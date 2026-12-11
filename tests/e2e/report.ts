// tests/e2e/report.ts - e2e の、検査・記録・表示の部品（秘密の検査・検証の記録の 1 行・前回残したフォルダ探し・失敗したログの整形）。
// tests/e2e/lib.sh の e2e_scan_secrets / e2e_os_label / e2e_openssl_label / e2e_record_line / e2e_find_latest_project / e2e_tools_branch /
// e2e_show_run_failure / e2e_show_file_tail の移し先（段階 6 の C。doc/stage6-plan.md）。外との出入りは、呼び出し側が渡す関数だけを通す。
import { type Env, isTargetProject, maskLine } from "./guards.ts";

/** 色の指定（ESC [ ... m） */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

const SECRET_VARS = [
    "E2E_PAT_TOKEN",
    "E2E_SLACK_BOT_TOKEN",
    "E2E_SFDX_AUTH_URL",
    "E2E_SFDX_AUTH_URL_STG",
    "E2E_SFDX_AUTH_URL_DEV",
] as const;

/** 形式で見つける秘密（値そのものではなく、形）。名前と、見つけるための正規表現 */
const SECRET_SHAPES: readonly (readonly [string, RegExp])[] = [
    ["秘密鍵の本文", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
    ["Slack の Token の形式", /xox[abprs]-[0-9A-Za-z-]{20,}/],
    ["GitHub の Token の形式", /gh[pousr]_[A-Za-z0-9]{30,}/],
    ["GitHub の Token の形式（fine-grained）", /github_pat_[A-Za-z0-9_]{30,}/],
    ["伏せられていない認証 URL", /force:\/\/[^\s]*::[^*@\s]{20,}@/],
];

/**
 * テキスト（Actions のログ・PR のコメントなど）に、秘密情報が含まれていないかを確認する。含まれていた「種類の名前」を返す（**値は、返さない**）。
 * 空の配列 = 含まれていない。
 *   ① 鍵一式の値（PAT・Slack Bot Token・認証 URL とそのトークン部分）の完全一致
 *   ② 形式（秘密鍵の本文の開始行・Slack Bot Token・GitHub の Token・伏せられていない認証 URL）
 * Actions は、Secret の値を *** に置き換えるため、①が見つかるのは、値が変形されずに出た（マスクが効かなかった）とき。②は、変形されて出たものの検出
 */
export function scanSecrets(text: string, env: Env): string[] {
    const found: string[] = [];
    for (const name of SECRET_VARS) {
        const v = env[name] ?? "";
        if (v === "") continue;
        if (text.includes(v)) found.push(`${name} の値`);
        if (name.startsWith("E2E_SFDX_AUTH_URL")) {
            // 認証 URL は、トークン部分（force://PlatformCLI::TOKEN@host の TOKEN）だけでも、検査する
            const afterColons = v.slice(v.indexOf("::") + 2);
            const token = afterColons.split("@")[0] ?? "";
            if (v.includes("::") && token.length >= 20 && text.includes(token)) found.push(`${name} のトークン部分`);
        }
    }
    for (const [label, re] of SECRET_SHAPES) if (re.test(text)) found.push(label);
    return found;
}

/** e2e が、sf-tools の版の選択に答える版（環境変数 E2E_TOOLS_BRANCH）。development（既定）か main。それ以外は null（版を取り違えたまま、動かさない） */
export function toolsBranch(env: Env): "development" | "main" | null {
    const v = env.E2E_TOOLS_BRANCH ?? "development";
    return v === "development" || v === "main" ? v : null;
}

/** 前回残したテスト用の作業フォルダ（名前が決まった形式のもののうち、最新の 1 つ）の名前。名前は日時なので、並び順が新しい順。なければ null */
export function findLatestProject(names: readonly string[]): string | null {
    const targets = names.filter(isTargetProject).sort();
    return targets.at(-1) ?? null;
}

export type OsInfo = {
    /** process.platform */
    platform: string;
    arch: string;
    /** macOS の sw_vers -productVersion（なければ空） */
    macVersion?: string;
    /** /etc/os-release の PRETTY_NAME（なければ空） */
    prettyName?: string;
    /** /proc/version に microsoft が含まれるか（WSL） */
    isWsl?: boolean;
};

/** 実行している OS の表示名（macOS / Windows / WSL / Linux） */
export function osLabel(o: OsInfo): string {
    if (o.platform === "darwin")
        return `macOS ${o.macVersion === undefined || o.macVersion === "" ? "不明" : o.macVersion} (${o.arch})`;
    if (o.platform === "win32") return "Windows";
    if (o.platform === "linux") {
        const pretty = o.prettyName === undefined || o.prettyName === "" ? "Linux" : o.prettyName;
        return o.isWsl === true ? `WSL（${pretty}）` : `Linux（${pretty}）`;
    }
    return `${o.platform} (${o.arch})`;
}

/** 検証の記録の表（doc/dev-reference.md 9.7）の、貼れる 1 行。列: OS | Node | sft の版 | sf-tools のコミット | 日付 | 結果 */
export function recordLine(p: {
    os: string;
    node: string;
    sft: string;
    commit: string;
    dirty: boolean;
    date: string;
    result: string;
}): string {
    return `| ${p.os} | Node ${p.node} | ${p.sft} | ${p.commit}${p.dirty ? "（未コミットの変更あり）" : ""} | ${p.date} | ${p.result} |`;
}

/**
 * 失敗したワークフローの実行の、失敗したステップのログ（末尾 n 行）を、表示用に整える。後掃除でリポジトリが消えると、失敗の原因を追えなくなるため。
 * 形式: ジョブ名 TAB ステップ名 TAB 時刻 本文 → [ステップ名] 本文。色の指定は除く。鍵一式の値（Token・認証 URL）は、伏せ字にする。空なら空配列
 */
export function formatRunFailure(rawLog: string, n: number, env: Env): string[] {
    const cleaned = rawLog
        .replace(/\r/g, "")
        .split("\n")
        .map((l) => l.replace(ANSI, ""))
        .map((l) => l.replace(/^([^\t]*)\t([^\t]*)\t[^ ]+Z /, "[$2] "))
        .filter((l) => l.trim() !== "");
    return cleaned.slice(-n).map((l) => maskLine(l, env));
}

/** ファイルの末尾 n 行（色の指定を除き、鍵一式の値を伏せ字にする）。空・なしなら空配列 */
export function formatFileTail(text: string, n: number, env: Env): string[] {
    const lines = text
        .replace(/\r/g, "")
        .split("\n")
        .map((l) => l.replace(ANSI, ""));
    while (lines.length > 0 && (lines.at(-1) ?? "").trim() === "") lines.pop();
    return lines.slice(-n).map((l) => maskLine(l, env));
}
