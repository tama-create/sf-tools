/**
 * sf-tools の VS Code の拡張機能（骨組み。段階 7 の最初の版）。サイドバーに、`sft menu --json` の項目を出し、押すと端末で `sft <名前>` を動かす。
 *
 * 【決まり】（doc/design/rebuild-design.md 6.5。作るときの 4 つの決まり）
 *   1. 開いただけで、プロジェクトのファイルを書き換えない（設定ファイルにも書かない）
 *   2. 組織・ブランチの表示は、古い保存の情報を使わない（読み直すたびに、今のフォルダから `sft status --json` で読む。確かめている間は「確かめています」だけを出す）
 *   3. 利用状況を、外へ送らない（テレメトリなし）
 *   4. 部品を、勝手に入れたり更新したりしない（固定された sft がなければ、知らせるだけ）
 *   開いたとき・読み直しで動かすのは、読み取りだけの `sft menu --json`・`sft status --json` だけ。ほかの操作は、人がボタンを押したときだけ
 *
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import {
    type MenuItem,
    PINNED_SFT,
    parseMenu,
    parseStatus,
    statusLines,
    terminalCommand,
    visibleItems,
} from "./menu-model";

type Node = { kind: "item"; item: MenuItem } | { kind: "note"; text: string };

/** 固定された sft の場所（プロジェクトの最初のフォルダの中）。なければ null */
function pinnedSft(): string | null {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return null;
    const path = join(root, PINNED_SFT);
    return existsSync(path) ? path : null;
}

/** 読み取りだけのサブコマンド（menu・status）を、同期でなく起動して、標準出力を返す（画面を止めない。プロジェクトのフォルダで動かす） */
function readOnly(sft: string, cwd: string, sub: "menu" | "status"): Promise<string | null> {
    return new Promise((resolve) => {
        execFile("node", [sft, sub, "--json"], { cwd, timeout: 15_000 }, (err, stdout) => resolve(err ? null : stdout));
    });
}

class MenuProvider implements vscode.TreeDataProvider<Node> {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this.changed.event;
    private nodes: Node[] = [{ kind: "note", text: "確かめています…" }];

    /** 読み直す。確かめている間は、前の値を出さない（古い情報で、組織やブランチを見せない） */
    async load(): Promise<void> {
        this.nodes = [{ kind: "note", text: "確かめています…" }];
        this.changed.fire();
        const sft = pinnedSft();
        const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (sft === null || root === undefined) {
            this.nodes = [
                {
                    kind: "note",
                    text: "固定された sft が見つかりません（sf-tools/node_modules）。端末で sft を開いて、準備してください",
                },
            ];
            this.changed.fire();
            return;
        }
        const [statusOut, menuOut] = await Promise.all([readOnly(sft, root, "status"), readOnly(sft, root, "menu")]);
        const nodes: Node[] = [];
        const status = statusOut === null ? null : parseStatus(statusOut);
        if (status === null || "error" in status)
            nodes.push({
                kind: "note",
                text: status === null ? "状況を読めません（node と sft の状態を確かめてください）" : status.error,
            });
        else for (const text of statusLines(status.status)) nodes.push({ kind: "note", text });
        const menu = menuOut === null ? null : parseMenu(menuOut);
        if (menu === null || "error" in menu)
            nodes.push({
                kind: "note",
                text: menu === null ? "項目を読めません（node と sft の状態を確かめてください）" : menu.error,
            });
        else for (const item of visibleItems(menu.items)) nodes.push({ kind: "item", item });
        this.nodes = nodes;
        this.changed.fire();
    }

    getTreeItem(node: Node): vscode.TreeItem {
        if (node.kind === "note") {
            const t = new vscode.TreeItem(node.text);
            t.iconPath = new vscode.ThemeIcon("info");
            return t;
        }
        const t = new vscode.TreeItem(node.item.label);
        t.description = node.item.description;
        t.tooltip = `sft ${node.item.name}`;
        t.iconPath = new vscode.ThemeIcon("play");
        t.command = { command: "sftools.run", title: "実行", arguments: [node.item.name] };
        return t;
    }

    getChildren(): Node[] {
        return this.nodes;
    }
}

export function activate(context: vscode.ExtensionContext): void {
    const provider = new MenuProvider();
    context.subscriptions.push(
        vscode.window.registerTreeDataProvider("sftools.menu", provider),
        vscode.commands.registerCommand("sftools.refresh", () => provider.load()),
        vscode.commands.registerCommand("sftools.run", (name: unknown) => {
            const sft = pinnedSft();
            if (sft === null || typeof name !== "string") return;
            // 確認の質問・管理者向けの警告は、sft が端末に出す（拡張機能では省かない）
            const terminal = vscode.window.createTerminal({ name: `sft ${name}` });
            terminal.show();
            terminal.sendText(terminalCommand(sft, name));
        }),
    );
    // ウィンドウに戻ったときに、読み直す（別の窓・端末で、ブランチや組織が変わっているため）
    context.subscriptions.push(
        vscode.window.onDidChangeWindowState((e) => {
            if (e.focused) void provider.load();
        }),
    );
    void provider.load();
}

export function deactivate(): void {}
