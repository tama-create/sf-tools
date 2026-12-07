# sf-tools — Claude Code 向けプロジェクトガイド

> **AI 向け作業ルール・実装規約・判断基準の正本。詳細リファレンスは `doc/dev-reference.md` を参照。**

> ⚠️ **2026-12-07 から、シェル版は削除した（段階 6 の G）。この下の、シェルのコマンド・ファイル・テスト（`*.sh`・`run_tests.sh`・`shellcheck`・`run` ラッパー・Bash 3.2 の規約など）の記述は、H で書き直すまで無効。**
> **今の手順**: 変更後の手元の検査は `npx tsc -p tsconfig.json`・`npm run lint`・`npm test`（全件。CI は `test-ts.yml`）。e2e の要否は `node tools/needs-e2e.ts`、実行は Actions の `e2e.yml`。実機の e2e は `node tests/e2e/run.ts`（`doc/stage6-plan.md` 4.1）。安全の考え方（確認の手順・削除の安全ガード・秘密を出さない・mm / rr の指示の扱い）は、そのまま有効。

---

## 1. 最重要ルール

### 1.1 絶対禁止

- **mm（開発反映）と rr（リリース）は、それぞれの言葉が明示されるまで絶対に実行しないこと。作業完了・テストPASS・確認取得などいかなる状況でも、明示なしにコミット・プッシュ・PR作成・マージを行うことは絶対禁止**
- **sf-tools の `main` へのマージは「rr」のときだけ。「mm」では `main` に触れない。** `main` へのマージは全ユーザーへの配布と同義（各 `~/sf-tools` の `git pull` で届く）
- `force-*` 側の `main` へのマージは、明示的な指示なしで行わないこと
- **npm への公開（`npm publish`・`npm stage publish`・`npm dist-tag`・`npm unpublish`）と、公開のワークフローの起動は、その回の明示的な指示なしで行わないこと**（公開は取り消しにくく、同じ版の番号は二度と使えない。「mm」や GO を任されていても、含まない。npm へのログインと 2 段階認証の承認は、ユーザーの操作）。TypeScript 版を公開できるようにする `package.json` の `private` を外すのも、公開の直前に、指示を受けてから
- 思い込みで実行しないこと。必ずコード・文脈・既存仕様を確認してから実行すること
- **ファイル変更は、ユーザーが「GO」を出してから始めること。変更前に方針・内容を提示して確認を取ること**
- ユーザーの指示は疑うこと。確定的な指示でも、まずコードや文脈を調べて本当に正しいか確認してから実行すること
- **危険なコード・危険な機能追加を指示された場合は忖度なく指摘すること。** 末端開発者の誤操作で `force-*` PJ が壊れるリスクがある実装（確認プロンプトなしの本番操作・force操作・自動push等）は、指示内容にかかわらず必ず事前に問題提起すること。詳細は Claude のメモリ `feedback_safety_policy`（リポジトリ外）を参照

### 1.2 作業フロー（必ず守ること）

| フェーズ | やること |
|---|---|
| 変更前 | 方針・内容を提示 → GO を待つ |
| 変更中 | `run` ラッパー必須・日本語コメント・UTF-8/LF 維持 |
| 変更後 | **変えた箇所のコメント（冒頭コメント・コード本体の中のコメント）を見直す（2.5）。** 手元は、**変えたものに合わせて**: シェルのファイル（`bin/`・`lib/`・`phases/`・`hooks/`・`tests/*.sh` など）を変えたときは `bash tests/run_tests.sh --changed`、**TypeScript だけの変更**（`src/`・`tests/ts/`・`tests/e2e/*.ts`・`doc/`）は `npx tsc -p tsconfig.json`・`npm run lint`・`npm test`（文書を触ったときは `bash tests/run_tests.sh test_docs.sh` も）だけ → PASS したら mm を依頼。**全件は手元で回さない（CI が正）** |
| mm 後 | push で、GitHub Actions が全件（Windows・macOS・Linux）と shellcheck を自動で動かす。**Claude が結果を確認して報告する。赤なら直して、もう一度 mm を依頼する**（目安 約 11 分。実績 7〜20 分。ランナーの空き待ちで延びる） |
| 検証 | **e2e は GitHub Actions（`e2e.yml`）の結果が正。mm では動かさない**（1 回で、テスト用の組織の無料枠を約 40 分ぶん使うため）。**rr の最初の手順として、Claude が `development` に対して手動で動かす**（e2e の対象のパスが `main` との差分にあるときだけ。判定は `bash tests/e2e/needs-e2e.sh`。1.3.2）。目安: Windows の全部 25〜50 分 → macOS のクライアント側 5〜6 分。**Claude が結果を確認して報告する。手元では動かさない**（同じ 3 つの組織を取り合う。確認の内容は `doc/dev-reference.md` 9.6）。重い変更（リリース・削除の流れ・sf-project）を、rr の前に早めに確かめたいときも、同じ手動の実行を使う。ユーザーに手動の確認を頼むのは、e2e で見えないことだけ |
| リリース | CI 全緑の報告後に rr を依頼。rr の中で、必要なら e2e を動かし、緑を確認してから、PR・マージに進む（1.3.2） |

> **mm の前に、上の「変更後」の手元のテスト（シェルを変えたなら `--changed`、TypeScript だけなら型検査・lint・`npm test`）の PASS は必須。PASS 確認なしの mm 依頼は禁止。TypeScript だけの変更で、シェルのテストは流さない（シェルのコードは変わらず、CI が全件を動かすため。2026-12-07 決定）。全件は、mm 後の CI の結果が正（手元の Windows は遅く、全件は 2 時間以上かかることもある。手元で全件が必要なときだけ、WSL で `run_tests.sh`）。CI が赤のまま、PR・rr を進めない。**
> **レビュー（`/code-review` など）は、全指摘に「修正した」か「修正しない理由の申告」を行い、レビュアー（独立したエージェントかユーザー）が承認して、はじめて「通った」とする。自分の判断だけで見送って、通ったことにしない（無承認での「レビュー OK」の報告は禁止）。**
> **rr の前に、CI の全件が緑（`development` の最新のコミットで）が必須。さらに、`main` との差分に **e2e の対象のパス**が含まれるとき（`bash tests/e2e/needs-e2e.sh` の戻り値が 0）は、e2e（Actions の `e2e.yml`）が、その対象のパスを最後に変えたコミット（`bash tests/e2e/needs-e2e.sh --last-change`）以降で成功していることも必須**（成功がなければ、rr の最初の手順として、Claude が動かす。1.3.2）。**対象のパスの定義の正本は `tests/e2e/needs-e2e.sh`**（配布物の `bin/` `lib/` `phases/` `hooks/` `templates/` `config/` と、e2e 自体の `tests/e2e/` `e2e.yml` のうち、リリース・削除に関係しない 6 ファイル `bin/sf-metasync.sh` `bin/sf-update-cli.sh` `lib/metasync.js` `config/metasync-detect.txt` `config/metasync-fingerprint.txt` `config/metasync-extra.txt` と、sf-metasync.sh の部品のフォルダ `phases/metasync` を除いたもの。詳細は `doc/dev-reference.md` 9.3）。戻り値が 1（`tests/`（e2e 以外）`doc/` `.github/workflows/test.yml` や、上の 6 ファイルなどだけの変更）なら、e2e は不要。**e2e は、1 回で、Actions の無料枠（テスト用の組織の月 2,000 分）を約 40 分ぶん使う。mm では動かさず、rr の前の 1 回にする。リリース・削除に関係する変更は、まとめて 1 回の rr にする。** CI が赤のままの rr 依頼・e2e が赤の rr は、進めない（直して、もう一度 mm → rr）。
> **変更に e2e の確認が足りないときは、e2e のほうを広げる**（手動の検証を、ユーザーに頼まない）。
> **無言の時間を作らない（止まって見えるのは、サボりとみなす）。** ユーザーの画面には、ツールの中身も裏の処理も見えない。作業の開始時・調査や待ちに入る前に、今していること・待っていること・次にすることを 1〜2 行で書く。30 秒以上の処理は、ターミナルのタブでログの流れを見せ、途中経過をこまめに伝える。判断を求めているときは「指示待ち」とはっきり書き、完了したらすぐ結果を伝える（先に状況を聞かれたら失敗）。

### 1.3 mm / rr 実行手順

> **gh のアカウント**: push・PR・マージは、sf-tools のオーナーの認証で、**自動で**行う（利用者に、切り替えを頼まない）。gh のアクティブなアカウントは、書き換えず、コマンドごとに、トークンを指定する（`GH_TOKEN="$(gh auth token --user <オーナー>)"`、push は `http.extraheader`）。

#### 1.3.1 mm（開発反映）

「mm」と明示された場合のみ、以下の手順を一括実行すること。**`main` には触れない。**

```bash
git checkout development                 # development ブランチに移動
git add <対象ファイル>
git commit -m "..."
git push origin development
```

#### 1.3.2 rr（リリース）

「rr」と明示された場合のみ、以下の手順を一括実行すること。前提: `development` が mm 済み（未コミットの変更なし）で、CI が全緑であること（1.2）。e2e が必要で、まだ成功していなければ、手順の中で動かす（「rr」の指示に含まれる。約 40 分。待つ間は、ターミナルのタブでログの流れを見せ、途中経過を伝える）。

```bash
git checkout development
git fetch origin                         # origin/development・origin/main が手元より進んでいないか確認
bash tests/e2e/needs-e2e.sh              # 戻り値 0 = e2e が必要（変わった対象のファイルを表示）/ 1 = 不要（そのまま PR へ）
# 必要なとき: 成功済みか確認する。`--last-change` の SHA 以降の実行が success なら、動かし直さない（下の注）
#   last=$(bash tests/e2e/needs-e2e.sh --last-change)
#   GH_TOKEN="$(gh auth token --user <オーナー>)" gh run list --workflow e2e.yml --branch development --status success --json headSha --jq '.[].headSha'
#   各 SHA について git merge-base --is-ancestor "$last" <SHA>（戻り値 0 なら、成功済み）
# 成功済みでなければ、e2e を動かして、完了を待つ（約 40 分。赤なら、ここで中止）
GH_TOKEN="$(gh auth token --user <オーナー>)" gh workflow run e2e.yml --ref development
GH_TOKEN="$(gh auth token --user <オーナー>)" gh run list --workflow e2e.yml --branch development --event workflow_dispatch --limit 1 --json databaseId --jq '.[0].databaseId'   # 起動した実行の ID
GH_TOKEN="$(gh auth token --user <オーナー>)" gh run watch <実行ID> --exit-status
gh pr create --base main
gh pr checks <PR番号> --watch             # PR の CI（必須チェック 11 個）の完了を待つ。Ruleset が、緑になるまで、マージを止める
gh pr merge <PR番号> --merge             # --delete-branch は付けない
git checkout development                 # マージ後も development に戻る
git pull origin main                     # main の最新を取り込む
```

> 注: e2e の実行は、`--ref` で指定した `development` の先頭のコミットで動く。起動したあとに `development` へ push しても、その実行は、起動時のコミットのまま（対象のパスを変えていなければ、成功は有効）。e2e が赤のときは、PR を作らず、原因を調べて報告する（再実行は、枠を使うため、原因を直してから）。
>
> **PR の CI が全緑（必須チェックがすべて成功・`mergeStateStatus` が `CLEAN`）になったら、確認を待たず、そのままマージする**（「rr」の指示に含まれる。「マージしますか」と聞かない）。マージ・`development` への復帰・`main` の取り込みまで終えたら、すぐ「rr 完了」と報告する（先に状況を聞かれたら失敗。1.2）。CI が赤・`BLOCKED` のままなら、マージしない。

### 1.4 メモリ・ドキュメント管理

- 「記憶して」と言われた場合は、`memory/` と `CLAUDE.md` の両方に保存すること
- 「ドキュメントを最新化して」と言われた場合は、リポジトリ内のすべての `*.md` と、文書サイト（`site/`）をアップデートすること
- `*.md` ファイルには必ず項目番号を付けること（大項目 `1`、中項目 `1.1`、小項目 `1.1.1`。見出しの階層と番号の深さを合わせ、連番にする。`tests/test_docs.sh` が確認する）。HTML の文書サイト `site/` は、見出しの番号を `assets/site.js` が自動で付けるので、**手で書かない**（階層は飛ばさない。`tests/test_site.sh` が確認する）
- 対話・解説・要約はすべて日本語で行うこと
- **`CLAUDE.md` を更新したときは、その都度ブラッシュアップすること。** 増築（追記）を繰り返すと重複・番号ズレが生じるため、更新のたびに構成・重複・番号を見直すこと

### 1.5 Git worktree を使うとき

- worktree で作業したブランチが `rr` で `main` にマージされたあとは、そのworktreeは役目を終えている。**古いworktreeのファイルを本体の作業ディレクトリへコピー・参照しない**（別のworktree/別マシンでの後続の変更を上書きして消す事故になる）
- 複数のworktreeやマシンで並行して作業している可能性があるときは、書き込み前に `git fetch` して `origin/development` や `origin/main` が自分の手元より進んでいないか確認する
- （KonaYufuPJで、古いworktreeの内容を本体へコピーして公開ページの最新更新27コミット分を消しかけた事故が実際に発生している。同じ轍を踏まない）

### 1.6 ドキュメントの役割分担

| ファイル | 役割 | 方針 |
|---|---|---|
| `CLAUDE.md` | AI（Claude）向けのルール・指示 | **極力軽くすること**。重要事項のみ記載し、詳細は dev-reference に逃がす |
| `doc/dev-reference.md` | AI（Claude）向けの詳細実装リファレンス | 処理フロー・関数仕様・判定ロジックなど実装詳細を書く |
| `README.md` | 人間向けの入口（概要） | **短く**（概要・最短の使い方・コマンド早見表・文書へのリンク）。詳細は書かず、文書サイトへのリンクにする |
| `site/`（HTML の文書サイト） | 人間向けの詳細（使い方ガイド・管理者ガイド・リファレンス） | **わかりやすく詳しく書く**。使い方・挙動・設計意図をユーザーが理解できるよう記述する。ページの足し方・テストは `doc/dev-reference.md` 9.8 |
| `doc/dev-guide.md` | sf-tools の開発者向けの手順書 | 開発・リリースの流れ（mm・rr）と e2e の使い方 |
| `doc/doc-style.md` | 文書の 3 階層の決まり | コードの冒頭コメント（正本）→ 技術者向け → 一般向け。情報は上から下へだけ流す。書き方は本書に従う |
| `doc/ai-dev-loop.md` | force-* で開発を手伝う AI 向けの手順書（デバッグログを読みながら直す） | force-* の `CLAUDE.md`・`AGENTS.md`（`templates/` から入る 1 行）が指す。sf-log の動きを変えたら、合わせて直す |

> CLAUDE.md が重くなると Claude のパフォーマンスと回答精度が低下する。ルールや判断基準は簡潔に、詳細は必ず dev-reference に書くこと。

### 1.7 Mac と Windows を切り替えて開発する

sf-tools は、Mac と Windows のどちらでも開発する（2026-11-28 から）。合図の言葉を言われたら、次を行う。

| 合図 | やること |
|---|---|
| 「作業開始」 | 現在のブランチと未コミットを確認し、`git fetch`。`development` にいて、追跡しているファイルに未コミットの変更がなく、早送りできるときだけ、`git pull --ff-only origin development`（この合図は、この取り込みの指示を含む）。できないときは、**上書き・退避・破棄をせず**、状況を報告して指示を待つ。最後に、直近の変更と、残っている作業（コミットと `doc/` から分かるもの）を報告する |
| 「作業終了」 | 未コミット・未プッシュ・`development` の CI の結果を確認し、次の PC への引き継ぎ（済んだこと・残り・注意）を報告する。**mm / rr は、指示がなければ実行しない** |

- **引き継ぐ内容は、コミットか `doc/` に残す。** 会話の流れ・Claude のメモリ・未コミットの変更は、もう一方の PC に届かない。会話にしかない引き継ぎがあれば、「作業終了」で知らせて、残すことを提案する
- **同じ変更を、2 台で同時に進めない。** 区切れない作業は、同じ PC で終える
- どちらの PC でも、`~/sf-tools` は開発する場所であり、使う場所でもある（**編集中の変更も、その PC の `sf-start.sh` などで使われる**）
- **Mac では WSL を使わない。** テストは、標準の Bash（3.2）でそのまま動かし、改行の変換（2.2）は不要。ウィンドウを閉じる・PC の再起動など、Windows の実機でしか分からない動きは、Windows で確認する

---

## 2. コーディング規約

### 2.1 run ラッパー

コマンド実行には必ず `run` ラッパーを使うこと。

**例外（直接実行してよいケース）:**

| パターン | 理由 |
|---|---|
| `command -v cmd` | 存在確認 |
| `if cmd; then` | 条件チェック |
| `VAR=$(cmd)` | 変数代入 |
| `cmd &` | バックグラウンド起動 |
| `cmd \|\| true` | 意図的エラー無視 |

> 例外を使う場合はその行にコメントで理由を記載すること。新規スクリプト作成・変更時は `run` 漏れがないか必ずレビューすること。

### 2.2 基本規約

- すべてのテキストファイルは UTF-8 / LF で統一すること
  - **新規ファイル作成後は必ず LF 変換すること**（Write ツールは CRLF を生成するため）
  - 変換コマンド（Windows。Mac では不要）: `wsl bash -c "sed -i 's/\r//' <file>"`
- `jq` など追加依存は原則追加しないこと（`awk` / `sed` / `grep` など標準コマンドを使う）。**JSON の読み取り**: GitHub の情報は `gh --jq`、sf CLI の出力などは `json_get`（`lib/common.sh`。Node の標準機能のみ）。シェルの `grep` / `sed` で JSON を読まない
- **クロスプラットフォーム（Windows の Git Bash・macOS・Linux で、同じように動くこと。絶対条件）**: GNU 固有の書き方を使わない。`sed -i` は使わず `sed_inplace`（`lib/platform.sh`）、`base64 -w 0` は使わず `base64_oneline`、sed の `\x1b` / `\t` は使わず `$'\033'` / `$'\t'` で展開してから渡す（`_strip_ansi`・`_strip_term_codes`）、`date -d` / `readlink -f` / `grep -P` / `stat -c`（`_get_mtime` を使う）・`touch -d`・`timeout` などは避ける。`wc -l` の結果を文字列として使うときは `tr -d ' '` を付ける（BSD は先頭に空白が付く）。CI（`test-macos` / `test-windows`）で、macOS 標準の Bash 3.2・BSD の sed のまま確認する
- **言語の方針**: 新機能は、基本的にシェルで書く。JSON / XML の処理や、状態・分岐が多い処理など、シェルだけでは重いと判断した場合に限り、
  Node（標準ライブラリのみ・追加パッケージなし。`sf` が npm 版のため、Node は前提）を、**境界を 1 か所にして**使ってよい。
  呼び出す側からは、シェルの関数・コマンドとして見えるようにする（テストも、既存の `tests/run_tests.sh` から回す）
- 致命的エラー時は `die` で即終了すること
- 一時ファイルは `trap ... EXIT` で確実にクリーンアップすること
- ログレベルは `INFO` / `SUCCESS` / `WARNING` / `ERROR` / `FATAL` を使い分けること
  - `FATAL` は `die` が内部で使用する。直接呼び出し不可
  - **`die` のメッセージに復旧案内を含めないこと**（事実のみ記載。2次災害防止）
- **Bash 3.2 で動くこと（macOS 標準の `/bin/bash`。追加のインストールなしで動かすため）**。Bash 4 以降の機能は使わない: `local -n`（→ `set_var`）・`declare -A`（→ 配列）・`mapfile` / `readarray`（→ `while read`）・`${x^}` / `${x,,}`（→ `tr`）・`wait -n`・`|&` / `&>>`・`$( )` の中の `case`。`timeout` は使わず `run_with_timeout`（`lib/platform.sh`）。`tests/test_common.sh` の `test_bash32_compat` が検査する。詳細は `doc/dev-reference.md` セクション1 参照

### 2.3 インタラクティブ入力

全インタラクティブ入力は `lib/common.sh` が提供する関数（実体は `lib/input.sh`）を使うこと。スクリプト内での独自実装・重複定義は禁止。

| 関数 | 用途 |
|---|---|
| `read_key VAR [PROMPT] [VALID]` | 1文字即時選択（Y/N/q・番号など） |
| `read_input VAR [PROMPT]` | テキスト自由入力（readline 対応） |
| `press_enter [MSG]` | Enter 待ち（q で中断） |
| `read_or_quit VAR PROMPT` | テキスト入力（空 Enter 無視・q で中断） |
| `ask_yn "質問" [名前]` | Y/N/q 確認（q は `die`）。名前は AI 操作の質問の名前（`doc/ai-operation-design.md`） |
| `need_answer 名前 "質問"` | AI 操作（`SF_TOOLS_AI=1`）の確認待ち（終了コード 20）。入力の関数は `$( )` の中で呼ばない |
| `read_secret VAR PROMPT` | 秘密情報（Token など）の入力（`*` で表示。値は画面・ログに出さない） |

> `phases/start/launcher.sh`（`sf-start.sh` が開くメニュー）は `common.sh` を source しない standalone 設計のため例外。`read -rsn1` 直書き時は `|| { printf "\n"; exit 0; }` で EOF 対応を必ず付けること。

### 2.4 安全ガード（管理者向け警告）

**管理者向けコマンドには必ず冒頭に赤い警告ボックス + `ask_yn || die` を入れること。新規スクリプト追加・既存スクリプト変更時も同様。**

| ルール | 内容 |
|---|---|
| 警告ボックス表示 | `print_admin_warning`（`lib/common.sh`。赤 = `CLR_ERR` の枠）で表示する。`echo` で直書きしない（使い方は `doc/dev-reference.md` 3.4.1） |
| `ask_yn \|\| die` | N/q で必ず中断すること（`|| die` 必須）。`lib/wizard.sh` の `wizard_confirm`（Enter / Y で進み、N / q は die）も、同等として扱う（sf-project の開始画面）|
| `check_gh_owner "$OWNER"` | gh 認証ユーザーがリポジトリオーナーと一致するか確認（不一致は `die`。ただしオーナーが組織で、ユーザーがその有効な admin なら通過）|
| GITHUB_ACTIONS スキップ | `GITHUB_ACTIONS=true` の場合は警告・確認をスキップして自動実行（**例外**: `sf-update-workflows.sh`・`sf-project.sh`（`--add-tier`・`--remove-tier`・`--reconnect` を含む）は省略しない。`sf-test-types.sh` と `sf-project.sh --verify` は、Actions 上では実行を拒否する）|
| 二重確認の防止 | `SF_DEPLOY_CONFIRMED=1` を export して呼び出し先の確認をスキップ |

**管理者向けコマンド一覧（警告必須）:**

| スクリプト | 状態 |
|---|---|
| `sf-project.sh`（`--add-tier`・`--remove-tier`・`--reconnect` の `phases/init/add_tier.sh`・`remove_tier.sh`・`reconnect.sh` を含む） | ✅ 実装済み |
| `sf-metasync.sh` | ✅ 実装済み |
| `sf-update-secret.sh` | ✅ 実装済み |
| `sf-update-workflows.sh` | ✅ 実装済み |
| `sf-project.sh --verify`（`phases/init/verify.sh`） | ✅ 実装済み（警告ボックス + 実行内容の表示 + `wizard_confirm`（Enter。入力を最小に）。本番を含むときは、文面で明示） |
| `sf-test-types.sh` | ✅ 実装済み（警告ボックス + `ask_yn \|\| die`（`-y` で省略可）。GitHub Actions 上・予約名のエイリアス・本番は拒否。作成・削除は `SfToolsE2eMin` を含むものだけ（LWC は名前が小文字で始まる決まりのため、`sfToolsE2eMin` の綴りも可）。**この安全ガードを緩めないこと**） |

> **警告は、必ず、確認（`ask_yn || die` / `wizard_confirm`）とセットにする。** 警告を出しただけで、先へ進まない（表示だけで流れると、意味がない）。読み取りのみのモード（`--list` など）も、同じ（`-y` で省略できるようにする）
> `sf-hook.sh` / `sf-unhook.sh`（手元のフックの入れ替え）・`sf-release.sh`（単独では、まず打たない。確認のみ）・`sf-deploy.sh`（開発者向けのラッパー）は、管理者向けではないため、警告ボックスは不要

### 2.5 冒頭コメント（仕様の正本）

**各シェルスクリプト冒頭のコメントは仕様の正本。スクリプトを変更した場合は冒頭コメントも必ず連動して更新すること。**

全 `sf-*.sh` スクリプトは `--help` / `-h` オプションに対応している。冒頭コメントの第2ブロック（2つ目の `===` 行〜3つ目の `===` 行）がヘルプとして表示される。

**コードを変えたら、コメントも必ず見直す。冒頭コメントだけでなく、コード本体の中のコメントも対象。** 対象は、①冒頭コメント ②変えた関数・ブロックの説明コメント ③変えた行の横のコメントと、近くの「なぜ」の説明。古い説明を残さない（コードと食い違うコメントは、ないより悪い）。mm を依頼する前に、`git diff` の変更箇所とその周りのコメントを読み直して確かめ、依頼の報告に「コメントの見直し済み」と書くこと（検出する仕組みは、冒頭コメントの印だけ。本体のコメントは、見直しの習慣が、唯一の守りになる）。

**冒頭コメントは、文書の 3 階層の最上位**（技術的で正確に書く。書式は `doc/doc-style.md` 3.2）。技術者向け・一般向けの文書（`site/`）は、これを読み取って書く。**コードを変えたら、同じ変更の中で冒頭コメントも直し、mm の前に、見出しの書式（【使い方】【オプション】【処理の流れ】【前提条件】【補足】）と、コードの動きとの一致を確かめること。** CI は文書を自動で書き換えない。冒頭コメントを変えて、対応する文書の印（`doc/doc-stamps.txt`）が合わなくなると、`tests/test_docs_stamps.sh` が失敗する。文書を読み直して直し、`bash tests/docs-stamp.sh --update <文書> [<コード>]` で印を付け直す（冒頭コメントが変わったコードが複数あるときは、1 本ずつ読んで、`<コード>` を付ける）（`--check` で一覧、`--diff <文書>` で変更を見られる）。

---

## 3. テスト規約

### 3.1 実行方法

```bash
bash tests/run_tests.sh                        # 全テスト実行（手元では通常は不要。mm 後に CI が全件を実行する。手元で必要なとき、Windows は WSL で）
bash tests/run_tests.sh --shard 2/6            # 全ファイルを 6 組に分けた 2 番目だけ実行（CI の Windows が、6 つのジョブで並列に動かす）
bash tests/run_tests.sh test_sf-metasync.sh   # 単体実行（端末から 1 本だけ動かすと、確認の入力待ちで止まることがある。末尾に < /dev/null を付ける）
bash tests/run_tests.sh --changed             # 変更ファイルに対応するテストのみ実行
bash tests/run_tests.sh --jobs 4 / --serial   # 同時に動かすファイル数（既定: CPU の数。--serial は 1 つずつ）
bash tests/test_integration.sh                # 結合テスト L1（実 git ＋ fake。run_tests.sh の全件にも含まれる。手元の Windows は約 10 分、CI は 1〜3 分）
bash tests/e2e/doctor.sh                       # e2e を動かせる環境かの確認（読み取りのみ。新しい環境で、run.sh の前に実行）
bash tests/e2e/run.sh                          # 実環境の通し検証（通常のテストには含まれない。通常は rr の中で、Actions の e2e.yml を手動で動かす。手元は新しい環境の確認・調査のときだけ: 1.2）
bash tests/e2e/scenario.sh --list             # 実環境のシナリオ（run.sh が残したリポジトリに、名前で選んで実行。読み取りのみのものから）
```

> **開発中も mm 前も、変えたものに合わせた手元のテスト（シェルなら `--changed`・TypeScript だけなら `npm test` など）、全件は CI が正** が基本ワークフロー。PR（main・development 向け）と development への push で、GitHub Actions（`.github/workflows/test.yml`）が、全件テスト・結合テスト L1・shellcheck を実行する（Windows は 6 つのジョブに分けて並列。所要時間は 1.2）。
> `tests/e2e/` は実際の GitHub / Salesforce にテスト用のものを作って削除する。**削除の安全ガード（名前の形式・オーナーの一致）を緩めないこと**。詳細は `doc/dev-reference.md` 9.6。

### 3.2 デグレ防止チェックリスト

- **新規 `sf-*.sh` を追加した場合**：対応する `test_sf-*.sh` を作成し、`tests/run_tests.sh` の `TEST_FILES` に追加すること。どれかの文書の基として `doc/doc-stamps.txt` にも足すこと（ないと `tests/test_docs_stamps.sh` が失敗する）
- **インタラクティブ入力を含むスクリプトのテスト**：`echo "n" |` または `run_script_with_no()` で stdin を供給すること（ブロック防止）
- **既存ロジックを変更する場合**：変更前後の動作差分をコメントまたはコミットメッセージに明記すること
- **コマンドのオプションを足す・変える場合**：冒頭コメントの【オプション】も直すこと（`tests/test_cli_args.sh` が、文書に書いたオプションをコードが受け付けるか、不正な引数で止まらないかを全コマンドで確認する）
- **git 操作を含む新規スクリプトを作成する場合**：`doc/dev-reference.md` 4（スクリプト別処理概要）に実行フローを先に記載してから実装すること
- **ブラウザ・GUI系コマンドを呼ぶスクリプトを追加した場合**：`test_helper.sh` の `create_mock_browser` にモックを追加すること

> テスト対象一覧・`test_helper.sh` の関数詳細は `doc/dev-reference.md` セクション2 参照

---

## 4. プロジェクト概要

Salesforce 開発の環境構築と日々の作業を自動化するシェルスクリプト集。
`~/sf-tools/` に設置し、各 Salesforce プロジェクト (`force-*` ディレクトリ) から呼び出して使う。

### 4.1 このリポジトリ固有の前提

- `~/sf-tools/` に設置して使う
- 実行場所は各 Salesforce プロジェクト (`force-*`) 側
- `sf-hook.sh` は `hooks/pre-commit`・`hooks/pre-push` をコピーする設計
- husky が設定されている場合は `core.hooksPath` を削除する設計
- **force-* の対象は Windows（Git Bash）と macOS だけ。WSL は対象外で、sf-tools の開発（テストを速く動かす）に使う**（2026-11-27 の決定。テストが WSL で動くため、コードが WSL で動くことは保つ。WSL 向けの処理を消すかは未決定）
- **動作環境（Windows の Git Bash・macOS・Linux・WSL）の「検証済み」は、実際に動かした環境だけを書く**（README・文書サイト（`site/guide/install.html`）の表と、`doc/dev-reference.md` 9.7 の記録を、実際の確認と一致させる。未検証は「未検証」と書く。目標は、すべての OS で動くこと）。新しい環境は、`bash tests/e2e/doctor.sh` で確認してから `bash tests/e2e/run.sh`
- Salesforce CLI（`sf`）は **npm 版が前提**（`check_sf_cli`）。Windows の Git Bash で公式インストーラー版を使うと、成功しても終了コード 1 になるため非対応（`run` は終了コードのみで判定する。詳細は `doc/dev-reference.md` 3.3）

### 4.2 ディレクトリ構成

> コマンド一覧・ディレクトリ構成は、文書サイト（`site/reference/commands.html`・`site/reference/structure.html`）を参照。`README.md` セクション 5 は、早見表。

| パス | 役割 |
|---|---|
| `bin/sf-*.sh` | 各種自動化スクリプト本体 |
| `lib/` | 共通ライブラリ。`common.sh` が窓口（`log` / `run` / `die` など。`input.sh`・`platform.sh`・`project.sh` を読み込む。`project.sh` は、テーマごとの `identity.sh`・`branches.sh`・`sftools-update.sh`・`admin-clone.sh`・`package-xml.sh` を読み込む）。`org.sh`・`wizard.sh`・`diag.sh`・`verify-common.sh` などは、使うスクリプトが個別に読み込む（`doc/dev-reference.md` 3） |
| `phases/init/` | sf-project.sh のサブスクリプト（Phase 01〜10・`init-common.sh`・`--add-tier` / `--remove-tier` / `--reconnect` / `--status` / `--verify` の `add_tier.sh` / `remove_tier.sh` / `reconnect.sh` / `status.sh` / `verify.sh`） |
| `config/changeset-types.txt` | 変更セットで扱える種類の一覧（公式の Metadata Coverage Report。「全種類を対象にする」目標の一覧。`sf-test-types.sh --coverage` で、確認の進み具合を見る） |
| `config/metadata-capability.txt` | メタデータの種類ごとの「リリース・削除」の可否の表（`sf-test-types.sh` が実機で確認した結果。`sf-check.sh` が読む） |
| `hooks/` | git フック（`pre-commit`・`pre-push`）の実体。`bin/` のスクリプトを呼ぶだけのラッパー |
| `templates/` | force-* へ配布する雛形。**force-* にそのまま置くもの（同じ名前・同じ場所）だけを入れる**（Phase 3 が丸ごとコピーするため。例外: `gitignore.template` は、npm が `.gitignore` を公開物に入れないため別の名前で持ち、Phase 3 が `.gitignore` に戻す）。**参照は sf-project（Phase 3・sf-project から実行中の `sf-refresh.sh`）と `sf-update-workflows.sh`（ワークフロー）だけ** |
| `config/install/` | `sf-refresh.sh` が名前や場所を変えて force-* に置く雛形（`release/` の deploy-target.txt・remove-target.txt と `gitmessage`）。`templates/` に置かない。日常運用で参照してよいのは、`sf-refresh.sh` の `phase_setup_release_dir`（release の雛形）のみ |
| `tests/` | モックベースの単体テスト一式と、結合テスト L1（`test_integration*.sh`・`tests/integration/`） |
| `tests/e2e/` | 実環境での `sf-project` の通し検証（自動実行。作ったものは既定で残し、次回の前掃除で削除）。通常のテストには含めない |
| `site/` | 利用者向けの文書サイト（HTML。GitHub Pages で公開。`doc/dev-reference.md` 9.8） |
| `doc/` | 設計思想・戦略・開発リファレンス |

**サブスクリプトのフォルダ構成ルール:** メインスクリプトからフェーズ単位で呼ばれるサブスクリプト・部品は **`phases/<script名>/`** に配置すること（`lib/` はライブラリ専用）。**`bin/` の `sf-*.sh` は、人が単独で起動するコマンドだけ**（部品の例: `phases/start/launcher.sh`・`phases/hook/`・`phases/log/`。2026-11-28）。

### 4.3 ブランチ運用（sf-tools リポジトリ）

| ブランチ | 用途 |
|---|---|
| `development` | 開発ブランチ（通常の作業はここで行う） |
| `main` | リリースブランチ（`development` → PR → merge でリリース＝全ユーザーへ配布） |

- 作業は `development` ブランチで行い、`main` へは PR 経由でマージする
- mm = commit → push（`development` まで。`main` には入らない）
- rr = （必要なら e2e を動かして緑を確認）→ PR 作成 → `main` へマージ（配布）。実施前の確認は 1.2（CI 全緑・e2e の対象のパスの変更があれば e2e の成功）
- 検証環境 = Variable `SF_TOOLS_BRANCH=development` の force-*（Actions が sf-tools の `development` を使う）。詳細は `doc/dev-reference.md` セクション 9
- `main` のブランチ保護は、`sf-tools` が公開リポジトリのため設定済み（Ruleset `protect-main`: 削除禁止・強制プッシュ禁止・PR 必須・**必須チェック 11 個（通常の CI。e2e は含めない）**）。直接 push は拒否され、CI が緑でない PR はマージできない。ジョブ名を変えるときは、Ruleset も更新する（`doc/dev-reference.md` 9.5）。上記の運用ルールを守る

---

## 5. 詳細リファレンス

詳細な仕様・関数リスト・コマンド集は **`doc/dev-reference.md`** を参照すること。

| セクション | 内容 |
|---|---|
| 1. クロスプラットフォーム詳細 | Bash バージョン要件・OS検出ルール・新規スクリプト追加後のチェック |
| 2. テスト詳細 | テスト対象一覧・CI・結合テスト L1・test_helper.sh 関数 |
| 3. 共通ライブラリ（`lib/`）詳細 | 全関数・戻り値・ログレベル・安全ガードパターン |
| 4. スクリプト別処理概要 | 各スクリプトの詳細フロー |
| 5. ドキュメント連動ルール | 変更時の確認先 |
| 6. スクリプト依存関係マップ | 呼び出し関係 |
| 7. デバッグコマンド集 | テスト / Salesforce CLI / Git・GitHub コマンド |
| 8. force-* ローカル環境 | ディレクトリ構成 |
| 9. 開発・リリース手順 | 検証環境・検証チェックリスト（rr の前提）・ガードレール（Ruleset・必須チェック: 9.5）・e2e（9.6）・検証済み環境の記録（9.7）・文書サイト（9.8） |
