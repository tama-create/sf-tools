/**
 * 拡張機能の、VS Code に依存しない部分（`sft menu --json` の読み取り・項目の選び方・端末に打つ命令の組み立て）。
 * 単体テストできるように、`vscode` を読み込まない（tests/ts/vscode-model.test.ts）。
 *
 * 決まり（doc/design/architecture.md 6.5）: 判定の中身を持たない。プロジェクトに固定された版の `sft` を `node` で動かすだけ。
 * 画面に出すのは、`events` が true の項目だけ（組 0〜2 と SwitchOrg。Start などは、ターミナル版のランチャーで行う）。
 *
 * @packageDocumentation
 */

/** `sft menu --json` の項目 1 つ（形の版 1） */
export type MenuItem = {
    name: string;
    label: string;
    description: string;
    order: number;
    group: number;
    readOnly: boolean;
    /** 押したあとに、「実行しますか？」と確かめるか */
    confirm: boolean;
    /** この sft が、画面（`--events`）で動かせる項目か。動かせないものは、出さない */
    events: boolean;
};

/** 固定された版の sft の、プロジェクトからの相対の場所 */
export const PINNED_SFT = "sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js";

/** SF-TOOLS のプロジェクトの目印（package.json の activationEvents と同じファイル） */
export const PROJECT_RELATIVE = "sf-tools/package.json";

/** 開いているフォルダのうち、SF-TOOLS のプロジェクトだけを、並びのまま返す（isProject は、目印のファイルがあるか） */
export const projectFolders = <T>(folders: readonly T[], isProject: (folder: T) => boolean): T[] =>
    folders.filter((f) => isProject(f));

/** 場所の終わりの 2 つ（例 `JOB-1/force-acme`）。作業ごとのクローンは、フォルダの名前が同じなので、すぐ上のフォルダも添える */
export const shortPath = (path: string): string =>
    path
        .split(/[\\/]/)
        .filter((s) => s !== "")
        .slice(-2)
        .join("/");

/** `sft menu --json` の出力を読む。形が違えば、理由つきで null */
export function parseMenu(stdout: string): { items: MenuItem[] } | { error: string } {
    let data: unknown;
    try {
        data = JSON.parse(stdout);
    } catch {
        return { error: "sft menu の出力を JSON として読めません" };
    }
    if (typeof data !== "object" || data === null) return { error: "sft menu の出力の形が違います" };
    const d = data as { v?: unknown; items?: unknown };
    if (d.v !== 1) return { error: `sft menu の形の版が違います（v=${String(d.v)}。この拡張機能は v=1 に対応）` };
    if (!Array.isArray(d.items)) return { error: "sft menu の出力に items がありません" };
    const items: MenuItem[] = [];
    for (const raw of d.items as unknown[]) {
        const i = raw as Partial<MenuItem>;
        if (
            typeof i.name !== "string" ||
            typeof i.label !== "string" ||
            typeof i.description !== "string" ||
            typeof i.order !== "number" ||
            typeof i.group !== "number"
        )
            return { error: "sft menu の項目の形が違います" };
        items.push({
            name: i.name,
            label: i.label,
            description: i.description,
            order: i.order,
            group: i.group,
            readOnly: i.readOnly === true,
            // 古い sft（confirm を出さない版）のときは、Dryrun・Deploy・SwitchOrg だけ確かめる
            confirm: typeof i.confirm === "boolean" ? i.confirm : ["dryrun", "deploy", "switch-org"].includes(i.name),
            // 古い sft（events を出さない版）は、組 2 以上（SwitchOrg など）を `--events` で断る
            events: typeof i.events === "boolean" ? i.events : i.group < 2,
        });
    }
    return { items };
}

/** 中断したあとの知らせ。Deploy は、手元を止めても、組織側の反映が続くことがあるので、確かめ方を添える */
export function cancelledMessage(name: string): string {
    const head = `sft ${name}: 中断しました`;
    return name === "deploy"
        ? `${head}。組織への反映は、続いている場合があります（\`sf project deploy report\` で確かめてください）`
        : head;
}

/** 動かす前に確かめるもの。確認が要らないと分かっている項目だけ null（読み込んでいない・知らない名前は、確かめる） */
export function confirmTarget(items: readonly MenuItem[], name: string): { label: string; description: string } | null {
    const item = items.find((i) => i.name === name);
    if (item === undefined) return { label: name, description: "" };
    return item.confirm ? { label: item.label, description: item.description } : null;
}

/**
 * 画面に出す項目（order の順）。この sft が `--events` で動かせるものだけ（固定された sft が古いと、SwitchOrg は出ない。断られるため）
 */
export function visibleItems(items: readonly MenuItem[]): MenuItem[] {
    return items.filter((i) => i.events).sort((a, b) => a.order - b.order);
}

/** 項目の名前は、英小文字・数字・- だけ（端末に打つ命令に、勝手な文字を入れない） */
export function isSafeName(name: string): boolean {
    return /^[a-z][a-z0-9-]*$/.test(name);
}

/**
 * 質問の文の中の、番号つきの選択肢（行頭の `[1] 説明` の形が 2 つ以上）を取り出す。画面（VS Code）で、番号の入力の代わりに、選択のダイアログを出すため。
 * title は、選択肢と、最後の入力の促し（`番号を選んでください […]:` の行）を除いた、質問の文。選択肢が 2 つ未満なら null
 */
export function numberedOptions(prompt: string): { title: string; options: { value: string; label: string }[] } | null {
    const options: { value: string; label: string }[] = [];
    const rest: string[] = [];
    for (const raw of prompt.split("\n")) {
        const m = /^\s*\[(\d+)\]\s+(.+?)\s*$/.exec(raw);
        if (m) options.push({ value: m[1] as string, label: (m[2] as string).replace(/\s{2,}/g, "  ") });
        else if (raw.trim() !== "" && !/番号を選んでください/.test(raw)) rest.push(raw.trim().replace(/^▶\s*/, ""));
    }
    return options.length >= 2 ? { title: rest.join(" ") || "選んでください", options } : null;
}

/**
 * チェックボックスの質問（`sft pull` の選択）を読む。1 行目は題、続く行は `番号. [x] 名前  日時`（[x] = 選択中、[ ] = 未選択）。
 * 名前と日時は、2 つ以上の空白で分ける。項目が 1 つもなければ null
 */
export function checkItems(prompt: string): {
    title: string;
    items: { n: number; label: string; detail: string; checked: boolean }[];
} | null {
    const items: { n: number; label: string; detail: string; checked: boolean }[] = [];
    const rest: string[] = [];
    for (const raw of prompt.split("\n")) {
        const m = /^\s*(\d+)\.\s+\[( |x)\]\s+(.+?)\s*$/.exec(raw);
        if (m) {
            const [label = "", ...detail] = (m[3] as string).split(/\s{2,}/);
            items.push({ n: Number(m[1]), label, detail: detail.join("  "), checked: m[2] === "x" });
        } else if (raw.trim() !== "") rest.push(raw.trim());
    }
    return items.length > 0 ? { title: rest.join(" ") || "選んでください", items } : null;
}

/** チェックボックスの画面の答え（sft へ返す文字列）。選んだ番号の全部を `=1,3` の形で返す（なしは `=`） */
export function checkAnswer(numbers: readonly number[]): string {
    return `=${numbers.join(",")}`;
}

/** 項目を押したあとの、「本当に実行しますか？」の確認の文（誤って押したときのため。ダイアログに出す） */
export function confirmMessage(label: string, description: string): string {
    const d = description.trim();
    return d === "" ? `「${label}」を実行しますか？` : `「${label}」を実行しますか？\n${d}`;
}

/** `sft status --json` の中身（形の版 1） */
export type Status = {
    /** プロジェクトで動いている SF-TOOLS の版（1.4.8 の形）。なければ空（1.4.7 までの sft は出さない） */
    version: string;
    branch: string;
    org: string;
    changes: number;
    logState: string;
    logWarning: string;
    /** デバッグログの詳細（本数・最後の取得の時刻など）。なければ空（古い sft は出さない） */
    logText: string;
    /** ブランチの段階の行（Branch: ✓ develop ⇒ ▸ staging (次のPR) ⇒ × main）。なければ空 */
    branchLine: string;
    /** 次の PR 先の判定（sft pr --status）を動かす必要があるか */
    wantCheck: boolean;
    /** リリースの段階（縦の並び）。なければ空（古い sft は出さない） */
    stages: Stage[];
    /** 段階の並びの注記。なければ空 */
    stageNote: string;
};

/** リリースの段階の 1 行。state は、出し終わった・次に出す・まだ */
export type Stage = { name: string; state: "done" | "next" | "wait"; note: string };

/** `sft status --json` の stages を読む。形の違う行は捨てる */
function parseStages(data: unknown): Stage[] {
    if (!Array.isArray(data)) return [];
    return data.flatMap((row): Stage[] => {
        const s = (typeof row === "object" && row !== null ? row : {}) as Partial<Stage>;
        return typeof s.name === "string" &&
            typeof s.note === "string" &&
            (s.state === "done" || s.state === "next" || s.state === "wait")
            ? [{ name: s.name, state: s.state, note: s.note }]
            : [];
    });
}

/** `sft status --json` の出力を読む。形が違えば、理由つき */
export function parseStatus(stdout: string): { status: Status } | { error: string } {
    let data: unknown;
    try {
        data = JSON.parse(stdout);
    } catch {
        return { error: "sft status の出力を JSON として読めません" };
    }
    const d = (typeof data === "object" && data !== null ? data : {}) as Partial<Status> & { v?: unknown };
    if (d.v !== 1) return { error: `sft status の形の版が違います（v=${String(d.v)}。この拡張機能は v=1 に対応）` };
    if (typeof d.branch !== "string" || typeof d.org !== "string" || typeof d.changes !== "number")
        return { error: "sft status の出力の形が違います" };
    return {
        status: {
            version: typeof d.version === "string" && /^[0-9A-Za-z.-]{1,40}$/.test(d.version) ? d.version : "",
            branch: d.branch,
            org: d.org,
            changes: d.changes,
            logState: typeof d.logState === "string" ? d.logState : "",
            logWarning: typeof d.logWarning === "string" ? d.logWarning : "",
            logText: typeof d.logText === "string" ? d.logText : "",
            branchLine: typeof d.branchLine === "string" ? d.branchLine : "",
            wantCheck: d.wantCheck === true,
            stages: parseStages(d.stages),
            stageNote: typeof d.stageNote === "string" ? d.stageNote : "",
        },
    };
}

/** 状況の表示（行の並び）。ないものは出さない。ブランチの上にいなければ、そう出す */
export function statusLines(s: Status): string[] {
    // 出すのは、プロジェクトに固定した SF-TOOLS の版。拡張機能の版ではない（拡張機能の版は、VS Code の拡張機能のページで見られる）
    const lines = s.version === "" ? [] : [`SF-TOOLS: v${s.version}`];
    lines.push(s.branch === "" ? "（ブランチの上にいません）" : `ブランチ: ${s.branch}`);
    lines.push(`組織: ${s.org === "" ? "（接続していません）" : s.org}`);
    lines.push(`変更: ${s.changes} 件`);
    // ログは、詳細（本数・最後の取得）があればそれを、なければ状態だけ（古い sft）
    if (s.logText !== "") lines.push(`デバッグログ: ${s.logText}`);
    else if (s.logState !== "") lines.push(`デバッグログ: ${s.logState}`);
    if (s.logWarning !== "") lines.push(`⚠ ${s.logWarning}`);
    // 段階の並びがあるときは、画面の側が「リリースの段階」の見出しと行にする。ないときだけ、横 1 行の内容を出す
    if (s.stages.length === 0 && s.branchLine !== "") lines.push(s.branchLine.replace(/^Branch: /, "リリースの段階: "));
    return lines;
}

/** `sft <サブコマンド> --events` が出す行（形の版 1。設計: doc/design/events-protocol.md）。知らない種類は null（無視する） */
export type EventLine =
    | { type: "log"; level: string; text: string }
    | { type: "question"; id: number; kind: "key" | "line" | "secret"; prompt: string; choices: string[] }
    | { type: "result"; code: number };

/** 標準出力の 1 行を読む。形が違う・知らない種類・版が違うときは null */
export function parseEventLine(text: string): EventLine | null {
    let d: Record<string, unknown>;
    try {
        const data: unknown = JSON.parse(text);
        if (typeof data !== "object" || data === null) return null;
        d = data as Record<string, unknown>;
    } catch {
        return null;
    }
    if (d.v !== 1) return null;
    if (d.type === "log" && typeof d.level === "string" && typeof d.text === "string")
        return { type: "log", level: d.level, text: d.text };
    if (d.type === "result" && typeof d.code === "number") return { type: "result", code: d.code };
    if (
        d.type === "question" &&
        typeof d.id === "number" &&
        (d.kind === "key" || d.kind === "line" || d.kind === "secret") &&
        typeof d.prompt === "string"
    ) {
        const choices = Array.isArray(d.choices) ? d.choices.filter((c): c is string => typeof c === "string") : [];
        return { type: "question", id: d.id, kind: d.kind, prompt: d.prompt, choices };
    }
    return null;
}

/** 答えの行（標準入力へ書く 1 行）。value を渡さなければ、cancel */
export function answerLine(id: number, value?: string): string {
    return JSON.stringify(value === undefined ? { type: "cancel", id } : { type: "answer", id, value });
}

/** Y/N/q の選択肢の表示名（key の問いの choices が y・n・q のとき） */
export const CHOICE_LABELS: Readonly<Record<string, string>> = { y: "はい (Y)", n: "いいえ (N)", q: "中止 (q)" };

/** `sft <名前> --events` の起動の引数（node に渡す）。追加の引数は、`-m <メッセージのファイル>` の 1 組だけ許す（push のメッセージ） */
export function eventsArgs(sftPath: string, name: string, extra: readonly string[] = []): string[] {
    if (!isSafeName(name)) throw new Error(`使えない名前です: ${name}`);
    const okExtra =
        extra.length === 0 ||
        (extra.length === 2 && extra[0] === "-m" && extra[1] !== "" && !(extra[1] ?? "-").startsWith("-"));
    if (!okExtra) throw new Error("追加の引数は、-m <ファイル> だけです");
    return [sftPath, name, "--events", ...extra];
}

/** MCP サーバー（`sft mcp`）を起動する引数（node に渡す。固定された sft の場所を、そのまま使う） */
export function mcpArgs(sftPath: string): string[] {
    if (sftPath.includes("\0")) throw new Error("sft の場所に、使えない文字があります");
    return [sftPath, "mcp"];
}

/** AI が求めた、確認待ちの依頼（`sf-tools/logs/mcp-pending.json`。形の版 1。設計: doc/design/d20-human-confirmation.md） */
export type PendingRequest = {
    tool: "sft_deploy" | "sft_push";
    sub: "deploy" | "push";
    message?: string;
    question: string;
    at: string;
};

/** 依頼の置き場（プロジェクトからの相対） */
export const PENDING_RELATIVE = "sf-tools/logs/mcp-pending.json";

/** デバッグログの取得役の状態ファイル（プロジェクトからの相対）。変わったら、状況の行だけを静かに読み直す */
export const LOG_STATUS_RELATIVE = "logs/apex/.status";

/** 依頼の有効期限（ミリ秒）。過ぎたものは、通知しない */
export const PENDING_TTL_MS = 15 * 60_000;

/** 依頼を読む。形が違う・期限切れ・動かしてよくないサブコマンドは、理由つきで ignore（ファイルは、信用しない） */
export function parsePending(text: string, nowMs: number): { pending: PendingRequest } | { ignore: string } {
    let d: Record<string, unknown>;
    try {
        const data: unknown = JSON.parse(text);
        if (typeof data !== "object" || data === null) return { ignore: "形が違います" };
        d = data as Record<string, unknown>;
    } catch {
        return { ignore: "JSON として読めません" };
    }
    if (d.v !== 1) return { ignore: "形の版が違います" };
    const pair =
        d.sub === "deploy" && d.tool === "sft_deploy"
            ? "deploy"
            : d.sub === "push" && d.tool === "sft_push"
              ? "push"
              : null;
    if (pair === null) return { ignore: "動かしてよいサブコマンドではありません" };
    const question = typeof d.question === "string" ? d.question : "";
    if (question !== "" && !/^[a-z][a-z0-9.-]*$/.test(question)) return { ignore: "質問の名前の形が違います" };
    let message: string | undefined;
    if (pair === "push") {
        const m = d.message;
        // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字（改行を含む）を、メッセージに入れさせない
        if (typeof m !== "string" || m.trim() === "" || m.length > 200 || /[\u0000-\u001f\u007f]/.test(m))
            return { ignore: "メッセージの形が違います" };
        message = m;
    } else if (d.message !== undefined) return { ignore: "deploy に、メッセージはありません" };
    const at = typeof d.at === "string" ? Date.parse(d.at) : Number.NaN;
    if (Number.isNaN(at)) return { ignore: "時刻を読めません" };
    if (nowMs - at > PENDING_TTL_MS) return { ignore: "期限切れです" };
    if (at - nowMs > 60_000) return { ignore: "時刻が未来です" };
    return {
        pending: {
            tool: pair === "deploy" ? "sft_deploy" : "sft_push",
            sub: pair,
            ...(message === undefined ? {} : { message }),
            question,
            at: String(d.at),
        },
    };
}

/** 通知の文（何を頼まれたかを、全部見せる。push はメッセージの全文） */
export function pendingText(p: PendingRequest): string {
    const what =
        p.sub === "deploy"
            ? "sft deploy（組織へ強制リリース）"
            : `sft push（origin/main の取り込み・カレント配下の全変更のコミット・プッシュ。メッセージ: 「${p.message ?? ""}」）`;
    const after =
        p.sub === "deploy"
            ? "「画面で実行」を押すと、確認の質問が出ます（AI は、まだ何も実行していません）。"
            : "「画面で実行」を押すと、そのまま実行されます（AI は、まだ何も実行していません）。";
    return `AI が ${what} の実行を求めています。${after}`;
}

/** SwitchOrg の入力画面（フォーム）で人が入れたもの */
export type OrgForm = {
    alias: string;
    /** ログイン元: "1" = Developer Edition など（login.salesforce.com）、"2" = Sandbox（test.salesforce.com）、"3" = 組織の URL を入力 */
    login: "1" | "2" | "3";
    url: string;
};

/** sft のログイン先の形式（src/core/project/login-url.ts の URL_RE と同じ） */
const LOGIN_URL_RE = /^https:\/\/[A-Za-z0-9.-]+\.(salesforce\.com|force\.com)(\/\S*)?$/;

/** フォームの入力の検査。直せる文言を返す（画面の中で赤く出す）。問題なければ、整えた値 */
export function validateOrgForm(raw: {
    alias?: unknown;
    login?: unknown;
    url?: unknown;
}): { ok: true; form: OrgForm } | { ok: false; error: string } {
    const alias = typeof raw.alias === "string" ? raw.alias.trim() : "";
    if (alias === "") return { ok: false, error: "エイリアスを入力してください。" };
    if (/\s/.test(alias)) return { ok: false, error: "エイリアスに、空白は使えません。" };
    if (alias.toLowerCase() === "q") return { ok: false, error: "「q」は中断の合図なので、エイリアスに使えません。" };
    const login = raw.login === "1" || raw.login === "2" || raw.login === "3" ? raw.login : null;
    if (login === null) return { ok: false, error: "ログイン元を選んでください。" };
    const url = typeof raw.url === "string" ? raw.url.trim().replace(/\/$/, "") : "";
    if (login === "3" && !LOGIN_URL_RE.test(url))
        return {
            ok: false,
            error: "組織の URL は、https:// で始まり、salesforce.com か force.com のドメインにしてください。",
        };
    return { ok: true, form: { alias, login, url: login === "3" ? url : "" } };
}

/**
 * フォームの内容で、sft の質問に答える関数を作る（人がフォームに入れた内容を、質問のたびに返す。1 つの質問に 1 回だけ）。
 * 知らない質問・2 回目以降（入力のやり直しなど）は undefined を返し、ふつうの入力ダイアログに任せる
 */
export function formAnswers(form: OrgForm): (prompt: string) => string | undefined {
    const used = new Set<string>();
    const once = (key: string, value: string): string | undefined => {
        if (used.has(key)) return undefined;
        used.add(key);
        return value;
    };
    return (prompt) => {
        if (prompt.includes("エイリアス")) return once("alias", form.alias);
        if (prompt.includes("どこからログイン")) return once("login", form.login);
        if (prompt.includes("組織の URL")) return once("url", form.url);
        return undefined;
    };
}

/** HTML に入れる文字の退避 */
function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * SwitchOrg の入力画面（1 画面で、入力・確認・実行）。VS Code のテーマの色を使う。
 * 画面からは、{type:"submit", alias, login, url} と {type:"cancel"} だけを送る。検査は、受け取った側（validateOrgForm）でもやり直す
 */
export function orgFormHtml(nonce: string, cspSource: string, defaultAlias: string): string {
    return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:20px 28px;max-width:640px}
h1{font-size:1.4em;margin:0 0 4px} .sub{color:var(--vscode-descriptionForeground);margin-bottom:20px}
fieldset{border:1px solid var(--vscode-panel-border);border-radius:4px;margin:0 0 18px;padding:12px 16px}
legend{padding:0 6px;font-weight:600} label.opt{display:block;margin:8px 0;cursor:pointer}
.hint{color:var(--vscode-descriptionForeground);font-size:.92em;margin-left:22px}
input[type=text]{width:100%;box-sizing:border-box;padding:6px 8px;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);border-radius:2px}
input[type=text]:focus{outline:1px solid var(--vscode-focusBorder)} input:disabled{opacity:.5}
.err{color:var(--vscode-errorForeground);min-height:1.4em;margin-bottom:8px}
.note{background:var(--vscode-textBlockQuote-background);border-left:3px solid var(--vscode-textBlockQuote-border);padding:8px 12px;margin-bottom:18px}
button{padding:6px 18px;margin-right:8px;border:none;border-radius:2px;cursor:pointer;color:var(--vscode-button-foreground);background:var(--vscode-button-background)}
button:hover{background:var(--vscode-button-hoverBackground)}
button.sec{color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
</style></head><body>
<h1>SwitchOrg: 接続する組織を切り替える</h1>
<div class="sub">入力して「実行」を押すと、そのまま切り替えを始めます。</div>
<fieldset><legend>組織のエイリアス</legend>
<input type="text" id="alias" value="${escapeHtml(defaultAlias)}" placeholder="例: tama-dev" autofocus>
<div class="hint">この名前で、組織を覚えておきます（空白は使えません）。</div></fieldset>
<fieldset><legend>どこからログインしますか？</legend>
<label class="opt"><input type="radio" name="login" value="2" checked> Sandbox（test.salesforce.com） <b>← 安全なおすすめ</b>
<div class="hint">本番には影響しません。</div></label>
<label class="opt"><input type="radio" name="login" value="1"> Developer Edition・Trial など（login.salesforce.com）
<div class="hint">本番の組織には、つなげません（ログインしても、取り消します）。</div></label>
<label class="opt"><input type="radio" name="login" value="3"> 組織の URL を入力する（My Domain）
<div class="hint">例: https://会社名.my.salesforce.com</div></label>
<input type="text" id="url" placeholder="https://会社名.my.salesforce.com" disabled></fieldset>
<div class="note">実行すると、いまの接続設定を消して、ログインからやり直します。ブラウザが開くので、そこでログインしてください。失敗したときは、元に戻します。</div>
<div class="err" id="err"></div>
<button id="run">実行</button><button id="cancel" class="sec">キャンセル</button>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const login = () => document.querySelector('input[name=login]:checked').value;
for (const r of document.querySelectorAll('input[name=login]')) r.addEventListener('change', () => {
  $('url').disabled = login() !== '3'; if (login() === '3') $('url').focus();
});
const submit = () => vscode.postMessage({ type: 'submit', alias: $('alias').value, login: login(), url: $('url').value });
$('run').addEventListener('click', submit);
$('cancel').addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));
for (const id of ['alias', 'url']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
window.addEventListener('message', (e) => { if (e.data && e.data.type === 'error') $('err').textContent = e.data.text; });
</script></body></html>`;
}

/** 動いているプロセスの 1 行分（中断の対象を探すために使う） */
export type ProcessInfo = { pid: number; ppid: number; command: string; started?: number };

/** OS が返したプロセス一覧を読む。Windows は PowerShell の JSON（ProcessId・ParentProcessId・CommandLine・Started = 作られた時刻）、ほかは `ps -A -o pid=,ppid=,command=` の行 */
export function parseProcessList(text: string, windows: boolean): ProcessInfo[] {
    if (windows) {
        let data: unknown;
        try {
            data = JSON.parse(text.replace(/^\uFEFF/, ""));
        } catch {
            return [];
        }
        const rows = Array.isArray(data) ? data : [data];
        return rows.flatMap((r): ProcessInfo[] => {
            const o = (r ?? {}) as Record<string, unknown>;
            return typeof o.ProcessId === "number" && typeof o.ParentProcessId === "number"
                ? [
                      {
                          pid: o.ProcessId,
                          ppid: o.ParentProcessId,
                          command: typeof o.CommandLine === "string" ? o.CommandLine : "",
                          ...(typeof o.Started === "number" ? { started: o.Started } : {}),
                      },
                  ]
                : [];
        });
    }
    return text.split("\n").flatMap((line): ProcessInfo[] => {
        const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        return m === null ? [] : [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] ?? "" }];
    });
}

/**
 * root の子孫（子・孫…。root 自身は含まない）。pattern があれば、コマンド行が合うものだけ。
 * 親が一覧にないもの・親より先に作られたものは、子にしない（Windows は、終わった親の番号が、別のプロセスに使い回されるため）
 */
export function descendantsOf(procs: readonly ProcessInfo[], root: number, pattern?: RegExp): number[] {
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    const childOf = (p: ProcessInfo): boolean => {
        const parent = byPid.get(p.ppid);
        if (parent === undefined) return false;
        return p.started === undefined || parent.started === undefined || p.started >= parent.started;
    };
    const found = new Set<number>();
    for (let grew = true; grew;) {
        grew = false;
        for (const p of procs) {
            if (!found.has(p.pid) && p.pid !== root && (p.ppid === root || found.has(p.ppid)) && childOf(p)) {
                found.add(p.pid);
                grew = true;
            }
        }
    }
    return [...found].filter((pid) => pattern === undefined || pattern.test(byPid.get(pid)?.command ?? ""));
}

/**
 * 実行中の「中断」で止めるプロセスの印。SwitchOrg は、ブラウザのログイン（`sf org login web`）だけを止める
 * （sft 自身は止めない: sft が、ログインの失敗として、元の接続設定を戻して終わるため。強制終了だと、設定が消えたまま残る）。
 * ほかの項目は、sft の木ごと止める（端末の Ctrl+C と同じ）
 */
export function cancelPattern(name: string): RegExp | undefined {
    return name === "switch-org" ? /\borg\s+login\s+web\b/ : undefined;
}
