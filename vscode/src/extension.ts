/**
 * sf-tools の VS Code の拡張機能（骨組み。段階 7 の最初の版）。サイドバーに、`sft menu --json` の項目を出し、押すと端末で `sft <名前>` を動かす。
 *
 * 【決まり】（doc/design/rebuild-design.md 6.5。作るときの 4 つの決まり）
 *   1. 開いただけで、プロジェクトのファイルを書き換えない（設定ファイルにも書かない）
 *   2. 組織・ブランチの表示は、古い保存の情報を使わない（この版は、表示しない）
 *   3. 利用状況を、外へ送らない（テレメトリなし）
 *   4. 部品を、勝手に入れたり更新したりしない（固定された sft がなければ、知らせるだけ）
 *   開いたとき・読み直しで動かすのは、読み取りだけの `sft menu --json` だけ。ほかの操作は、人がボタンを押したときだけ
 *
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { type MenuItem, PINNED_SFT, parseMenu, terminalCommand, visibleItems } from "./menu-model";

type Node = { kind: "item"; item: MenuItem } | { kind: "note"; text: string };

/** 固定された sft の場所（プロジェクトの最初のフォルダの中）。なければ null */
function pinnedSft(): string | null {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return null;
    const path = join(root, PINNED_SFT);
    return existsSync(path) ? path : null;
}

/** 読み取りだけの sft menu --json を、同期でなく起動して読む（画面を止めない） */
function readMenu(sft: string): Promise<{ items: MenuItem[] } | { error: string }> {
    return new Promise((resolve) => {
        execFile("node", [sft, "menu", "--json"], { timeout: 15_000 }, (err, stdout) => {
            if (err)
                resolve({
                    error: "sft menu を動かせません（node が使えるか、固定された sft が壊れていないか確かめてください）",
                });
            else resolve(parseMenu(stdout));
        });
    });
}

class MenuProvider implements vscode.TreeDataProvider<Node> {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this.changed.event;
    private nodes: Node[] = [{ kind: "note", text: "確かめています…" }];

    async load(): Promise<void> {
        const sft = pinnedSft();
        if (sft === null) {
            this.nodes = [
                {
                    kind: "note",
                    text: "固定された sft が見つかりません（sf-tools/node_modules）。端末で sft を開いて、準備してください",
                },
            ];
        } else {
            const menu = await readMenu(sft);
            this.nodes =
                "error" in menu
                    ? [{ kind: "note", text: menu.error }]
                    : visibleItems(menu.items).map((item) => ({ kind: "item", item }));
        }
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
    void provider.load();
}

export function deactivate(): void {}
