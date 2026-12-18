/**
 * wf-validate.yml・wf-release.yml・wf-metasync.yml の「接続先組織を選択」「Salesforce 組織にログイン」の手順（sft ci select-org・login）。
 * 秘密（秘密鍵・コンシューマーキー）は、環境変数でだけ受け取り、画面にもログにも出さない。
 * 秘密鍵のファイルは、本人だけが読める権限で作り、ログインの成否にかかわらず（失敗しても・例外でも）、必ず消す。
 * select-org は、結果を GITHUB_ENV に書く。終了コード: 0 = 成功／ 1 = 失敗（GITHUB_ENV がない・秘密鍵が空か base64 でない・ログインの失敗）
 *
 * @packageDocumentation
 */
import { EXIT } from "../shared/exit-codes.ts";
import { maskSecrets } from "../shared/mask.ts";
import type { Toolbox } from "../shared/toolbox.ts";

/** 秘密鍵のファイルの作成・削除（本物は src/io/key-file.ts。テストは偽物） */
export type KeyFileDeps = {
    /** 本人だけが読める場所と権限でファイルを作り、そのパスを返す */
    write: (text: string) => string;
    /** 作ったファイル（と、その入れ物）を消す。なくても、エラーにしない */
    remove: (path: string) => void;
};

/**
 * 「接続先組織を選択」: マージ先のブランチから、接続先（main → PROD・staging → STG・それ以外 → DEV）を決め、
 * SF_CONSUMER_KEY・SF_USERNAME・SF_INSTANCE_URL を GITHUB_ENV に書く。
 * 入力: BASE_REF と、段階ごとの SF_CONSUMER_KEY_<段階>・SF_USERNAME_<段階>・SF_INSTANCE_URL_<段階>
 */
export function runSelectOrg(box: Toolbox): number {
    const base = box.env("BASE_REF") ?? "";
    const [suffix, label] =
        base === "main" ? ["PROD", "main"] : base === "staging" ? ["STG", "staging"] : ["DEV", "develop"];
    const file = box.env("GITHUB_ENV");
    if (!file) {
        box.output.err("[ERROR] GITHUB_ENV がありません。GitHub Actions の上で動かしてください。");
        return EXIT.failure;
    }
    const line = (name: string): string => `${name}=${box.env(`${name}_${suffix}`) ?? ""}\n`;
    box.files.appendText(file, line("SF_CONSUMER_KEY") + line("SF_USERNAME") + line("SF_INSTANCE_URL"));
    box.output.out(`接続先: ${label} の組織`);
    return EXIT.ok;
}

/**
 * 「Salesforce 組織にログイン」: JWT Bearer Flow。入力: SF_PRIVATE_KEY（base64）・SF_CONSUMER_KEY・SF_USERNAME・SF_INSTANCE_URL・ORG_ALIAS（既定 ci-org）。
 * 秘密鍵が空・base64 でなければ、ログインを試みずに失敗にする
 */
export async function runLogin(box: Toolbox, deps: KeyFileDeps): Promise<number> {
    const encoded = (box.env("SF_PRIVATE_KEY") ?? "").trim();
    if (encoded === "") {
        box.output.err("[ERROR] SF_PRIVATE_KEY（秘密鍵）が空です。Secret の設定を確認してください。");
        return EXIT.failure;
    }
    let text: string;
    try {
        text = new TextDecoder().decode(Uint8Array.from(atob(encoded.replace(/\s+/g, "")), (c) => c.charCodeAt(0)));
    } catch {
        box.output.err("[ERROR] SF_PRIVATE_KEY が base64 ではありません。Secret の設定を確認してください。");
        return EXIT.failure;
    }
    let keyPath: string | null = null;
    try {
        keyPath = deps.write(text);
        const r = await box.run("sf", [
            "org",
            "login",
            "jwt",
            "--client-id",
            box.env("SF_CONSUMER_KEY") ?? "",
            "--jwt-key-file",
            keyPath,
            "--username",
            box.env("SF_USERNAME") ?? "",
            "--instance-url",
            box.env("SF_INSTANCE_URL") ?? "",
            "--set-default",
            "--alias",
            box.env("ORG_ALIAS") || "ci-org",
        ]);
        if (r.output !== "") box.output.out(maskSecrets(r.output));
        return r.code === 0 ? EXIT.ok : EXIT.failure;
    } catch (e) {
        box.output.err(`[ERROR] ログインを実行できません: ${maskSecrets(e instanceof Error ? e.message : String(e))}`);
        return EXIT.failure;
    } finally {
        if (keyPath !== null) deps.remove(keyPath);
    }
}
