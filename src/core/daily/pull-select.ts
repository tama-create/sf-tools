/**
 * sft pull の判定（副作用のない関数）: 調べる種類・候補の条件・扱い（取り込む / 表示だけ）・上書きの可否・deploy-target.txt への追記。
 * 組織・git・ファイルは触らず、値を受け取る（流れは pull.ts）。
 *
 * 【候補の条件】更新者が接続中のユーザー・更新日時が期間の始まり以降（`--type` のときは使わない）・管理パッケージの部品でない
 * 【表示だけ】複数の人の設定が 1 ファイルに入る種類（プロファイル・権限セットグループ・まとめの種類とその子・設定・翻訳）と FlowDefinition。
 * 権限セットとオブジェクトの本体は、新しく作ったもの（origin/main にも開始時のコミットにも無い）だけ取り込む
 * 【上書きの条件】origin/main か開始時のコミットと同じ内容は外す。手元と同じなら追記だけ。違えば、次のどれかのときだけ上書きする:
 * 手元にも開始時のコミットにも無い（記録がなければ、ブランチの履歴にも一度も無い）／ 開始後に手元で変えていない（記録があるときだけ）／
 * 前回の pull で書いた内容のまま。どれでもなければ、衝突
 *
 * 設計: doc/design/sft-pull-design.md 4・5 章
 *
 * @packageDocumentation
 */
import { contentLines } from "../shared/branches.ts";

/** 組織の一覧の 1 件（lib/metasync.js list の出力） */
export type Entry = {
    type: string;
    fullName: string;
    by: string;
    createdBy: string;
    createdDate: string;
    date: string;
    state: string;
};

/** 調べる種類: metadata.txt の有効な行（除外を除く）と、その子。only があれば、その種類だけ */
export function pullTypes(metadata: string, children: string, exclude: string, only: string): string[] {
    const excluded = new Set(contentLines(exclude).map((l) => l.trim()));
    const listed = only !== "" ? [only] : contentLines(metadata).map((l) => l.trim());
    const types = new Set(listed.filter((t) => !excluded.has(t)));
    if (only === "") {
        for (const line of contentLines(children)) {
            const [parent, child] = line.trim().split(/\s+/);
            if (parent && child && types.has(parent) && !excluded.has(child)) types.add(child);
        }
    }
    return [...types];
}

const AGGREGATE = new Set([
    "CustomLabels",
    "CustomLabel",
    "Workflow",
    "WorkflowRule",
    "WorkflowFieldUpdate",
    "WorkflowAlert",
    "WorkflowTask",
    "WorkflowOutboundMessage",
    "SharingRules",
    "SharingOwnerRule",
    "SharingCriteriaRule",
    "AssignmentRules",
    "AssignmentRule",
    "AutoResponseRules",
    "AutoResponseRule",
    "EscalationRules",
    "EscalationRule",
    "MatchingRules",
    "MatchingRule",
]);

/** 一覧の段階で、表示だけにする理由（取り込みの対象なら null） */
export function displayReason(entry: Entry, userId: string): string | null {
    const { type } = entry;
    if (type === "Profile" || type === "PermissionSetGroup")
        return "複数の人の設定が 1 ファイルに入るため、手で取り込んでください";
    if (AGGREGATE.has(type)) return "まとめが 1 ファイルの種類のため、手で取り込んでください";
    if (type.endsWith("Settings") || type.endsWith("Translation") || type === "Translations")
        return "設定・翻訳は、ファイル全体が変わるため、手で取り込んでください";
    if (type === "FlowDefinition") return "有効な版の番号は組織ごとに違うため、取り込みません";
    if (type === "PermissionSet" && entry.createdBy !== userId) return "他の人が作った権限セットです";
    return null;
}

/** 1970 年のまま（日時で変更を見分けられない） */
export function isEpoch(date: string): boolean {
    return date === "" || /^(1970|0001)-/.test(date);
}

/** 取り込みの候補（selected = 選択中） */
export type Candidate = { entry: Entry; selected: boolean };

/** 一覧を、取り込みの候補・表示だけのもの・期間より前の件数に分ける。since は ms */
export function classify(
    entries: readonly Entry[],
    userId: string,
    since: number,
    typed: boolean,
): { candidates: Candidate[]; displayOnly: { entry: Entry; reason: string }[]; older: number } {
    const candidates: Candidate[] = [];
    const displayOnly: { entry: Entry; reason: string }[] = [];
    let older = 0;
    for (const entry of entries) {
        if (entry.by !== userId || entry.state === "installed") continue;
        const recent = !isEpoch(entry.date) && Date.parse(entry.date) >= since;
        if (!recent && !typed) {
            if (!isEpoch(entry.date)) older++;
            continue;
        }
        const reason = displayReason(entry, userId);
        if (reason !== null) displayOnly.push({ entry, reason });
        else candidates.push({ entry, selected: recent });
    }
    const byName = (a: Entry, b: Entry) => `${a.type}:${a.fullName}`.localeCompare(`${b.type}:${b.fullName}`);
    candidates.sort((a, b) => byName(a.entry, b.entry));
    displayOnly.sort((a, b) => byName(a.entry, b.entry));
    return { candidates, displayOnly, older };
}

/** オブジェクトの子の種類 → objects/<オブジェクト>/ の下のフォルダ */
const CHILD_DIRS: Readonly<Record<string, string>> = {
    CustomField: "fields",
    ValidationRule: "validationRules",
    RecordType: "recordTypes",
    ListView: "listViews",
    WebLink: "webLinks",
    FieldSet: "fieldSets",
    CompactLayout: "compactLayouts",
    BusinessProcess: "businessProcesses",
    SharingReason: "sharingReasons",
    Index: "indexes",
};

/**
 * ターゲットファイルの 1 行やファイルのパス（ファイル・部品のフォルダ・[members] の「種類:名前」）が、一覧の部品に当たるか。
 * dirs は、種類 → フォルダ名（config/metadata-dirs.txt）
 */
export function samePart(entry: Entry, path: string, dirs: ReadonlyMap<string, string>): boolean {
    const member = /^([A-Za-z]+):(.+)$/.exec(path);
    if (member !== null && !path.includes("/main/default/"))
        return member[1] === entry.type && (member[2] === "*" || member[2] === entry.fullName);
    const tail = tailOf(path);
    const child = CHILD_DIRS[entry.type];
    if (child !== undefined) {
        const dot = entry.fullName.indexOf(".");
        const object = entry.fullName.slice(0, dot);
        return (
            tail === `objects/${object}` ||
            tail.startsWith(`objects/${object}/${child}/${entry.fullName.slice(dot + 1)}.`)
        );
    }
    if (entry.type === "CustomObject")
        return (
            tail === `objects/${entry.fullName}` ||
            tail === `objects/${entry.fullName}/${entry.fullName}.object-meta.xml`
        );
    const dir = dirs.get(entry.type);
    if (dir === undefined) return false;
    const stem = `${dir}/${entry.fullName}`;
    return tail === stem || tail.startsWith(`${stem}.`) || tail.startsWith(`${stem}/`);
}

/**
 * 他の人が期間内に保存した部品のうち、自分の版が組織に残っていない可能性があるもの:
 * 作成者が自分・または、mine（deploy-target.txt の行と、ジョブのコミットで変わったファイル）に当たるもの
 */
export function overwrittenByOthers(
    entries: readonly Entry[],
    userId: string,
    since: number,
    mine: readonly string[],
    dirs: ReadonlyMap<string, string>,
): Entry[] {
    return entries.filter(
        (e) =>
            e.by !== userId &&
            !isEpoch(e.date) &&
            Date.parse(e.date) >= since &&
            (e.createdBy === userId || mine.some((p) => samePart(e, p, dirs))),
    );
}

function globToRegex(pattern: string): string {
    let re = "";
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i] as string;
        if (c === "*") {
            if (pattern[i + 1] !== "*") re += "[^/]*";
            else if (pattern[i + 2] === "/") {
                re += "(?:.*/)?";
                i += 2;
            } else {
                re += ".*";
                i += 1;
            }
        } else if (c === "?") re += "[^/]";
        else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return re;
}

/**
 * 取り込みの対象にしないファイルか。.forceignore に当たるもの（lib/metasync.js と同じ簡易版。否定の行は無視）と、
 * 組織に無いのが普通のもの（LWC などの __tests__・__mocks__、. で始まるファイル）。これらは、上書きも削除もしない
 */
export function ignoreMatcher(forceignore: string): (path: string) => boolean {
    const rules: RegExp[] = [/(?:^|\/)(?:__tests__|__mocks__)\//, /(?:^|\/)\.[^/]*$/];
    for (const raw of contentLines(forceignore)) {
        let line = raw.trim();
        if (line.startsWith("!")) continue;
        const rooted = line.startsWith("/");
        line = line.replace(/^\//, "").replace(/\/+$/, "");
        if (line === "") continue;
        const body = globToRegex(line);
        rules.push(new RegExp(rooted || line.includes("/") ? `^${body}(?:/.*)?$` : `(?:^|/)${body}(?:/.*)?$`));
    }
    return (path) => rules.some((r) => r.test(path));
}

/** 1 ファイルの内容の印（null = ファイルがない） */
export type Versions = {
    fetched: string | null;
    worktree: string | null;
    head: string | null;
    main: string | null;
    /** 開始時のコミット（記録がなければ merge-base） */
    base: string | null;
    /** ブランチの履歴に一度でもあった */
    history: boolean;
};

/**
 * 扱い: exclude = 対象外・append = 追記だけ・copy = 上書きして追記・keep = 組織が前回の取り込みから変わっていないので、手元を残す・
 * deleted = 手元で消した部品なので、取り込まない
 */
export type Verdict = "exclude" | "append" | "copy" | "keep" | "deleted";

/**
 * 1 部品（files = その部品のすべてのファイル。取得した側と手元の側の和集合）の扱い。
 * 手元で直していても、組織の内容で上書きする（「デプロイ → 画面で直す → 取り込む」を繰り返すため。差分は Git で分かる。コミットしていない
 * 直しは、呼ぶ側が控えを残す）。unchangedInOrg = 組織の内容が、前回の取り込みのときのまま（手元の、まだ出していない直しを消さない）。
 * recorded = 開始時のコミットの記録がある
 */
export function judge(files: readonly Versions[], recorded: boolean, unchangedInOrg: boolean): Verdict {
    const same = (pick: (v: Versions) => string | null) => files.every((v) => v.fetched === pick(v));
    if (same((v) => v.main) || same((v) => v.base)) return "exclude";
    if (same((v) => v.worktree)) return "append";
    if (unchangedInOrg) return "keep";
    const had = files.some((v) => v.base !== null || v.head !== null || (!recorded && v.history));
    return had && files.every((v) => v.worktree === null) ? "deleted" : "copy";
}

/** 上書きする 1 ファイルについて、人に知らせること（record = 前回の取り込みで書いた内容の印。なければ undefined） */
export function replaced(
    v: Versions,
    recorded: boolean,
    record: string | null | undefined,
): { mine: boolean; unsaved: boolean; others: boolean } {
    const no = { mine: false, unsaved: false, others: false };
    // 手元にない・組織と同じ・前回の取り込みのまま・開始時のままなら、失うものはない（main の新しい版は、push のときに Git が合わせる）
    if (v.worktree === null || v.worktree === v.fetched || v.worktree === record) return no;
    if (recorded && v.worktree === v.base) return no;
    return {
        mine: v.worktree !== v.main,
        // コミットしていない直しは、Git では戻せない
        unsaved: v.worktree !== v.head,
        // 取り込み済みの main の変更（ほかの人の分）が、組織の古い内容で消えるおそれ
        others: (!recorded && v.main !== null) || (v.main !== null && v.main !== v.base),
    };
}

/** deploy-target.txt の [files] に、まだないパスを足す。人が書いた行は変えない。足したパスも返す */
export function appendTargets(text: string, paths: readonly string[]): { text: string; added: string[] } {
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = text.split(/\r?\n/);
    let section = "[files]";
    let membersAt = -1;
    const present = new Set<string>();
    for (let i = 0; i < lines.length; i++) {
        const line = (lines[i] as string).trim();
        if (line === "[files]" || line === "[members]") {
            section = line;
            if (line === "[members]" && membersAt < 0) membersAt = i;
        } else if (section === "[files]" && line !== "" && !line.startsWith("#")) present.add(line);
    }
    const added = [...new Set(paths)].filter((p) => !present.has(p));
    if (added.length === 0) return { text, added };
    let at = membersAt < 0 ? lines.length : membersAt;
    while (at > 0 && (lines[at - 1] as string).trim() === "") at--;
    const tail = lines.slice(at);
    // 末尾に足すときは、改行で終わらせる
    if (membersAt < 0 && tail.length === 0) tail.push("");
    return { text: [...lines.slice(0, at), ...added, ...tail].join(eol), added };
}

/** 部品の一覧の 1 行 */
export const label = (e: { type: string; fullName: string }): string => `${e.type}:${e.fullName}`;

/** 取り込んだファイル（main/default からの相対）が、手元のどれに当たるかの「末尾」 */
export function tailOf(path: string): string {
    const i = path.indexOf("/main/default/");
    return i < 0 ? path : path.slice(i + "/main/default/".length);
}

/** 部品のフォルダ（LWC・Aura・展開した静的リソースは、フォルダ 1 つが 1 部品）。それ以外は null */
export function bundleFolder(type: string, path: string): string | null {
    const m =
        type === "LightningComponentBundle"
            ? /^(.*\/lwc\/[^/]+)\//.exec(path)
            : type === "AuraDefinitionBundle"
              ? /^(.*\/aura\/[^/]+)\//.exec(path)
              : type === "StaticResource"
                ? /^(.*\/staticresources\/[^/]+)\//.exec(path)
                : null;
    return m?.[1] ?? null;
}

/** deploy-target.txt に書くパス（部品ごと） */
export function targetPaths(type: string, files: readonly string[], folder: string | null): string[] {
    const meta = files.find((f) => f.endsWith("-meta.xml"));
    if (type === "StaticResource") return folder !== null && meta !== undefined ? [meta] : [...files].sort();
    if (folder !== null) return [folder];
    const body = files.filter((f) => !f.endsWith("-meta.xml")).sort();
    return body.length > 0 ? body : [...files].sort();
}

/** フローの状態（取得した中身の <status>） */
export function flowStatus(xml: string): string {
    return /<status>([^<]*)<\/status>/.exec(xml)?.[1] ?? "";
}

/** 増えた行・減った行（順番は見ない。権限セットの差分の表示用） */
export function lineDiff(before: string, after: string): { added: string[]; removed: string[] } {
    const rows = (t: string) =>
        t
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l !== "");
    const rest = new Map<string, number>();
    for (const l of rows(before)) rest.set(l, (rest.get(l) ?? 0) + 1);
    const added: string[] = [];
    for (const l of rows(after)) {
        const n = rest.get(l) ?? 0;
        if (n > 0) rest.set(l, n - 1);
        else added.push(l);
    }
    const removed = [...rest].flatMap(([l, n]) => Array<string>(n).fill(l));
    return { added, removed };
}
