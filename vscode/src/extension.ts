/**
 * SF-TOOLS の VS Code の拡張機能（骨組み。段階 7 の最初の版）。サイドバーに、`sft menu --json` の項目を出し、押すと画面（出力の欄と、確認の選択・入力のダイアログ）で `sft <名前>` を動かす。
 * 押したあとは、「本当に実行しますか？」のダイアログを出す（誤って押したときのため。確認の印がある項目だけ）。SwitchOrg だけは、1 つの入力画面（エイリアス・ログイン元のラジオボタン・実行）で済ませる（org-form.ts）。
 * 動かしているあいだは、ほかの項目（動かしている項目も）を押せない。通知の「キャンセル」で中断できる（SwitchOrg はブラウザのログインだけを止め、
 * 元の接続設定は sft が戻す。ほかは sft とその下の処理を止める。Windows では強制終了になるので、.git/index.lock が残ることがある。
 * Deploy は中断しても、組織の側の反映が続くことがある）。
 * 複数のフォルダを開いているときは、最初の SF-TOOLS のプロジェクトを動かす（プロジェクトが 2 つ以上あれば、対象の名前を「状況」の先頭に出す）。
 * 信頼されていないワークスペースでは動かない（package.json の untrustedWorkspaces）。
 * sft の MCP サーバーを VS Code に自動で登録し（VS Code 1.101 以上）、AI が MCP で求めた確認待ちの依頼は、通知して人に聞く（「画面で実行」）。
 *
 * 【決まり】（doc/design/architecture.md 6.5。作るときの 4 つの決まり）
 *   1. 開いただけで、プロジェクトのファイルを書き換えない（設定ファイルにも書かない）
 *   2. 組織・ブランチの表示は、古い保存の情報を使わない（読み直すたびに、今のフォルダから `sft status --json` で読む。確かめている間は「確かめています」だけを出す）
 *   3. 利用状況を、外へ送らない（テレメトリなし）
 *   4. 部品を、勝手に入れたり更新したりしない（固定された sft がなければ、知らせるだけ）
 *   読み直すのは、開いたとき・操作（端末・「画面で実行」）が終わったとき・フォルダを足した・外したとき・手動（サイドバーの更新ボタン）だけ。
 *   ただし、デバッグログの取得役の状態ファイル（logs/apex/.status）が変わったときは、状況の行だけを静かに読み直す
 *   （「確かめています」は出さず、項目も判定も動かさない。開いた直後の「準備中」が、取得中に変わるため）。
 *   次の PR 先（ブランチの段階）の判定（sft pr --status）は、使える結果がないときだけ、読み直しの中で 1 回動かす（結果は sf-tools/logs/ に書かれる。追跡されるファイルは書き換えない。ランチャーと同じ）。窓に戻ったときには読み直さない（表示が古くても、sft deploy は実行時に、実際に接続している組織を確かめて聞く）
 *   開いたとき・読み直しで動かすのは、読み取りだけの `sft menu --json`・`sft status --json` と、上の判定（sft pr --status）だけ。ほかの操作は、人がボタンを押したときだけ
 *
 * @packageDocumentation
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import {
    answerLine,
    CHOICE_LABELS,
    cancelledMessage,
    cancelPattern,
    checkAnswer,
    checkItems,
    confirmMessage,
    confirmTarget,
    descendantsOf,
    eventsArgs,
    formAnswers,
    LOG_STATUS_RELATIVE,
    type MenuItem,
    mcpArgs,
    numberedOptions,
    PENDING_RELATIVE,
    PINNED_SFT,
    PROJECT_RELATIVE,
    type ProcessInfo,
    parseEventLine,
    parseMenu,
    parsePending,
    parseProcessList,
    parseStatus,
    pendingText,
    projectFolders,
    type Stage,
    shortPath,
    statusLines,
    visibleItems,
} from "./menu-model";
import { showOrgForm } from "./org-form";

/** 知らせの行・リリースの段階の見出しと行（状況のパネル）・コマンドの項目（コマンドのパネル） */
type Node =
    | { kind: "item"; item: MenuItem }
    | { kind: "note"; text: string }
    | { kind: "stages"; stages: Stage[]; note: string }
    | { kind: "stage"; stage: Stage };

/** 段階の行の印と色（出し終わった・次に出す・まだ） */
const STAGE_ICONS: Record<Stage["state"], readonly [string, string]> = {
    done: ["check", "testing.iconPassed"],
    next: ["triangle-right", "charts.blue"],
    wait: ["circle-outline", ""],
};

/** 開いているフォルダのうち、SF-TOOLS のプロジェクト（決め方は menu-model.ts の projectFolders） */
const projects = () =>
    projectFolders(vscode.workspace.workspaceFolders ?? [], (f) => existsSync(join(f.uri.fsPath, PROJECT_RELATIVE)));

/** 動かす対象のフォルダ。複数のフォルダを開いているときは、最初の SF-TOOLS のプロジェクト（1 つもなければ、最初のフォルダ） */
const projectRoot = (): vscode.WorkspaceFolder | undefined => projects()[0] ?? vscode.workspace.workspaceFolders?.[0];

/** 固定された sft の場所（対象のフォルダの中）。なければ null */
function pinnedSft(): string | null {
    const root = projectRoot()?.uri.fsPath;
    if (!root) return null;
    const path = join(root, PINNED_SFT);
    return existsSync(path) ? path : null;
}

/** 画面から動かす sft の環境変数。AI 操作の指定（親から引き継いだもの）は外す: 質問には、人が画面で答える */
function userEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    delete env.SF_TOOLS_AI;
    delete env.SF_TOOLS_ANSWERS;
    return env;
}

/** 読み取りだけのサブコマンド（menu・status）を、同期でなく起動して、標準出力を返す（画面を止めない。プロジェクトのフォルダで動かす） */
function readOnly(
    sft: string,
    cwd: string,
    sub: "menu" | "status",
    extra: readonly string[] = [],
): Promise<string | null> {
    return new Promise((resolve) => {
        execFile("node", [sft, sub, "--json", ...extra], { cwd, env: userEnv(), timeout: 15_000 }, (err, stdout) =>
            resolve(err ? null : stdout),
        );
    });
}

/**
 * 次の PR 先の判定（`sft pr --status`。GitHub に問い合わせる。約 10 秒）を動かして、終わりを待つ。結果は sft がログ置き場（sf-tools/logs/）に書く
 * （ランチャーも同じものを動かす。追跡されるファイルは書き換えない）。失敗しても、ここでは何も言わない（読み直した状況の側が、理由を出す）
 */
function runPrStatus(sft: string, cwd: string): Promise<void> {
    return new Promise((resolve) => {
        execFile("node", [sft, "pr", "--status"], { cwd, env: userEnv(), timeout: 90_000 }, () => resolve());
    });
}

/**
 * サイドバーの 2 つのパネル（「状況」と「コマンド」）の表示を、1 つの状態から作る。パネルごとに題の帯がつくので、境目が一目で分かる。
 * 状況のパネルは知らせの行、コマンドのパネルは押せる項目の行を出す。読み直しは、2 つ同時に更新する
 */
class MenuProvider {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this.changed.event;
    /** 状況のパネルの行 */
    private statusNodes: Node[] = [{ kind: "note", text: "確かめています…" }];
    /** コマンドのパネルの行（読み込むまでは、空） */
    private commandNodes: Node[] = [];

    /** 2 つのパネルの、行の出し元。どちらも同じ状態を読み、読み直しで同時に更新される */
    view(kind: "status" | "commands"): vscode.TreeDataProvider<Node> {
        return {
            onDidChangeTreeData: this.changed.event,
            getTreeItem: (node) => this.getTreeItem(node),
            getChildren: (node) => {
                if (node === undefined) return kind === "status" ? this.statusNodes : this.commandNodes;
                return node.kind === "stages" ? node.stages.map((stage): Node => ({ kind: "stage", stage })) : [];
            },
        };
    }
    /** 読み直しの通し番号。判定を待つあいだに、別の読み直しが始まったら、古い結果で表示を上書きしない */
    private generation = 0;
    /** 最後に読み直したときの項目の行（状況の行だけを読み直すときに使う） */
    private menuNodes: Node[] = [];

    /** 読み込んだ項目（実行前の確認を、呼び出し側の引数でなく、ここから決める） */
    items(): MenuItem[] {
        return this.menuNodes.flatMap((n) => (n.kind === "item" ? [n.item] : []));
    }

    /** 状況の出力から、状況のパネルの行を作る */
    private compose(statusOut: string | null): { nodes: Node[]; wantCheck: boolean } {
        const nodes: Node[] = [];
        // プロジェクトを複数開いているときは、どれを動かすのかを、いちばん上に出す（取り違えて Deploy しないように）
        if (projects().length > 1)
            nodes.push({ kind: "note", text: `対象のフォルダ: ${shortPath(projectRoot()?.uri.fsPath ?? "")}` });
        const status = statusOut === null ? null : parseStatus(statusOut);
        if (status === null || "error" in status)
            nodes.push({
                kind: "note",
                text: status === null ? "状況を読めません（node と sft の状態を確かめてください）" : status.error,
            });
        else {
            for (const text of statusLines(status.status)) nodes.push({ kind: "note", text });
            const { stages, stageNote } = status.status;
            if (stages.length > 0) nodes.push({ kind: "stages", stages, note: stageNote });
        }
        return { nodes, wantCheck: status !== null && !("error" in status) && status.status.wantCheck };
    }

    /** 読み直す。確かめている間は、前の値を出さない（古い情報で、組織やブランチを見せない） */
    async load(): Promise<void> {
        const gen = ++this.generation;
        this.statusNodes = [{ kind: "note", text: "確かめています…" }];
        this.commandNodes = [];
        this.changed.fire();
        const sft = pinnedSft();
        const root = projectRoot()?.uri.fsPath;
        if (sft === null || root === undefined) {
            this.statusNodes = [
                {
                    kind: "note",
                    text: "固定された sft が見つかりません（sf-tools/node_modules）。端末で sft を開いて、準備してください",
                },
            ];
            this.changed.fire();
            return;
        }
        const [statusOut, menuOut] = await Promise.all([readOnly(sft, root, "status"), readOnly(sft, root, "menu")]);
        if (gen !== this.generation) return; // 待つあいだに、別の読み直しが始まった
        const menuNodes: Node[] = [];
        const menu = menuOut === null ? null : parseMenu(menuOut);
        if (menu === null || "error" in menu)
            menuNodes.push({
                kind: "note",
                text: menu === null ? "項目を読めません（node と sft の状態を確かめてください）" : menu.error,
            });
        else for (const item of visibleItems(menu.items)) menuNodes.push({ kind: "item", item });
        this.menuNodes = menuNodes;
        const first = this.compose(statusOut);
        this.statusNodes = first.nodes;
        this.commandNodes = menuNodes;
        this.changed.fire();
        // 次の PR 先の判定が要るときだけ、裏で動かして（1 回だけ）、終わったら読み直した状況に差し替える。ほかの表示は、先に出ている
        if (!first.wantCheck) return;
        await runPrStatus(sft, root);
        if (gen !== this.generation) return;
        const after = this.compose(await readOnly(sft, root, "status", ["--after-check"]));
        if (gen !== this.generation) return;
        this.statusNodes = after.nodes;
        this.changed.fire();
    }

    /**
     * 状況の行だけを、静かに読み直す（デバッグログの状態ファイルが変わったとき。準備中 → 取得中 など）。
     * 「確かめています」は出さず、項目も判定（sft pr --status）も動かさない。判定が要る状況・読み直しの最中・変わらないときは、何もしない
     */
    async refreshStatus(): Promise<void> {
        const sft = pinnedSft();
        const root = projectRoot()?.uri.fsPath;
        if (sft === null || root === undefined || this.menuNodes.length === 0) return; // まだ読み込んでいない
        const gen = this.generation;
        const out = await readOnly(sft, root, "status");
        if (gen !== this.generation) return; // 待つあいだに、読み直しが始まった（そちらを優先する）
        const next = this.compose(out);
        if (next.wantCheck || JSON.stringify(next.nodes) === JSON.stringify(this.statusNodes)) return;
        this.statusNodes = next.nodes;
        this.changed.fire();
    }

    /** 動かしている項目の名前（なければ null）。動かしているあいだは、どの項目も押せない */
    private busy: string | null = null;

    /** 動かしている項目を、表示に反映する（読み直しはしない） */
    setBusy(name: string | null): void {
        this.busy = name;
        this.changed.fire();
    }

    getTreeItem(node: Node): vscode.TreeItem {
        if (node.kind === "stages") {
            const t = new vscode.TreeItem("リリースの段階", vscode.TreeItemCollapsibleState.Expanded);
            t.iconPath = new vscode.ThemeIcon("info");
            t.description = node.note;
            return t;
        }
        if (node.kind === "stage") {
            const t = new vscode.TreeItem(node.stage.name);
            t.description = node.stage.note;
            const [icon, color] = STAGE_ICONS[node.stage.state];
            t.iconPath = new vscode.ThemeIcon(icon, color === "" ? undefined : new vscode.ThemeColor(color));
            return t;
        }
        if (node.kind === "note") {
            const t = new vscode.TreeItem(node.text);
            t.iconPath = new vscode.ThemeIcon("info");
            return t;
        }
        const t = new vscode.TreeItem(node.item.label);
        t.tooltip = `sft ${node.item.name}`;
        if (this.busy !== null) {
            // 動かしているあいだは、どの項目も押せない（動かしている項目は、回る印・ほかは、薄い印。クリックしても、何も起きない）
            const mine = this.busy === node.item.name;
            t.description = mine ? "実行中…" : node.item.description;
            t.iconPath = new vscode.ThemeIcon(mine ? "sync~spin" : "circle-slash");
            t.contextValue = "sftItemBusy";
            return t;
        }
        t.description = node.item.description;
        t.iconPath = new vscode.ThemeIcon("play");
        t.contextValue = "sftItem";
        t.command = {
            command: "sftools.run",
            title: "実行",
            arguments: [node.item.name],
        };
        return t;
    }
}

/** 動かしている項目の名前（なければ null）。1 つ動いているあいだは、ほかのものを始めない */
let activeRun: string | null = null;
/** 動かしている項目が変わったときに、サイドバーの表示を直す（activate が、本物を入れる） */
let onBusyChange: (name: string | null) => void = () => {};

/** チェックボックスの複数選択のダイアログ。Enter で、チェックの入った番号の全部を `=1,3` の形で返す。閉じたら undefined（やめる） */
function pickChecks(spec: NonNullable<ReturnType<typeof checkItems>>): Promise<string | undefined> {
    type Row = vscode.QuickPickItem & { n: number };
    const pick = vscode.window.createQuickPick<Row>();
    pick.title = spec.title;
    pick.placeholder = "チェックを入れて Enter で取り込みます（右上のボタン: すべて選択・すべて外す）";
    pick.canSelectMany = true;
    pick.ignoreFocusOut = true;
    pick.matchOnDescription = true;
    pick.items = spec.items.map((i) => ({ label: i.label, description: i.detail, n: i.n }));
    pick.selectedItems = pick.items.filter((_, k) => spec.items[k]?.checked === true);
    const all = { iconPath: new vscode.ThemeIcon("check-all"), tooltip: "すべて選択" };
    const none = { iconPath: new vscode.ThemeIcon("clear-all"), tooltip: "すべて外す" };
    pick.buttons = [all, none];
    pick.onDidTriggerButton((b) => {
        pick.selectedItems = b === all ? pick.items : [];
    });
    return new Promise((resolve) => {
        let accepted = false;
        pick.onDidAccept(() => {
            accepted = true;
            resolve(checkAnswer(pick.selectedItems.map((r) => r.n)));
            pick.hide();
        });
        pick.onDidHide(() => {
            if (!accepted) resolve(undefined);
            pick.dispose();
        });
        pick.show();
    });
}

/**
 * `sft <名前> --events` を動かし、出力を出力の欄に写し、問いを VS Code の入力画面に写す（設計: doc/design/events-protocol.md）。
 * 答えは、人が入れたものだけを返す（ダイアログか、人が入力画面に入れた内容）。ダイアログを閉じたら cancel（Ctrl+C と同じ）
 */
function runWithEvents(
    sft: string,
    root: string,
    name: string,
    channel: vscode.OutputChannel,
    extra: readonly string[] = [],
    onDone?: () => void,
    /** 人が入力画面（フォーム）に入れた内容で、質問に答える関数（答えられない質問・2 回目以降は undefined → ふつうのダイアログ） */
    presetAnswer?: (prompt: string) => string | undefined,
): void {
    if (activeRun !== null) {
        void vscode.window.showInformationMessage(`「${activeRun}」を実行中です。終わるまで、お待ちください。`);
        onDone?.();
        return;
    }
    // 引数は、実行中の印を付ける前に作る（使えない名前で例外になっても、「実行中」のまま固まらないように）
    let args: string[];
    try {
        args = eventsArgs(sft, name, extra);
    } catch (e) {
        void vscode.window.showErrorMessage(`実行できません: ${e instanceof Error ? e.message : String(e)}`);
        onDone?.();
        return;
    }
    activeRun = name;
    onBusyChange(name);
    const release = () => {
        if (activeRun === null) return;
        activeRun = null;
        onBusyChange(null);
    };
    channel.show(true);
    channel.appendLine(`--- sft ${name} ---`);
    const env = userEnv();
    if (presetAnswer !== undefined) delete env.SF_INIT_LOGIN_URL_START; // 入力画面で選んだログイン元を使う
    const child = spawn("node", args, { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
    // 実行中は、通知に最後の知らせを出し続け、「キャンセル」で中断できるようにする（ブラウザのログイン待ちなどで、先へ進まないとき用）
    let report: (text: string) => void = () => {};
    let endProgress: () => void = () => {};
    let cancelled = false;
    void vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `「${name}」を実行中`, cancellable: true },
        (progress, token) =>
            new Promise<void>((resolve) => {
                report = (text) => progress.report({ message: text });
                endProgress = resolve;
                token.onCancellationRequested(() => {
                    void cancelRun(child.pid, name, channel).then((stopped) => {
                        if (stopped) cancelled = true;
                    });
                });
            }),
    );
    let buffered = "";
    let finished = false;
    /** 最後に出た知らせ（INFO・SUCCESS・WARNING）。終わりの通知に添える（例: 「develop への PR（#43）が発行済みです」を、画面の隅でなく通知で見せる） */
    let lastNote = "";
    // 問いは 1 つずつ（sft は、答えが来るまで次の問いを出さない）
    const answer = (id: number, value?: string) => child.stdin.write(`${answerLine(id, value)}\n`);
    const ask = async (q: { id: number; kind: string; prompt: string; choices: string[] }) => {
        const preset = presetAnswer?.(q.prompt);
        if (preset !== undefined) return answer(q.id, preset);
        const title = q.prompt.replace(/\s*\[[A-Za-z/]+\]:?\s*$/, "").trim() || q.prompt;
        if (q.kind === "key" && q.choices.length > 0) {
            const picked = await vscode.window.showQuickPick(
                q.choices.map((c) => ({ label: CHOICE_LABELS[c] ?? c, value: c })),
                { title, placeHolder: title, ignoreFocusOut: true },
            );
            answer(q.id, picked?.value);
        } else if (q.kind === "line" && numberedOptions(q.prompt) !== null) {
            // 「[1] … [2] … 番号を選んでください」の質問は、番号を打たせずに、選択のダイアログにする
            const choice = numberedOptions(q.prompt);
            const picked = await vscode.window.showQuickPick(
                (choice?.options ?? []).map((o) => ({ label: o.label, value: o.value })),
                { title: choice?.title, placeHolder: choice?.title, ignoreFocusOut: true },
            );
            answer(q.id, picked?.value);
        } else if (q.kind === "line" && checkItems(q.prompt) !== null) {
            // チェックボックスの質問（取り込む部品の選択）は、複数選択のダイアログにする（すべて選択・すべて外すのボタンつき）
            answer(q.id, await pickChecks(checkItems(q.prompt) as NonNullable<ReturnType<typeof checkItems>>));
        } else {
            const text = await vscode.window.showInputBox({
                title,
                prompt: q.kind === "key" ? "1 文字を入力" : undefined,
                password: q.kind === "secret",
                ignoreFocusOut: true,
            });
            answer(q.id, text);
        }
    };
    // 文字の途中で切れないように、ストリームの側で UTF-8 にする
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        buffered += chunk;
        for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
            const line = buffered.slice(0, end).replace(/\r$/, "");
            buffered = buffered.slice(end + 1);
            const ev = parseEventLine(line);
            if (ev === null) continue; // 知らない種類・形は、無視する（追加に備える）
            if (ev.type === "log") {
                channel.appendLine(`[${ev.level}] ${ev.text}`);
                if (["INFO", "SUCCESS", "WARNING"].includes(ev.level) && ev.text.trim() !== "") {
                    lastNote = ev.text.trim();
                    report(lastNote);
                }
            } else if (ev.type === "question") void ask(ev);
            else {
                finished = true;
                const head = cancelled
                    ? cancelledMessage(name)
                    : `sft ${name}: ${ev.code === 0 ? "完了しました" : `終了コード ${ev.code}`}`;
                const message = lastNote === "" ? head : `${head}\n${lastNote}`;
                if (ev.code === 0) void vscode.window.showInformationMessage(message);
                else void vscode.window.showWarningMessage(message);
            }
        }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => channel.append(chunk));
    child.on("error", (e) => {
        endProgress();
        channel.appendLine(`[ERROR] sft を起動できません: ${e.message}`);
        release();
    });
    child.on("close", () => {
        endProgress();
        release();
        onDone?.();
        void vscode.commands.executeCommand("sftools.refresh"); // 操作が終わったら、必ず読み直す（組織・ブランチ・変更の件数が変わるため）
        if (!finished && cancelled) void vscode.window.showWarningMessage(cancelledMessage(name));
        else if (!finished) channel.appendLine("[ERROR] 結果を受け取る前に、sft が終了しました");
    });
}

/** 動いているプロセスの一覧（pid・親・コマンド行）。読めなければ空 */
function listProcesses(): Promise<ProcessInfo[]> {
    const windows = process.platform === "win32";
    const [file, args] = windows
        ? [
              "powershell.exe",
              [
                  "-NoProfile",
                  "-NonInteractive",
                  "-Command",
                  "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine,@{n='Started';e={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Json -Compress",
              ],
          ]
        : ["ps", ["-A", "-o", "pid=,ppid=,command="]];
    return new Promise((resolve) => {
        execFile(file as string, args as string[], { maxBuffer: 32 * 1024 * 1024 }, (error, stdout) =>
            resolve(error ? [] : parseProcessList(stdout, windows)),
        );
    });
}

/** プロセスを 1 つ止める。tree は、Windows で子孫ごと（一覧を読めず、自分で子孫を数えられないときだけ） */
function killProcess(pid: number, tree = false): void {
    if (process.platform === "win32")
        execFile("taskkill.exe", [...(tree ? ["/T"] : []), "/F", "/PID", String(pid)], () => {});
    else
        try {
            process.kill(pid, "SIGTERM");
        } catch {
            /* すでに終わっている */
        }
}

/**
 * 実行中の項目を中断する。止めたら true（止められなかったのに「中断しました」と出さないため）。
 * SwitchOrg は、ブラウザのログインだけを止める（sft が、元の接続設定を戻して終わる）。
 * ほかは、sft を先に止めてから（次の処理を始めさせない）、子孫を止める
 */
async function cancelRun(rootPid: number | undefined, name: string, channel: vscode.OutputChannel): Promise<boolean> {
    if (rootPid === undefined) return false;
    const procs = await listProcesses();
    const pattern = cancelPattern(name);
    const targets = descendantsOf(procs, rootPid, pattern);
    if (pattern !== undefined) {
        if (targets.length === 0) {
            void vscode.window.showInformationMessage(
                "いまは、中断できません（ブラウザのログインを待っているあいだだけ、中断できます）。",
            );
            return false;
        }
        channel.appendLine(
            "[INFO] 中断を求められたので、ブラウザのログインを止めます（元の接続設定は、sft が戻します）。",
        );
        for (const pid of targets) killProcess(pid);
        return true;
    }
    channel.appendLine("[INFO] 中断を求められたので、実行を止めます。");
    if (procs.length === 0) killProcess(rootPid, true);
    else for (const pid of [rootPid, ...targets]) killProcess(pid);
    return true;
}

/**
 * AI が MCP で求めた、確認待ちの依頼（sf-tools/logs/mcp-pending.json）を読み、人に通知する（設計: doc/design/d20-human-confirmation.md）。
 * 読むだけ（ファイルを書き換えない）。人が「画面で実行」を押したときだけ、同じコマンドを `--events` で動かす（自動では動かさない）。
 * 同じ依頼は、1 回だけ通知する（処理済みの記録は、VS Code の workspaceState）
 */
/** この窓の中で、すでに通知を出した依頼（時刻）。重ねて出さない */
const shownPending = new Set<string>();

async function checkPending(context: vscode.ExtensionContext, channel: vscode.OutputChannel): Promise<void> {
    const root = projectRoot()?.uri.fsPath;
    const sft = pinnedSft();
    if (root === undefined || sft === null) return;
    let text = "";
    // 書きかけ（JSON として読めない）なら、少し待って読み直す
    for (let i = 0; i < 2; i++) {
        try {
            text = readFileSync(join(root, PENDING_RELATIVE), "utf8");
            JSON.parse(text);
            break;
        } catch {
            if (i === 1) return;
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
    }
    const parsed = parsePending(text, Date.now());
    if ("ignore" in parsed) return;
    const request = parsed.pending;
    // 処理済み（人が「画面で実行」か「無視」を選んだもの）は、再読み込みのあとも出さない。選ばずに通知が消えただけなら、
    // この窓の中では 1 回だけ（ファイルの変化が重なっても、重ねて出さない）。窓を開き直せば、期限（15 分）まで、もう一度出す
    if (context.workspaceState.get<string>("sftools.handledPending") === request.at || shownPending.has(request.at))
        return;
    shownPending.add(request.at);
    const choice = await vscode.window.showWarningMessage(pendingText(request), "画面で実行", "無視");
    if (choice === "画面で実行" && "ignore" in parsePending(text, Date.now())) {
        // 通知を出したまま、期限（15 分）が過ぎた依頼は、実行しない
        void vscode.window.showInformationMessage("依頼の期限が切れています。もう一度、依頼してください。");
        return;
    }
    if (choice === "画面で実行" && activeRun !== null) {
        // ほかの実行中に押された: 処理済みにせず、終わったあとに、もう一度通知できるようにする
        shownPending.delete(request.at);
        void vscode.window.showInformationMessage(
            `「${activeRun}」を実行中です。終わってから、もう一度押してください。`,
        );
        return;
    }
    if (choice !== undefined) await context.workspaceState.update("sftools.handledPending", request.at);
    if (choice !== "画面で実行") return;
    if (request.sub === "push") {
        // メッセージは、通知に全文を出したものだけを、一時のファイルに書いて渡す
        const dir = mkdtempSync(join(tmpdir(), "sft-push-"));
        const file = join(dir, "message.txt");
        writeFileSync(file, `${request.message ?? ""}\n`, "utf8");
        runWithEvents(sft, root, "push", channel, ["-m", file], () => rmSync(dir, { recursive: true, force: true }));
    } else runWithEvents(sft, root, request.sub, channel);
}

/** いま接続している組織のエイリアス（.sf/config.json の target-org）。なければ空 */
function currentAlias(root: string): string {
    try {
        const alias = (JSON.parse(readFileSync(join(root, ".sf", "config.json"), "utf8")) as Record<string, unknown>)[
            "target-org"
        ];
        return typeof alias === "string" ? alias : "";
    } catch {
        return "";
    }
}

/**
 * 項目を押したあとの、「本当に実行しますか？」の確認（誤って押したときのため。ダイアログで出し、「実行」を押したときだけ進む）。
 */
async function confirmRun(label: string, description: string): Promise<boolean> {
    const picked = await vscode.window.showWarningMessage(confirmMessage(label, description), { modal: true }, "実行");
    return picked === "実行";
}

export function activate(context: vscode.ExtensionContext): void {
    const channel = vscode.window.createOutputChannel("SF-TOOLS");
    const provider = new MenuProvider();
    onBusyChange = (name) => {
        provider.setBusy(name);
        // 実行中に押して、実行できなかった確認待ちの依頼を、終わったら、もう一度知らせる
        if (name === null) void checkPending(context, channel);
    };
    context.subscriptions.push(
        vscode.window.registerTreeDataProvider("sftools.status", provider.view("status")),
        vscode.window.registerTreeDataProvider("sftools.menu", provider.view("commands")),
        channel,
        vscode.commands.registerCommand("sftools.refresh", () => provider.load()),
        vscode.commands.registerCommand("sftools.run", async (name: unknown) => {
            const sft = pinnedSft();
            const root = projectRoot()?.uri.fsPath;
            if (sft === null || root === undefined || typeof name !== "string") return;
            // 動かしているあいだは、ほかの項目（動かしている項目も）を押しても動かさない
            if (activeRun !== null) {
                void vscode.window.showInformationMessage(`「${activeRun}」を実行中です。終わるまで、お待ちください。`);
                return;
            }
            if (name === "switch-org") {
                // SwitchOrg は、1 つの入力画面（エイリアス・ログイン元・実行）で済ませる。「実行」を押すことが、確認になる
                const form = await showOrgForm(currentAlias(root));
                if (form !== undefined) runWithEvents(sft, root, name, channel, [], undefined, formAnswers(form));
                return;
            }
            // ほかの拡張機能などが、このコマンドを直接呼んでも、確認を省けないようにする
            const confirm = confirmTarget(provider.items(), name);
            if (confirm !== null && !(await confirmRun(confirm.label, confirm.description))) return;
            // VS Code のサイドバーから動かしたものは、いつも画面（出力の欄と、確認の選択・入力のダイアログ）で動かす
            runWithEvents(sft, root, name, channel);
        }),
    );
    // AI エージェント（VS Code の Copilot など）から、sft の道具を呼べるようにする（sft mcp。設計: doc/design/mcp-design.md）。
    // 固定された sft があるときだけ登録する。起動してよいかは、VS Code が利用者に聞く。書き込みの道具は、確認で止まり、答えは AI に渡らない
    const mcpChanged = new vscode.EventEmitter<void>();
    context.subscriptions.push(
        mcpChanged,
        vscode.lm.registerMcpServerDefinitionProvider("sftools.mcp", {
            // 対象のフォルダが変わったら、登録し直してもらう（画面と AI とで、別のプロジェクトを動かさないように）
            onDidChangeMcpServerDefinitions: mcpChanged.event,
            provideMcpServerDefinitions: () => {
                const sft = pinnedSft();
                const root = projectRoot()?.uri;
                if (sft === null || root === undefined) return [];
                const server = new vscode.McpStdioServerDefinition("SF-TOOLS（sft）", "node", mcpArgs(sft), {});
                server.cwd = root;
                return [server];
            },
        }),
    );
    // AI の確認待ちの依頼を見て、人に通知する（ファイルの変化と、開いたとき）
    let watching: vscode.Disposable[] = [];
    const stopWatching = () => {
        for (const d of watching) d.dispose();
        watching = [];
    };
    const watch = () => {
        stopWatching();
        const root = projectRoot();
        if (root === undefined) return;
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, PENDING_RELATIVE));
        let pendingTimer: ReturnType<typeof setTimeout> | undefined;
        const pendingSoon = () => {
            if (pendingTimer !== undefined) clearTimeout(pendingTimer);
            pendingTimer = setTimeout(() => void checkPending(context, channel), 500); // 書き終わってから読む
        };
        watching.push(watcher, watcher.onDidCreate(pendingSoon), watcher.onDidChange(pendingSoon), {
            dispose: () => pendingTimer !== undefined && clearTimeout(pendingTimer),
        });
        void checkPending(context, channel);
        // デバッグログの取得役の状態ファイルが変わったら、状況の行だけを静かに読み直す（開いた直後の「準備中」が、取得中に変わるため）
        const logWatcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(root, LOG_STATUS_RELATIVE),
        );
        let timer: ReturnType<typeof setTimeout> | undefined;
        const soon = () => {
            if (timer !== undefined) clearTimeout(timer);
            timer = setTimeout(() => void provider.refreshStatus(), 1500); // 続けて書かれても、1 回にまとめる
        };
        watching.push(logWatcher, logWatcher.onDidCreate(soon), logWatcher.onDidChange(soon), {
            dispose: () => timer !== undefined && clearTimeout(timer),
        });
    };
    watch();
    // フォルダを足した・外したとき: 対象が変わることがあるので、見張り・MCP の登録・表示をやり直す
    context.subscriptions.push(
        { dispose: stopWatching },
        vscode.workspace.onDidChangeWorkspaceFolders(() => {
            watch();
            mcpChanged.fire();
            void provider.load();
        }),
    );
    // 読み直すのは、開いたとき（下の load）・操作が終わったとき・フォルダを足した・外したとき・手動（更新ボタン）だけ。窓に戻ったときには読み直さない
    context.subscriptions.push(
        // 端末で動かした操作（sft <名前>）が終わったら、必ず読み直す（組織・ブランチ・変更の件数が変わるため）
        vscode.window.onDidCloseTerminal((t) => {
            if (t.name.startsWith("sft ")) void provider.load();
        }),
    );
    void provider.load();
}

export function deactivate(): void {}
