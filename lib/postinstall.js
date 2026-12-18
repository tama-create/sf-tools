// npm install -g で sft を入れたときだけ、force-* の開発用の道具を PC に入れておく（src/io/shared-tools.ts）。
// プロジェクトへの固定版のインストール・この開発リポジトリの npm ci では、何もしない。環境変数 CI が何か入っていれば（"false" でも）何もしない。
// 失敗しても、sft のインストールは成功させる（道具がなければ、sft job が入れる）。
if (process.env.npm_config_global === "true" && !process.env.CI) {
    (async () => {
        const { realToolbox } = await import("../dist/io/toolbox.js");
        const tools = await import("../dist/io/shared-tools.js");
        await tools.prepareSharedTools(realToolbox(), tools.realSharedToolsPaths());
    })().catch((e) => {
        console.warn("[sft] 開発用の道具を、先に入れておけませんでした（sft job で入れます）: " + (e?.message ?? e));
    });
}
