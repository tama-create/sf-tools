/**
 * ランチャーの見出し（メニューの上の数行）を作る。
 * 読み取りのみ。通信しない。ファイルの中身・git の出力は、呼ぶ側が読んで渡す（core は Node 専用の機能を使わない: 3.4）。
 *   1 行目: 「  >> SF-TOOLS <<   <ブランチ> \@ <組織> ／ 変更 N 件 ／ Log: <デバッグログの状態>」（ないものは出さない）
 *           ブランチの上にいなければ「（ブランチの上にいません）」（と組織）だけ
 *   2 行目の左（見出しの名前の下）に、動いている SF-TOOLS の版（v1.4.8 の形・薄い色）。続く行がなければ、版だけの行にする
 *   Log の WARNING があれば「⚠ Log: …」をもう 1 行。環境ブランチの上なら「⚠ 環境ブランチの上です…」で終わる
 *   続く行: リリースの段階を、横 1 行で出す（「Branch: ✓ develop ⇒ ▸ staging (次のPR) ⇒ × main」。✓ 出し終わった・▸ 次に出す・× まだ。注記（下の「（…）」）は、行の終わり）。
 *           端末では縦に並べない（メニューが間延びするため）。1 段階 1 行の縦の並びは stages で返し、VS Code の拡張機能だけが使う。
 *           判定しなくても分かる次の 2 つは、最初の段階を「▸」にした並びを出し、判定は頼まない（黄色の注意にしない）。
 *             - 対象のファイル（作業ツリー）が両方とも空: 「（出す対象は、まだありません）」
 *             - 対象を書いたが、コミット前の変更か、push していないコミットがある: 「（Push すると出せます）」
 *           それ以外は sf-tools/logs/next-status.txt（HEAD= が今の先端と同じで、形が正しく、
 *           SKIPPED= が今の対象のファイル（作業ツリー）の空・空でないと合うときだけ使う）。
 *           使えないときは、裏の判定（sft pr --status）を頼み、動いているあいだは「（確かめています…）」、
 *           終わった・頼めないときは「（Enter で確かめる）」。判定が失敗した・終わらなかったときは、理由つきの「（確認できません: …）」
 * 表示する値は cleanText で掃除する（制御文字・幅のない文字・文字の向きを変える文字・BOM を除き、画面を崩させない）
 *
 * @packageDocumentation
 */

import type { Toolbox } from "./toolbox.ts";
/** 色を付ける関数の組（色なしなら、そのまま返す） */
export type Paint = Record<
    "bold" | "green" | "cyan" | "yellow" | "red" | "dim" | "boldGreen" | "boldCyan" | "boldRed",
    (s: string) => string
>;

/** 色をつける関数の組を作る（color が false なら、何もつけない） */
export function makePaint(color: boolean): Paint {
    const wrap = (code: string) => (s: string) => (color ? `\u001b[${code}m${s}\u001b[0m` : s);
    return {
        bold: wrap("1"),
        green: wrap("0;32"),
        cyan: wrap("0;36"),
        yellow: wrap("0;33"),
        red: wrap("0;31"),
        dim: wrap("2"),
        boldGreen: wrap("1;32"),
        boldCyan: wrap("1;36"),
        boldRed: wrap("1;31"),
    };
}

/** 画面を崩す文字を除く: 制御文字（C0・DEL・C1）・幅のない文字 U+200B〜200F・向きを変える文字 U+202A〜202E・U+2066〜2069・BOM */
export function cleanText(value: string): string {
    let out = "";
    for (const ch of value) {
        const c = ch.codePointAt(0) ?? 0;
        if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) continue;
        if (
            (c >= 0x200b && c <= 0x200f) ||
            (c >= 0x202a && c <= 0x202e) ||
            (c >= 0x2066 && c <= 0x2069) ||
            c === 0xfeff
        )
            continue;
        out += ch;
    }
    return out;
}

/** git の状態（ブランチ・先端のコミット・変更の数。unpushed は、上流より先のコミットがあるときだけ true） */
export type GitState = { branch: string; head: string; changes: number; unpushed?: boolean };

/** git status --porcelain=v2 --branch --untracked-files=all の出力から、ブランチ・先端のコミット・変更の数（変更と追跡していないファイルの行。新しいフォルダの中も、ファイルごとに 1 行） */
export function parseGitStatus(text: string): GitState {
    let branch = "";
    let head = "";
    let changes = 0;
    let unpushed = false;
    for (const raw of text.split("\n")) {
        const line = raw.replace(/\r$/, "");
        if (line.startsWith("# branch.oid ")) head = line.slice("# branch.oid ".length);
        else if (line.startsWith("# branch.head ")) branch = line.slice("# branch.head ".length);
        else if (line.startsWith("# branch.ab ")) unpushed = !line.startsWith("# branch.ab +0 ");
        else if (line === "" || line.startsWith("#")) continue;
        else changes++;
    }
    return {
        branch: branch === "(detached)" ? "" : branch,
        head: head === "(initial)" ? "" : head,
        changes,
        ...(unpushed ? { unpushed } : {}),
    };
}

/**
 * git status の出力に branch.ab の行がないとき（上流がない・消えた）は、どのリモートのブランチにもないコミットがあるかを調べ、
 * あれば「上流より先」の行を足す（PR のマージでリモートのブランチが消えたあとの追加の修正を、「未プッシュ」と分かるようにする）
 */
export async function fillUpstream(box: Toolbox, statusText: string): Promise<string> {
    if (statusText === "" || statusText.includes("# branch.ab ") || statusText.includes("# branch.oid (initial)"))
        return statusText;
    const r = await box.run("git", ["rev-list", "-n", "1", "HEAD", "--not", "--remotes"]).catch(() => null);
    return r !== null && r.code === 0 && r.stdout.trim() !== "" ? `# branch.ab +1 -0\n${statusText}` : statusText;
}

/** git status --porcelain=v2 の出力で、このブランチの対象のファイル（deploy-target.txt・remove-target.txt）にコミット前の変更があるか */
export function uncommittedTargets(statusText: string, branch: string): boolean {
    if (branch === "") return false;
    const targets = ["deploy-target.txt", "remove-target.txt"].map((f) => `sf-tools/release/${branch}/${f}`);
    // パスより前の欄の数（1: 変更・2: 名前の変更・u: 衝突・?: 追跡していない）
    const skip: Record<string, number> = { "1": 8, "2": 9, u: 10, "?": 1 };
    return statusText.split("\n").some((raw) => {
        const fields = raw.replace(/\r$/, "").split(" ");
        const n = skip[fields[0] ?? ""];
        if (n === undefined) return false;
        const path = fields.slice(n).join(" ").split("\t")[0] ?? "";
        // 追跡していないフォルダは「sf-tools/release/」のように、まとめて出る
        return targets.some((t) => t === path || (path.endsWith("/") && t.startsWith(path)));
    });
}

/** .sf/config.json の target-org（読めなければ空。掃除して、60 文字を超えたら切って … を付ける） */
export function targetOrg(json: string | null): string {
    if (json === null) return "";
    try {
        const v = (JSON.parse(json) as Record<string, unknown>)["target-org"];
        if (typeof v !== "string") return "";
        const t = cleanText(v);
        return t.length > 60 ? `${t.slice(0, 60)}…` : t;
    } catch {
        return "";
    }
}

function keyValues(text: string): Map<string, string> {
    const m = new Map<string, string>();
    for (const raw of text.split("\n")) {
        const line = raw.replace(/\r$/, "");
        const i = line.indexOf("=");
        if (i > 0) m.set(line.slice(0, i), line.slice(i + 1));
    }
    return m;
}

/** デバッグログの状態（logs/apex/.status の STATE）。なければ空 */
export function apexlogState(text: string | null): string {
    return text === null ? "" : (keyValues(text).get("STATE") ?? "");
}

/** デバッグログの状態の短い表示（doc/design/sf-log-design.md 5.4）。知らない STATE・ファイルがないときは、何も出さない */
export function apexlogSummary(text: string | null, paint: Paint): { text: string; warn: string } {
    if (text === null) return { text: "", warn: "" };
    const kv = keyValues(text);
    const at = cleanText(kv.get("EXPIRES_AT") ?? "");
    const cnt = cleanText(kv.get("COUNT_TODAY") ?? "");
    const reason = cleanText(kv.get("REASON") ?? "");
    const warn = cleanText(kv.get("WARNING") ?? "");
    const lf = cleanText(kv.get("LAST_FETCH") ?? "");
    const last = /^\d{2}:\d{2}$/.test(lf) ? `・最後の取得 ${lf}` : "";
    const took = kv.get("TAKEOVER") === "1" ? "・別の sft から引き継ぎ" : "";
    const r = reason !== "" ? `（${reason}）` : "";
    switch (kv.get("STATE")) {
        case "collecting":
            return {
                text: paint.boldGreen(`取得中 (${at !== "" ? `${at}/` : ""}${cnt || "0"}本${last})${took}`),
                warn,
            };
        case "starting":
            return { text: paint.boldCyan("準備中"), warn };
        case "skipped":
            return { text: paint.yellow(`取っていません${r}`), warn };
        case "error":
            return { text: paint.boldRed(`取れていません${r}`), warn };
        case "stopped":
            return { text: paint.yellow(`止まっています${r}。sft で取り始めます`), warn };
        default:
            return { text: "", warn: "" };
    }
}

/** 次の段階の状況（次の段階・開いている PR・スキップか・段階の一覧） */
export type NextStatus = { next: string; pr: string; skipped: boolean; tiers: string[] };

const NAME_RE = /^[A-Za-z0-9._/-]{1,40}$/;

/** next-status.txt の ERROR=（判断できなかった理由）。先端のコミットが今と同じときだけ。掃除して 100 文字で切る。なければ空 */
export function parseNextError(text: string | null, head: string): string {
    if (text === null || head === "") return "";
    const kv = keyValues(text);
    if (kv.get("HEAD") !== head) return "";
    const t = cleanText(kv.get("ERROR") ?? "");
    return t.length > 100 ? `${t.slice(0, 100)}…` : t;
}

const PREV_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * 前回の結果（先端のコミットが今と違うもの）。同じブランチ（BRANCH=）で、1 日以内（AT=）のものだけ。
 * 起動の直後に、前回の結果を出して、判定が終われば差し替えるために使う（形・段階の検査は parseNextStatus と同じ）
 */
export function parsePrevStatus(text: string | null, branch: string, nowMs: number): NextStatus | null {
    if (text === null || branch === "") return null;
    const kv = keyValues(text);
    const at = Number(kv.get("AT") ?? "");
    if (kv.get("BRANCH") !== branch || !Number.isFinite(at) || nowMs - at < 0 || nowMs - at > PREV_MAX_MS) return null;
    const head = kv.get("HEAD") ?? "";
    return /^[0-9a-f]{7,64}$/.test(head) ? parseNextStatus(text, head) : null;
}

/** sf-tools/logs/next-status.txt を読む。先端のコミットと違う・形が違う（段階は 10 個まで・PR は 9 桁まで）ときは null */
export function parseNextStatus(text: string | null, head: string): NextStatus | null {
    if (text === null || head === "") return null;
    const kv = keyValues(text);
    const next = kv.get("NEXT") ?? "";
    const tiersText = kv.get("TIERS") ?? "";
    const skipped = kv.get("SKIPPED") ?? "";
    if (kv.get("HEAD") !== head || !NAME_RE.test(next)) return null;
    const tiers = tiersText.split(" ");
    if (tiers.length > 10 || !tiers.every((t) => NAME_RE.test(t))) return null;
    if (skipped !== "true" && skipped !== "false") return null;
    const pr = kv.get("PR") ?? "";
    return { next, pr: /^[0-9]{1,9}$/.test(pr) ? pr : "", skipped: skipped === "true", tiers };
}

/** ランチャーの見出しを作る入力（git・組織・ログの状態・次の段階の状況・対象ファイルの状態など） */
export type StatusInput = {
    git: GitState;
    org: string;
    apexlog: string | null;
    nextStatus: string | null;
    /** 今の対象のファイル（作業ツリー）が両方とも空か。ファイルがなく比べられないときは null・省略 */
    targetsEmpty?: boolean | null;
    /** 対象のファイルに、コミット前の変更があるか（uncommittedTargets） */
    uncommitted?: boolean;
    /** 環境ブランチ（branches.txt の行。main は常に含める） */
    envBranches: readonly string[];
    /** 裏の判定が動いているか */
    checking: boolean;
    /** 前回の結果（先端のコミットは違う）。今の結果が出るまで、「前回の結果」として出す。なければ省略 */
    prev?: NextStatus | null;
    /** 裏の判定が終わらなかった・失敗したときの理由（なければ空・省略）。「確かめています」のまま残さず、理由を出す */
    error?: string;
    /** 使える前回の結果があっても、判定をやり直すか（Enter の再表示）。前回の結果は、待つあいだ出し続ける */
    refresh?: boolean;
    /** 動いている SF-TOOLS の版（1.4.8 の形）。なければ、出さない */
    version?: string;
};

const PAD = " ".repeat(19); // 「  >> SF-TOOLS <<   」と同じ幅

/** 名前の下に置く版（右の列をそろえる幅まで、空白で埋める）。版がなければ、空白だけ */
function versionPad(version: string | undefined, paint: Paint): string {
    if (!version) return PAD;
    const text = `v${cleanText(version)}`;
    return `     ${paint.dim(text)}${" ".repeat(Math.max(PAD.length - 5 - text.length, 2))}`;
}

/** リリースの段階の 1 行。state は、出し終わった・次に出す・まだ */
export type Stage = { name: string; state: "done" | "next" | "wait"; note: string };

/**
 * 見出しの行（lines）と、裏の判定を頼むか（wantCheck）。branchLine は、リリースの段階の横 1 行（lines にも入る。環境ブランチの上では、その注意。
 * ブランチの上にいなければ空）。stages・stageNote は、同じ内容の縦の並びと、その注記（VS Code の拡張機能向け。端末には出さない）
 */
export type StatusView = {
    lines: string[];
    wantCheck: boolean;
    stages: Stage[];
    stageNote: string;
    branchLine: string;
};

/** 見出しの行と、裏の判定を頼むか（使える next-status.txt がなく、ブランチの上にいるとき） */
export function statusLines(input: StatusInput, paint: Paint): StatusView {
    const { rows, ...rest } = statusRows(input, paint);
    const [first = "", ...others] = rows;
    // 版は、名前のすぐ下（2 行目の左）に出す。続く行がなければ、版だけの行にする
    const below = others.length === 0 && input.version ? [""] : others;
    const lines = below.map((row, i) => `${i === 0 ? versionPad(input.version, paint) : PAD}${row}`.trimEnd());
    return { ...rest, lines: [`  ${paint.bold(">> SF-TOOLS <<")}   ${first}`, ...lines] };
}

/** 見出しの各行の、右の列の中身（1 行目は、ブランチ・組織など。続く行は、注意と段階） */
function statusRows(input: StatusInput, paint: Paint): Omit<StatusView, "lines"> & { rows: string[] } {
    const rows: string[] = [];
    const branch = cleanText(input.git.branch);
    const { org } = input;
    const log = apexlogSummary(input.apexlog, paint);
    const sep = ` ${paint.dim("／")} `;
    let parts =
        branch !== ""
            ? `${paint.bold(branch)}${org !== "" ? ` @ ${org}` : ""}${sep}変更 ${input.git.changes} 件`
            : `${paint.yellow("（ブランチの上にいません）")}${org !== "" ? `${sep}${org}` : ""}`;
    if (log.text !== "") parts += `${sep}Log: ${log.text}`;
    rows.push(parts);
    if (log.warn !== "") rows.push(paint.yellow(`⚠ Log: ${log.warn}`));
    const noStages = { stages: [] as Stage[], stageNote: "" };
    if (branch === "") return { rows, wantCheck: false, ...noStages, branchLine: "" };
    if (branch === "main" || input.envBranches.includes(branch)) {
        const warn = paint.yellow("⚠ 環境ブランチの上です。作業は、sft job で作ったブランチで行います");
        rows.push(warn);
        return { rows, wantCheck: false, ...noStages, branchLine: warn };
    }
    // 端末に出すのは、横 1 行だけ。縦の並び（stages・stageNote）は、VS Code の拡張機能に渡す
    const view = (rel: string, stages: Stage[], stageNote: string, wantCheck: boolean) => {
        const branchLine = `Branch: ${rel}`;
        rows.push(branchLine);
        return { rows, wantCheck, stages, stageNote, branchLine };
    };
    // これから出すぶんは、最初の段階からになる（判定しなくても分かる）
    const names = ["develop", "staging", "main"].filter((t) => t === "main" || input.envBranches.includes(t));
    const fromFirst = (note: string) =>
        `${names
            .map((t, i) => (i === 0 ? paint.boldCyan(`▸ ${t}`) : paint.dim(`× ${t}`)))
            .join(` ${paint.dim("⇒")} `)}  ${paint.dim(note)}`;
    const firstStages = names.map((name, i): Stage =>
        i === 0 ? { name, state: "next", note: "次の PR 先" } : { name, state: "wait", note: "まだ" },
    );
    const nothing = "（出す対象は、まだありません）";
    // 対象が空のとき・対象を書いても送る前（PR に入らない）のときは、GitHub に問い合わせない
    const unsent = input.targetsEmpty === false && (input.uncommitted || input.git.unpushed);
    if (input.targetsEmpty === true || unsent) {
        const note = unsent ? "（Push すると出せます）" : nothing;
        return view(fromFirst(note), firstStages, note, false);
    }
    const ask = paint.dim("（Enter で確かめる）");
    let st = parseNextStatus(input.nextStatus, input.git.head);
    // 判定は対象のファイルの中身にもよる。先端のコミットが同じでも、空・空でないが変わっていたら、古い結果は使わない
    if (st && input.targetsEmpty != null && st.skipped !== input.targetsEmpty) st = null;
    // 今の先端の結果がなければ、前回の結果（同じブランチ・1 日以内）を出す。今の先端の判定が失敗しているときは、その理由を優先する
    let usedPrev = false;
    if (!st && input.prev && !((input.error ?? "") !== "" && !input.checking)) {
        st = input.prev;
        usedPrev = true;
    }
    let rel: string;
    let stages: Stage[] = [];
    let stageNote = "";
    let wantCheck = usedPrev;
    if (st && input.refresh) wantCheck = true; // 前回の結果を出しながら、裏で判定し直す
    if (st?.skipped) {
        rel = fromFirst(nothing);
        stages = firstStages;
        stageNote = nothing;
    } else if (st) {
        const dup = new Set(st.tiers).size !== st.tiers.length;
        const nidx = st.tiers.indexOf(st.next);
        if (dup || (st.next !== "none" && nidx < 0)) {
            rel = ask; // 段階の重複・次の段階が一覧にない（形の崩れ）
        } else {
            const { next, pr } = st;
            stages = st.tiers.map((name, i): Stage => {
                if (next === "none" || i < nidx) return { name, state: "done", note: "リリース済み" };
                if (i > nidx) return { name, state: "wait", note: "まだ" };
                const first = nidx === 0 ? "（このコミットは未リリース）" : "";
                return { name, state: "next", note: pr !== "" ? `PR #${pr} 発行中` : `次の PR 先${first}` };
            });
            rel = st.tiers
                .map((t, i) => {
                    if (st.next === "none" || i < nidx) return paint.green(`✓ ${t}`);
                    if (i === nidx)
                        return paint.boldCyan(
                            st.pr !== ""
                                ? `▸ ${t} (PR #${st.pr} 発行中)`
                                : nidx === 0
                                  ? `▸ ${t} (次のPR・このコミットは未リリース)`
                                  : `▸ ${t} (次のPR)`,
                        );
                    return paint.dim(`× ${t}`);
                })
                .join(` ${paint.dim("⇒")} `);
            if (st.next === "none") rel += `  ${paint.green("(全段階にリリース済み)")}`;
        }
    } else {
        wantCheck = true;
        const why = input.error ?? "";
        rel = input.checking
            ? paint.dim("（確かめています…）")
            : why !== ""
              ? paint.yellow(`（確認できません: ${why}）`) + paint.dim(" Enter で確かめ直す")
              : ask;
    }
    let suffix = usedPrev ? "（前回の結果）" : "";
    if (st && input.checking) suffix = usedPrev ? "（前回の結果。更新中…）" : "（更新中…）";
    if (suffix !== "") {
        rel += `  ${paint.dim(suffix)}`;
        stageNote = stageNote === "" ? suffix : `${stageNote}${suffix}`;
    }
    return view(rel, stages, stageNote, wantCheck);
}
