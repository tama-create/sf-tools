/**
 * 拡張機能の、VS Code に依存しない部分（`sft menu --json` の読み取り・項目の選び方・端末に打つ命令の組み立て）。
 * 単体テストできるように、`vscode` を読み込まない（tests/ts/vscode-model.test.ts）。
 *
 * 決まり（doc/design/architecture.md 6.5）: 判定の中身を持たない。プロジェクトに固定された版の `sft` を `node` で動かすだけ。
 * 画面に出すのは、`group` が 2 未満の項目だけ（組織の切り替えなどは、ターミナル版のランチャーで行う）。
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
};

/** 固定された版の sft の、プロジェクトからの相対の場所 */
export const PINNED_SFT = "sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js";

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
            // 古い sft（confirm を出さない版）のときは、組織を変える項目だけ確かめる
            confirm: typeof i.confirm === "boolean" ? i.confirm : ["deploy", "switch-org"].includes(i.name),
        });
    }
    return { items };
}

/**
 * 画面に出す項目（order の順）。組織の切り替え（組 2）も出す
 * （VS Code のターミナルのランチャーが出さないのは、VS Code の二重起動を避けるため。サイドバーでは、その心配がない）
 */
export function visibleItems(items: readonly MenuItem[]): MenuItem[] {
    return [...items].sort((a, b) => a.order - b.order);
}

/** 項目の名前は、英小文字・数字・- だけ（端末に打つ命令に、勝手な文字を入れない） */
export function isSafeName(name: string): boolean {
    return /^[a-z][a-z0-9-]*$/.test(name);
}

/** 項目を押したときの実行の場所（設定 `sftools.runMode`）。`terminal` のときだけ端末で動かし、ほかは（既定も）画面（出力の欄と、確認の選択・入力の画面）で動かす */
export function runsOnScreen(mode: unknown): boolean {
    return mode !== "terminal";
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

/** 項目を押したあとの、「本当に実行しますか？」の確認の文（誤って押したときのため。ダイアログに出す） */
export function confirmMessage(label: string, description: string): string {
    const d = description.trim();
    return d === "" ? `「${label}」を実行しますか？` : `「${label}」を実行しますか？\n${d}`;
}

/** 端末に打つ命令: node "<固定された sft>" <名前>（PowerShell・bash・cmd のどれでも、先頭が node なら通る） */
export function terminalCommand(sftPath: string, name: string): string {
    if (!isSafeName(name)) throw new Error(`使えない名前です: ${name}`);
    if (sftPath.includes('"')) throw new Error("sft の場所に、引用符は使えません");
    return `node "${sftPath}" ${name}`;
}

/** `sft status --json` の中身（形の版 1） */
export type Status = {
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
};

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
            branch: d.branch,
            org: d.org,
            changes: d.changes,
            logState: typeof d.logState === "string" ? d.logState : "",
            logWarning: typeof d.logWarning === "string" ? d.logWarning : "",
            logText: typeof d.logText === "string" ? d.logText : "",
            branchLine: typeof d.branchLine === "string" ? d.branchLine : "",
            wantCheck: d.wantCheck === true,
        },
    };
}

/** 状況の表示（行の並び）。ないものは出さない。ブランチの上にいなければ、そう出す */
export function statusLines(s: Status): string[] {
    const lines = [s.branch === "" ? "（ブランチの上にいません）" : `ブランチ: ${s.branch}`];
    lines.push(`組織: ${s.org === "" ? "（接続していません）" : s.org}`);
    lines.push(`変更: ${s.changes} 件`);
    // ログは、詳細（本数・最後の取得）があればそれを、なければ状態だけ（古い sft）
    if (s.logText !== "") lines.push(`デバッグログ: ${s.logText}`);
    else if (s.logState !== "") lines.push(`デバッグログ: ${s.logState}`);
    if (s.logWarning !== "") lines.push(`⚠ ${s.logWarning}`);
    if (s.branchLine !== "") lines.push(s.branchLine);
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
