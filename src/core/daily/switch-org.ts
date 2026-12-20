/**
 * sft switch-org: 接続する組織を切り替える。
 * 手元の接続設定（.sf/config.json・.sfdx/sfdx-config.json）を退避してから消し、ログインからやり直させる（deps.relogin）。
 * やり直しが失敗し、新しい設定が書かれていなければ、退避した元の設定を戻す（設定がないまま終わらないため。新しい設定が書かれていれば戻さない）。
 * 本番の組織には、つながない（loginOrg が断る。その場合も、元の設定を戻す）。ログインのやり直しの本体は、sft の起動の準備と同じ loginOrg（src/core/daily/start.ts。エイリアスの入力から）
 *
 * @packageDocumentation
 */
import type { Toolbox } from "../shared/toolbox.ts";

/** 組織の切り替えが使う部品（ログインからのやり直し） */
export type SwitchOrgDeps = {
    /** ログインからやり直す（接続済みでも、エイリアスの入力から）。戻り値は終了コード。動かせなければ null */
    relogin: (args: readonly string[]) => Promise<number | null>;
    /** 今いるフォルダの名前（force-* でなければ止める） */
    folderName: string;
};

const CONFIGS = [".sf/config.json", ".sfdx/sfdx-config.json"] as const;

/** sft switch-org の本体。接続設定を退避して消し、ログインからやり直す。失敗したら元に戻す。終了コードを返す */
export async function runSwitchOrg(args: readonly string[], box: Toolbox, deps: SwitchOrgDeps): Promise<number> {
    const rest = args.filter((a) => a !== "-v" && a !== "--verbose");
    if (rest.length > 0) {
        box.output.err(`[ERROR] 不明なオプションです: ${rest[0]}`);
        return 1;
    }
    if (!deps.folderName.startsWith("force-")) {
        box.output.err(`[ERROR] force-* フォルダで実行してください（今いるフォルダ: ${deps.folderName}）。`);
        return 1;
    }
    const { files } = box;
    // 退避（メモリに読む）。読めなければ、何も消さずに中断する（戻せなくなるため）
    const saved = new Map<string, string>();
    for (const path of CONFIGS) {
        if (!files.exists(path)) continue;
        try {
            saved.set(path, files.readText(path));
        } catch {
            box.output.err(`[ERROR] 接続設定（${path}）を退避できません。`);
            return 1;
        }
    }
    box.output.out("[INFO] 現在のローカル接続設定をクリアしています...");
    for (const path of CONFIGS) files.removeFile(path);
    const code = (await deps.relogin(args)) ?? 1;
    if (code !== 0) {
        let restored = false;
        for (const [path, text] of saved) {
            if (files.exists(path)) continue; // 新しい設定が書かれていれば、そのまま
            try {
                files.makeDir(path.slice(0, path.lastIndexOf("/")));
                files.writeText(path, text);
                restored = true;
            } catch {
                box.output.err(`[WARNING] 元の接続設定（${path}）を戻せませんでした。`);
            }
        }
        if (restored) {
            box.output.err(
                "[WARNING] ログインのやり直しが失敗したため、元の接続設定（.sf/config.json・.sfdx/sfdx-config.json）を戻しました。",
            );
        }
    }
    return code;
}
