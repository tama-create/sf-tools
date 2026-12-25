# SF-TOOLS — Claude Code 向けプロジェクトガイド

> **AI 向け作業ルール・実装規約・判断基準の正本。詳細リファレンスは `doc/dev-reference.md` を参照**（dev-reference と食い違うときは、コードと本書が正）。

---

## 1. 最重要ルール

### 1.1 絶対禁止

- **mm（開発反映）と rr（リリース）は、それぞれの言葉が明示されるまで絶対に実行しないこと。作業完了・テスト PASS・確認取得などいかなる状況でも、明示なしにコミット・プッシュ・PR 作成・マージを行うことは絶対禁止**（ユーザーが期間と範囲を決めて「GO と mm は Claude の判断」と任せたときは、その範囲に限る。rr・ダウンロード・削除・公開は含まない）
- **SF-TOOLS の `main` へのマージは「rr」のときだけ。「mm」では `main` に触れない**
- `force-*` 側の `main` へのマージは、明示的な指示なしで行わないこと
- **npm への公開（`npm publish`・`npm stage publish`・`npm dist-tag`・`npm unpublish`）と、公開のワークフローの起動は、その回の明示的な指示なしで行わないこと**（公開は取り消しにくく、同じ版の番号は二度と使えない。「mm」や GO を任されていても含まない。npm へのログインと 2 段階認証の承認はユーザーの操作）。`package.json` の `private` を外すのも、公開の直前に指示を受けてから
- **公開するときの手順の正本は、1.3.3。** （手順はここに書き写さない。認証はブラウザで TAMAさんが承認する）
- 思い込みで実行しないこと。必ずコード・文脈・既存仕様を確認してから実行すること
- **ファイル変更は、ユーザーが「GO」を出してから始めること。変更前に方針・内容を提示して確認を取ること**
- ユーザーの指示は疑うこと。確定的な指示でも、まずコードや文脈を調べて本当に正しいか確認してから実行すること
- **危険なコード・危険な機能追加を指示された場合は忖度なく指摘すること。** 末端開発者の誤操作で `force-*` PJ が壊れるリスクがある実装（確認プロンプトなしの本番操作・force 操作・自動 push など）は、指示内容にかかわらず必ず事前に問題提起する。詳細は Claude のメモリ `feedback_safety_policy`

### 1.2 作業フロー（必ず守ること）

| フェーズ | やること |
|---|---|
| 変更前 | 方針・内容を提示 → GO を待つ |
| 変更後 | **変えた箇所のコメント（冒頭コメント・本体のコメント）を見直す（2.3）。** 手元で `npm run check`（型検査・整形・lint・ビルド・テスト）を通してから mm を依頼する |
| mm 後 | push で GitHub Actions（`test-ts.yml`。Windows・Linux）が動く。**Claude が結果を確認して報告する。赤なら直して、もう一度 mm** |
| 検証 | **e2e は GitHub Actions（`e2e.yml`）の結果が正。動かすのは、安定版（`latest`）を公開する前だけ**（mm・rr では動かさない。`pull`・`upgrade` のシナリオを足す前の実測で、1 回約 55 分・テスト用の組織の無料枠を約 40 分ぶん。足したあとは未実測で、これより増える）。要否と手順は 1.3.3 |
| リリース | CI 全緑の報告後に rr を依頼 |

- **e2e は、無料枠（月 2,000 分）を使うので、安定版を公開する前に、公開する中身の試験版で 1 回だけ動かす（例外: `e2e.yml` の月 1 回の定期の実行）。失敗したら、全部を動かし直さず、失敗した場面だけを `scenario.ts` で確かめる。動かす前に、e2e の部品の検査（実物の雛形・設定を読むもの）を、手元の単体テストで済ませる。Actions の e2e と実機の通しを重ねて動かさない**（方針の詳細: `doc/final-test-plan.md` 2.3）
- **手元の検査の PASS なしの mm 依頼は禁止。CI が赤のまま、PR・rr を進めない。**
- **rr の前の条件**: CI が緑（`development` の最新のコミット）で、**同じコミットの `npm run check` が、オーナーの Mac で通っている**（1.3.2）。**e2e は要らない**（安定版を公開する前に動かす。1.3.3）。変更に e2e の確認が足りないときは、e2e のほうを広げる（手動の検証をユーザーに頼まない）
- **レビューは、全指摘に「修正した」か「修正しない理由の申告」を行い、レビュアー（独立したエージェントかユーザー）が承認して、はじめて「通った」とする。さらに、直したものを同じレビュアーに再レビューしてもらい、新しい指摘が出たら直してまた再レビューする、を、実害のある指摘が 0 になるまで繰り返す（絶対のルール。途中で止めない）**
  - **実害** = 実際の利用で、利用者や次の開発者が困る・誤るもの。それ以外（起きにくい競合・細かいテスト不足・言い回し）は数えず、「参考」にするか、残る危険として仕様書に書く。この数え方は、最初の依頼で指定する
- **無言の時間を作らない（止まって見えるのはサボりとみなす）。** 開始時・調査や待ちに入る前に、今していること・待っていること・次にすることを 1〜2 行で書く。30 秒以上の処理はターミナルのタブでログの流れを見せる。返答の最後に「いま動かしているもの／何も動かしていない」と、次にすること（推奨）を書く。判断を求めているときは「指示待ち」とはっきり書き、完了したらすぐ結果を伝える

### 1.3 mm / rr 実行手順

> **gh のアカウント**: push・PR・マージは、SF-TOOLS のオーナーの認証で自動で行う（利用者に切り替えを頼まない）。gh のアクティブなアカウントは書き換えず、コマンドごとにトークンを指定する（`GH_TOKEN="$(gh auth token --user <オーナー>)"`、push は `http.extraheader`）。e2e の実機の実行は、テスト用の gh ユーザーのトークンを使う（`doc/dev-guide.md` 4.6）。

#### 1.3.1 mm（開発反映）

```bash
git checkout development
git add <対象ファイル>
git commit -m "..."
git push origin development
```

#### 1.3.2 rr（リリース）

前提: `development` が mm 済み（未コミットの変更なし）で CI が全緑。

```bash
git checkout development
git fetch origin                                  # origin/development・origin/main が手元より進んでいないか
gh pr create --base main
gh pr checks <PR番号> --watch                      # 必須チェックの完了を待つ
gh pr merge <PR番号> --merge                      # --delete-branch は付けない
git checkout development && git pull origin main
```

- PR の CI が全緑（`mergeStateStatus` が `CLEAN`）なら、確認を待たずにマージし、すぐ「rr 完了」と報告する。赤・`BLOCKED` はマージしない
- **macOS の検査は、GitHub では止まらないので、マージの前に必ず行う**: オーナーの Mac で、マージするコミットの `npm run check` を通す（SSH でつなぐ。つなぎ方は Claude のメモリ）。Mac を使えないときは、`gh workflow run test-ts.yml --ref development` で 3 つの OS を動かし、macOS の成功を確かめる。どちらも通らなければ、マージしない
- `main` の Ruleset `protect-main` の必須チェックは、`TypeScript（ubuntu-latest）`・`TypeScript（windows-latest）`。ジョブ名（`test-ts.yml` の `check`）を変えるときは、Ruleset も合わせる（GitHub の設定の変更なので、変える前にユーザーに確認する）

#### 1.3.3 公開（npm）

rr（`main` へのマージ）では公開されない。**公開は、TAMAさんが「リリースして」と指示した回だけ、Claude が Git Bash から `npm publish` して行う**（TAMAさんは、コマンドを打たない。ブラウザで、npm の承認を 1 回行うだけ）。

「リリースして」と言われたら、次の順に進める（どれかが満たされなければ、止めて理由を報告する）:

1. 公開する版の番号を決める（TAMAさんが言った版。言われなければ、`npm view @tama-create/sf-tools dist-tags` を見て、次の番号を提案し、確認を取る。**同じ版の番号は、二度と使えない**）
2. **安定版（印なし。`latest`）の前提**: rr 済み（`development` の内容が `origin/main` に入っている）・`main` の最新のコミットの CI（`test-ts.yml`）が緑・下の 3 の e2e。**試験版（印あり。`next`）**は、`development` のコミットでもよく、e2e は要らない。`main`（安定版）か `development`（試験版）の最新を取り込み、作業ツリーに未コミットの変更がないことを確かめる
3. **安定版の e2e**（試験版の公開では動かさない）。`gitHead` は、公開した版の元のコミット（`npm view @tama-create/sf-tools@<版> gitHead`）。**`latest` の 1.4.2 は `gitHead` がない**（別の作業ツリー（worktree）から公開したため）。元のコミットは `8cc0ce5`。worktree は `.git` がファイルなので、npm が `gitHead` を記録しない。公開は、本体の作業ツリーから行う
    1. 要否: `node tools/needs-e2e.ts <latest の gitHead> origin/main`。1（前の安定版から、対象のパスの変更なし）なら不要。対象のパスの定義の正本は `tools/needs-e2e.ts`
    2. 試す版: `node tools/needs-e2e.ts <next の gitHead> origin/main` が 1（出るファイルが `tests/e2e/`・`e2e.yml` だけの 0 も可）なら、今の `next`。それ以外は、`main` から試験版を公開する（番号は、安定版の番号と一緒に確認を取る）
    3. `gh workflow run e2e.yml --ref main -f sft_version=<試す版の番号>` を動かし、`gh run watch <実行ID> --exit-status` で待つ。**版は番号で指定する**（実行の名前が `e2e <版>` になり、何を試したかが残る）
    4. 公開してよいのは、名前が `e2e <その版>` の成功した実行があり、`node tools/needs-e2e.ts <その実行の headSha> origin/main` が 1 のとき。赤なら、直して mm・rr からやり直す
4. 作業ツリーだけで `package.json` の `version`（公開する版）と `private`（false）を書き換える（コミットしない）。**Git Bash から** `npm publish --tag <next または latest>`（`publishConfig.tag` の既定は `next` なので、安定版は `--tag latest` を明示する。PowerShell だと PATH に `sh` がなく、公開前の検査が落ちる）。ターミナルのタブに流し、検査（約 15 分）のあと、npm の承認の画面（ブラウザ）が出たら、TAMAさんに知らせる
5. 公開後、`.tgz` が 200 になり `npm view @tama-create/sf-tools dist-tags` が変わるのを待ち、`package.json` を元に戻し（`git checkout package.json`）、結果を報告する

- 印のある版（`1.4.0-dev.20`）は `next`、印のない版（`1.4.0`）は `latest`。**`latest` に載るのは、安定版の正式公開だけ**（使う人が増える。慎重に）
- npm にログインしていないと、公開は 404（`PUT` の `E404`）で失敗する。その場合は `npm login --auth-type=web` を、ターミナルのタブで始め、TAMAさんにブラウザでの承認を頼む。**ログインは `npm whoami` の監視で自動で検知し、確認を待たずに公開をやり直す**（TAMAさんに「ログインした」と言わせない）
- 公開に失敗したときは、原因を直す。npm に載っていない版の番号は、使い直せる（`npm view` で確かめてから）
- VS Code の拡張機能の配布は、別（`.vsix`・Marketplace）
- **`.github/workflows/publish.yml`（版のタグで公開する仕組み）は、今は使わない**。npm の Trusted Publisher の登録に、物理のセキュリティキーが要る（TAMAさんは持っていない）。キーかパスキーを npm に登録できたら、`npm trust github @tama-create/sf-tools --file publish.yml --repo tama-create/sf-tools --env npm-publish`（登録のとき、`npm publish` の許可が要る）で登録して、タグで公開できる（タグを打つ = 公開のワークフローの起動。1.1）。それまでタグ `v*` は打たない（打つと、失敗するだけ）

### 1.4 メモリ・ドキュメント管理

- 「記憶して」と言われたら、`memory/` と `CLAUDE.md` の両方に保存する
- 「ドキュメントを最新化して」と言われたら、リポジトリの `*.md` と文書サイト（`site/`）を更新する
- **説明の正本は、このリポジトリ。説明を変えたら、配っている所すべてを、同じ作業の中で合わせる**（頼まれるのを待たない）: `README.md`（npm のページ）・`package.json` の説明・`site/`・`vscode/README.md` と `vscode/package.json` の説明（Marketplace）・GitHub のリポジトリの説明とトピック・`.github/ISSUE_TEMPLATE/`・`SECURITY.md`・`templates/` の文書・ブログ。npm と Marketplace は、新しい版を公開するまで変わらない
- `*.md` の見出しには項目番号を付ける（`1`・`1.1`・`1.1.1`。階層と番号の深さを合わせ、連番）。`site/` の HTML の見出しの番号は `assets/site.js` が自動で付けるので手で書かない
- 対話・解説・要約はすべて日本語
- `CLAUDE.md` を更新するときは、重複・番号ずれを見直して軽く保つ

### 1.5 Git worktree を使うとき

- `rr` で `main` にマージされた worktree は役目を終えている。**古い worktree のファイルを本体へコピー・参照しない**
- 並行して作業している可能性があるときは、書き込み前に `git fetch` して、`origin` が手元より進んでいないか確認する

### 1.6 ドキュメントの役割分担

| ファイル | 役割 |
|---|---|
| `CLAUDE.md` | AI 向けのルール・判断基準。**軽く保ち**、詳細は dev-reference へ |
| `doc/dev-reference.md` | AI 向けの実装の地図と検証の記録 |
| `doc/dev-guide.md` | 開発の手順（手元の確認・e2e） |
| `doc/reference/commands.md` | コマンドの一覧（道具が生成。手で直さない） |
| `SECURITY.md`・`vscode/README.md`・`templates/` の文書 | セキュリティの連絡先・拡張機能の説明・force-* に置く雛形 |
| `README.md` | 人間向けの入口（短く） |
| `site/` | 人間向けの詳細（使い方・管理者・リファレンス） |
| `doc/doc-style.md` | 文書の 3 階層の決まり（コードの冒頭コメント → 技術者向け → 一般向け。情報は上から下へ） |
| `doc/ai-dev-loop.md` | force-* で開発を手伝う AI 向けの手順書 |
| `doc/design/` | 設計書（作った時点の考え方と理由。実際の仕様の正本は `src/` の冒頭コメント。一方通行・段階の増減・AI 操作などの設計） |
| `doc/final-test-plan.md` | 公開前の最終テストの計画（順序・許可が要る手順・macOS の確認） |

### 1.7 Mac と Windows を切り替えて開発する

| 合図 | やること |
|---|---|
| 「作業開始」 | ブランチと未コミットを確認して `git fetch`。`development` で未コミットがなく早送りできるときだけ `git pull --ff-only origin development`（合図はこの取り込みの指示を含む）。できなければ上書き・退避・破棄をせず報告して指示を待つ。直近の変更と残りの作業を報告する |
| 「作業終了」 | 未コミット・未プッシュ・CI の結果を確認し、引き継ぎ（済み・残り・注意）を報告する。mm / rr は指示がなければ実行しない |

- 引き継ぐ内容はコミットか `doc/` に残す（会話・メモリ・未コミットは、もう一方の PC に届かない）。同じ変更を 2 台で同時に進めない
- force-* の対象は Windows（Git Bash）と macOS（WSL は対象外）

---

## 2. コーディング規約（TypeScript）

### 2.1 構成と境界（`tests/ts/boundary.test.ts` が検査）

- `src/commands/`（引数の解釈と部品の組み立て）→ `src/core/`（判断の本体）→ `src/io/`（外との出入り）。`src/ui/` は端末の入力
- `src/core/` は用途ごとのフォルダに分け、**層の順に、上から下へだけ読む**: `shared/`（共通の部品・基礎: 段階・組織・origin など）＜ `log/`（ログ）＜ `project/`（プロジェクトの作成・状態・管理者向け）＜ `daily/`（毎日のコマンド・metasync・変更セット・一方通行の判定）＜ `ci/`（GitHub Actions の手順）。下の層が上の層を読むと、`boundary.test.ts` が落ちる。`tests/ts/` も同じ分け方（単体テストのうち core に対応するもの）
- **`src/core/` は `src/core/` の中だけを読み込む。**外部との出入りは `Toolbox` などの引数で受け取る（テストで偽物にする）
- **`child_process` を読み込むのは `src/io/` だけ。同期の起動（`execSync` など）は使わない**（Ctrl+C やキーの読み取りを止めないため。`vscode/` の拡張機能は別のパッケージなので、この決まりの対象外）
- `lib/`（子プロセス用の CommonJS）と `tools/`（開発の道具）は、上の境界と非同期の決まりの対象外
- `fs.cpSync` は使わない（Windows の日本語のパスで黙ってコピーしないことがある）
- 雛形・本体に `npx sft` を書かない（npm の `sft` は別人のパッケージ）
- Node 24 が型を取り除いて `.ts` を直接動かせる書き方だけを使う（`erasableSyntaxOnly`: enum・namespace・パラメータプロパティを使わない）。実行時の追加パッケージは増やさない
- `lib/*.js`（`apexlog.js`・`metasync.js`・`typecheck.js`）は CommonJS の子プロセス用。`lib/package.json` を消さない

### 2.2 基本

- **整形は Prettier が正本**（4 スペース・行幅 120・ダブルクォート。`.prettierrc.json`）。`npm run format:check` が `npm run check` に入る。Biome は lint だけ（整形は止めてある）。VS Code は `.vscode/settings.json` で、保存時に Prettier が動く（拡張 `esbenp.prettier-vscode`）。Prettier が変える書き方（独自の整列・折り返し）は書かない
- **コミット前の自動整形**: 初回に `npm run hooks:install`（`.githooks/pre-commit`。コミットする `.ts`・`.js` を Prettier で整えて、コミットに含める。一部だけステージしたファイルは止める）

- すべてのテキストは UTF-8 / LF（Windows で新規ファイルを作ったら改行を確認する）
- **クロスプラットフォーム**: Windows（`.cmd` の起動・パスの区切り・長いパス・EPERM）と macOS / Linux で同じように動くこと。CI（Windows・Linux）と、`main` へ反映する前の Mac の検査が確認する
- 終了コードは `src/core/shared/exit-codes.ts`（例: 20 = AI 操作の確認待ち）。致命的なエラーのメッセージには、復旧の案内を含めない（2 次災害を防ぐ）
- **秘密（Token・認証 URL・秘密鍵）は、画面・ログ・例外の文に出さない**（`src/core/shared/mask.ts` を通す）。秘密の入力は `*` 表示（`src/ui/`）
- 一時ファイル・フォルダは、`finally` で確実に消す（Windows の EPERM は `src/io/temp-dir.ts` の仕組みを使う）

### 2.3 冒頭コメント（仕様の正本）とコメント

- **各ファイル先頭の TSDoc の冒頭コメント（`/** ... @packageDocumentation */`）が仕様の正本。**変えたら必ず連動して直す。技術者向け・一般向けの文書は、ここを読んで書く。書式は標準の TSDoc に従い（`doc/doc-style.md` 3 章。`@` は `\@` に退避、export したものには `/** */` の説明を付ける）、`tests/ts/tsdoc.test.ts` が検査する。`npm run docs:api` で、TypeDoc が API リファレンスを作る
- コードを変えたら、冒頭コメント・変えた関数の説明・近くの「なぜ」のコメントを読み直し、mm 依頼の報告に「コメントの見直し済み」と書く
- コマンドの定義（`Command` の名前・説明・オプション・終了コード）や `exit-codes.ts` を変えたら、`node tools/docs-gen.ts --update` で生成物（`doc/reference/commands.md` と文書の中の `gen:` の枠）を書き直す（古いとテストが落ちる）。冒頭コメントが変わると文書の印が合わなくなる。`node tools/docs-stamp.ts --check`・`--diff <文書>`・`--update <文書> [<コード>]`（`--update` は、文書を読み直して直してから。読んでいない文書の印は更新しない）

### 2.4 安全ガード（管理者向けの操作）

- **管理者向けのコマンドは、冒頭に警告（赤い枠。`src/core/shared/admin-warning.ts` だけを使う）を表示し、確認（Y/N/q）を取ってから進む。警告だけで流さない**。診断や調査をしてから変更するコマンドは、調べるより先に `src/core/project/admin-gate.ts`（警告 → gh の認証ユーザーが管理者か → 続けるか）を通す。`GITHUB_ACTIONS=true` で省く処理を足すときは慎重に（`sft project`・`sft project update-workflows` は省かない／`sft admin test-types` は Actions では拒否する。表は `site/reference/commands.html`）
- 削除・書き込みは、名前の形式とオーナーの一致を確かめたものだけ。**安全ガードを緩めない**（`sft admin test-types` の `SfToolsE2eMin` の制限、e2e の `isTarget*`）
- 本番や共有の段階（予約名）への、ローカルからの強制操作は拒否する

---

## 3. テスト規約

```bash
npm test                          # 全テスト（tests/ts。外は偽物）
node --test tests/ts/<名前>.test.ts
npm run lint                      # biome（CI は --error-on-warnings）
npm run format                    # 整形（Prettier。.prettierrc.json が正本）。手で直したあとは VS Code の保存時の整形（Prettier 拡張）でよい
npx tsc -p tsconfig.json
node tests/e2e/run.ts             # 実環境の通し検証（通常のテストには含まれない。安定版の公開の前は Actions の e2e.yml）
node tests/e2e/scenario.ts --list # 残したリポジトリに、シナリオを名前で選んで実行
```

- 既存のロジックを変えるときは、変更前後の動作の差をコメントかコミットメッセージに書く。新しい機能にはテストを足す
- 外部の操作は偽物（`tests/ts/fake-toolbox.ts`）で確かめる。実機で分かる欠陥があるので、リリース・削除の流れは e2e でも確かめる
- `npm pack` の中身は `tests/ts/pack-files.txt` と完全一致させる
- e2e は実際の GitHub / Salesforce にテスト用のものを作って削除する。**削除の安全ガードを緩めない**

---

## 4. プロジェクト概要

Salesforce 開発の環境構築と日々の作業を自動化する CLI `sft`（`@tama-create/sf-tools`）。各 `force-*` が `sf-tools/package.json` で版を固定し、`bin/sft.js` から呼ぶ。GitHub Actions も同じ版を `npm ci` で使う。

| パス | 役割 |
|---|---|
| `bin/sft.js` | 入口（固定された版への引き継ぎも） |
| `src/` | 本体（`commands/`・`core/`・`io/`・`ui/`） |
| `lib/*.js` | 子プロセスで動かす部品 |
| `config/` | 能力表・変更セットの種類・metasync の検知・`install/`（force-* に置く雛形の部品） |
| `templates/` | force-* にそのまま置く雛形（ワークフロー 4 本・設定。npm が `.gitignore` を包まないため `gitignore.template`） |
| `tests/ts/` | 単体テスト（偽物） |
| `tests/e2e/` | 実環境の通し検証（`run.ts`・`scenario.ts`・`ci-*.ts`） |
| `tools/` | 開発の道具（`needs-e2e.ts`・`docs-stamp.ts`） |
| `doc/`・`site/` | 設計書・利用者向け文書 |

- 作業は `development`、`main` へは PR 経由（`mm` は `development` まで、`rr` が配布）
- `main` は Ruleset `protect-main`（削除禁止・強制プッシュ禁止・PR 必須・必須チェック）。**SF-TOOLS は公開リポジトリ**
- 動作環境の「検証済み」は、実際に動かした環境だけを書く（未検証は「未検証」）
