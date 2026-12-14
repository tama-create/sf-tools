/**
 * SwitchOrg の入力画面（VS Code の Webview）。エイリアスの入力・ログイン元のラジオボタン・「実行」「キャンセル」を 1 画面に出す。
 * 検査（validateOrgForm）に通らなければ、画面の中に赤い文で戻す。閉じる・キャンセルは undefined
 *
 * @packageDocumentation
 */
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { type OrgForm, orgFormHtml, validateOrgForm } from "./menu-model";

/** 開いている入力画面（あれば、重ねて開かず、前に出す） */
let openPanel: vscode.WebviewPanel | null = null;

/** SwitchOrg の入力画面を開き、人が「実行」を押したときの入力を返す。キャンセル・閉じたときは undefined */
export function showOrgForm(defaultAlias: string): Promise<OrgForm | undefined> {
    if (openPanel !== null) {
        openPanel.reveal();
        return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
        const panel = vscode.window.createWebviewPanel("sftoolsSwitchOrg", "SwitchOrg", vscode.ViewColumn.Active, {
            enableScripts: true,
        });
        openPanel = panel;
        let settled = false;
        const finish = (value: OrgForm | undefined) => {
            if (settled) return;
            settled = true;
            resolve(value);
            panel.dispose();
        };
        panel.webview.html = orgFormHtml(randomBytes(16).toString("hex"), panel.webview.cspSource, defaultAlias);
        panel.webview.onDidReceiveMessage((m: { type?: unknown; alias?: unknown; login?: unknown; url?: unknown }) => {
            if (m.type === "cancel") return finish(undefined);
            if (m.type !== "submit") return;
            const checked = validateOrgForm(m);
            if (checked.ok) finish(checked.form);
            else void panel.webview.postMessage({ type: "error", text: checked.error });
        });
        panel.onDidDispose(() => {
            openPanel = null;
            finish(undefined);
        });
    });
}
