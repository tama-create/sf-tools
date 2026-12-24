# SF-TOOLS の設計（TypeScript・npm）

> **位置づけ:** SF-TOOLS（CLI `sft`、npm パッケージ `@tama-create/sf-tools`）の全体の設計と、判断の理由。仕様の正本は、各ファイルの冒頭コメントとサブコマンドの定義の表（`src/commands/index.ts`）。個々の機能の設計は、`doc/design/` の各設計書（2.2）。

## 1. 概要

### 1.1 目的

| 目的 | 中身 |
|---|---|
| 誰でも読めて、直せる | TypeScript だけで書く。型で、関数の入出力が読める。Salesforce の開発者（LWC を JavaScript で書く人たち）が、そのまま読める |
| 外の人が使い始めやすい | どの端末（PowerShell・Windows Terminal・VS Code・Mac のターミナル）からでも動く。Git Bash を必須にしない |
| 版がある | 「1.4.0 で直った」「1 つ前の版に戻す」ができる |
| 速い | Windows で、小さなコマンドを何度も起こす費用をなくす |
| 将来に広げられる | 中身を、sf のプラグインや Cloudflare Workers でも動かせる形にしておく |

### 1.2 設計の決まり

1. **言語は TypeScript だけ。** シェルスクリプトは使わない（git のフックは、TypeScript を呼ぶ数行だけ: 5.7。GitHub Actions の yml の中の処理も、`sft ci` に置く: 4.6）
2. **コマンドでも打てて、ランチャーでもまとめて使える。** ランチャーは、コマンドを並べた画面にすぎない（3.1）
3. **実機で踏んで直した知恵**（Windows の癖・`sft metasync` の削除の守り・一方通行のリリースなど）は、テストと設計書を仕様として、守り続ける
4. **Salesforce CLI などの自動の更新はしない。** 更新は `sft update-cli` を人が単独で動かし、何が更新されたかを見る。ランチャーは「更新があります」を表示するだけ（4.3）。例外は、パソコンに入れた `sft` だけ: 管理者が決めた版（force-* に固定した版）に、自動でそろえる（4.3）

### 1.3 変えないこと（大原則）

- **開発物は一方通行**（開発環境 → develop → staging → main に、同じものを順に上げる）。`doc/design/one-way-promotion-design.md` の規則（R0〜R3）。**SF-TOOLS の版の更新も、同じ道を通す**（4.3）
- **安全の守り**: 管理者向けの警告と確認・本番への操作の確認・削除の安全ガード（名前の形式・オーナーの一致）・秘密情報の検査。緩めない
- **自動の失敗の通知・送信は作らない**（ログをもらい、同じ版で再現する運用）
- **force-* は Windows と macOS が対象**（WSL は対象外）。Linux は GitHub Actions の上で動く

### 1.4 強みと向く相手

**一言でいうと: AI や不慣れな人が使っても、リリースの順番と本番が壊れにくい。** 機能の多さでは競わない。**機能を足すか迷ったら、この一本道を強くするかで決める。**

| 強み | 中身 |
|---|---|
| 一方通行を仕組みで強制 | 同じコミットを、順に上げる。緊急の直しも例外にしない。前の段階を通っていないものは、組織への反映で止まる（GitHub の Ruleset が使えない組織では、PR のマージそのものは止められない） |
| 危ない操作を止める | 手元から本番・共有の組織へ反映しない。削除は人が対象を指定する |
| 確認で止まる | AI 操作（`SF_TOOLS_AI=1`）では、確認が要るところで止まる。**ただし、これは仕組みで破れない守りではない**: 答えが人のものかは、コマンドには確かめられない（AI も答えを渡せる）し、確認を省く指定も一部にある（呼び出し元で確認済みの印・`-y`・GitHub Actions の目印）。人に聞くこと・省く指定を勝手に使わないことは、AI の振る舞いの決まりで守る（`doc/design/ai-operation-design.md` 7.2） |
| AI がログを読んで直せる | デバッグログを裏で自動で取り、AI に読ませる（**いちばん特徴になる点**。`doc/design/sf-log-design.md`） |
| 最初の準備が自動 | GitHub・ブランチ・鍵・JWT の認証まで、`sft project create` が進める |
| 版の固定 | force-* ごとに、SF-TOOLS の版を固定する（4.2） |

| 向く相手 | 向かない相手 |
|---|---|
| AI を使いたいが、本番を壊されたくないチーム。経験の浅い人が混じるチーム。手順の例外を認めたくない現場 | 緊急の直しを本番へ直接入れたいチーム。組織の監視や文書の作成まで、1 つの道具で済ませたいチーム |

- **弱いところ**: 機能の数と実績は、長く公開されている道具にかなわない。VS Code の画面は発展途上（6.5）。支えるのは 1 人。実機の確認は Developer Edition が中心。
- 「ほかの道具にはない」とは言わない（比べたのは sfdx-hardis だけ。考え方が違う: 一方通行・削除を人が明示・版の固定）。

## 2. 機能と関連する設計書

### 2.1 コマンドの一覧

コマンドは 1 つ（`sft`）にまとめ、機能はサブコマンドにする。表の正本は `src/commands/index.ts`（`doc/reference/commands.md` は、そこから生成する）。

| コマンド | 使い手 | 中身 |
|---|---|---|
| `sft`（引数なし） | 人 | 組織に接続し、手元の準備（`doctor`）をして、ランチャーを開く |
| `sft doctor` | 人・`sft` の起動時 | 手元の準備と確認（2.4.1） |
| `sft check` | 人・AI・フック | リリースの対象のファイルの確認 |
| `sft dryrun` | 人・AI | 検証だけのリリース |
| `sft deploy` | 人・AI | 個人用の組織へのリリース |
| `sft release` | Actions（内部） | リリースと検証の本体 |
| `sft push` | 人・AI | コミットしてプッシュ |
| `sft pr` | 人・AI | 次の段階へ PR を出す |
| `sft job` | 人・AI | 作業用のブランチと、手元の準備 |
| `sft switch-org` | 人 | 接続する組織の切り替え |
| `sft log` | AI・`sft` の中の取得役 | デバッグログの取得と、AI 向けの要約 |
| `sft metasync` | Actions・管理者 | 組織のメタデータを Git に同期 |
| `sft update-cli` | 人（単独） | npm・Salesforce CLI・Git の更新。自動では動かさない（1.2 の 4） |
| `sft hook install` / `remove` / `run` | 人・`doctor`・git | git のフックの入れ替えと、フックの本体 |
| `sft ci <手順>` | Actions | ワークフローの中の処理（4.6）。一方通行の確認 `promote-check` もここ |
| `sft project create` / `add-tier` / `remove-tier` / `reconnect` / `status` / `verify` / `upgrade` / `update-secret` / `update-workflows` | 管理者 | プロジェクトの作成と保守 |
| `sft admin test-types` | 管理者（開発者） | メタデータの種類ごとの、リリース・削除の可否の確認 |
| `sft status` / `version` / `menu` / `mcp` | 人・AI・画面 | 状況の表示・版・メニュー・MCP のサーバー（6.6）。ランチャーは、引数なしの `sft` |

### 2.2 関連する設計書

| 機能 | 設計書 |
|---|---|
| 一方通行のリリース | `doc/design/one-way-promotion-design.md` |
| AI 操作（確認待ちで止まる・答えの渡し方・質問の名前） | `doc/design/ai-operation-design.md` |
| AI 向けの手順書 | `doc/ai-dev-loop.md`（公開物に入れ、force-* の `CLAUDE.md`・`AGENTS.md` が、固定した版の中のパスで読む: 4.1） |
| デバッグログ | `doc/design/sf-log-design.md`（取得役の動かし方は 6.3） |
| `sft metasync` の検知・指紋・削除の守り・秘密情報の検査 | `doc/design/sf-metasync-redesign.md`・`lib/metasync.js` |
| 段階の増減（`branches.txt`） | `doc/design/tier-scaling-design.md` |
| JWT の認証 | `doc/design/jwt-auth-spec.md` |
| セットアップの画面の流れ・途中からの再開 | `doc/design/wizard-ux-design.md`（画面の部品は 6.4。再開は 2.4.2） |
| ワークフローの配布 | `doc/design/wf-distribution-strategy.md`・`doc/design/sf-cicd-strategy.md` |
| 画面とのやり取り・MCP | `doc/design/events-protocol.md`・`doc/design/mcp-design.md` |
| メタデータの種類の表 | `config/*.txt` |
| force-* の雛形 | `templates/`（`sf-tools/package.json` を含む: 4.2） |

### 2.3 採らなかったもの

| 採らなかったもの | 理由 | 代わり |
|---|---|---|
| `git clone` で `~/sf-tools` に置く配り方 | 版がなく、戻せない | npm（4 章） |
| 起動のたびの `git pull`（全員に、すぐ届く） | 何が変わったか分からず、戻せない | force-* ごとに版を固定し、更新は `sft project upgrade` で一方通行に上げる（4.3） |
| 裏での、Salesforce CLI などの自動の更新 | 何が更新されて動きが変わったか、分からなくなる（1.2 の 4） | `sft update-cli` を人が単独で動かす。ランチャーが「更新があります」と出す |
| Dependabot | develop から切られるので一方通行に合わない・Dependabot の PR では secrets が読めず、検証が動かない・ワークフローの yml を一緒に変えられない | `sft project upgrade`（4.3） |
| `npx sft` | npm の `sft` は別人のパッケージ（12 章） | 入れた場所を直接呼ぶ |

### 2.4 手元の準備と再開

#### 2.4.1 `sft doctor`（`sft` の起動時に動く）

| 手順 | 中身 |
|---|---|
| 1 | `metadata.txt`・`branches.txt` がなければ中断（プロジェクトの破損。事実を出して止まる。生成はしない） |
| 2 | sf の確認（npm 版か。警告のみ）・Java 17 以上の確認（警告のみ・成功は 24 時間省略） |
| 3 | フックの設置（入っているものが、この版のフックと違えば入れ直す。固定の版の入口がなければ入れない） |
| 4 | `release/`・`release/<ブランチ>/`（deploy-target.txt・remove-target.txt・README.md。あるものは上書きしない）・`branch_name.txt` の準備（main・detached HEAD では作らない） |
| 5 | LWC の部品（force-* の `package.json`）の `npm install`（`node_modules/.package-lock.json` が `package-lock.json` より古いとき） |

- `.gitmessage` と `commit.template` は、`sft project create` が設定する。
- SF-TOOLS 自体の版は、固定されている（4.2）。`doctor` は、自分の版を入れ替えない。
- 途中で切れた sf の入れ替えの跡の表示は、`sft doctor` と `sft update-cli` が持つ。

#### 2.4.2 `sft project create` の、途中からの再開

- 途中の進み具合を `admin/` の状態ファイルに残し、次に「続きをやる」で再開する。
- 進み具合の記録に、**SF-TOOLS の版を書く**。再開のときに、版が違えば、事実を出して止まる（違う版で、途中から続けない）。自分の更新はしない（管理者が、全体の `sft` を、決まった版で入れる: 4.2）。

## 3. 全体の形

### 3.1 コマンドの体系

```
sft                         ← 引数なし: 組織に接続して、ランチャーを開く（人は、ほぼこれだけ）
sft deploy                  ← コマンドでも打てる（ランチャーの項目と、同じもの）
sft ci release-run          ← GitHub Actions 向け（確認なし）
SF_TOOLS_AI=1 SF_TOOLS_ANSWERS="deploy.force=y" sft deploy -n   ← AI 向け（5.4）
sft deploy --events          ← 画面（VS Code の拡張機能）向け（6.5）
sft mcp                     ← AI エージェント向けの MCP のサーバー（6.6）
sft --help / sft deploy --help
```

- 引数の読み取りは、Node 標準の `node:util` の `parseArgs`（追加のパッケージなし）。
- サブコマンドの定義（名前・説明・オプション・使い手・終了コード・確認の質問の名前）は、1 つの表（`src/commands/index.ts`）にまとめる。`--help`・ランチャーのメニュー・`doc/reference/commands.md` を、そこから作る（文書サイトのコマンド一覧は手書き。10 章）。
- **`npx sft` は、どこでも使わない**（12 章）。

### 3.2 3 つの使い手

| 使い手 | 入口 | 確認 | 出力 |
|---|---|---|---|
| 人 | ランチャー・コマンド | 画面で聞く | 色つきの文 |
| AI（Claude など） | コマンド（環境変数 `SF_TOOLS_AI=1`）・MCP | 確認待ちで止まる（終了コード 20）。答えは環境変数 `SF_TOOLS_ANSWERS` で渡す | 文。最後に、結果の要約 |
| GitHub Actions | `sft ci ...`（`GITHUB_ACTIONS=true` でも同じ扱い） | 聞かない（例外は 5.6） | 文 |

- VS Code の拡張機能は、「人」の別の画面。中身は持たず、ランチャーと同じく `sft` を呼ぶ（6.5）。
- AI は、コマンド（`SF_TOOLS_AI=1`）のほかに、MCP からも呼べる（6.6）。どちらも、確認と拒否の決まり（5.4・`doc/design/ai-operation-design.md`）は同じ。

### 3.3 フォルダの形

```
src/
├── core/        ← 判断の本体。層ごとのフォルダに分け、上から下へだけ読む:
│                  shared/（共通の部品）＜ log/ ＜ project/ ＜ daily/ ＜ ci/。core は core の中だけを読み込み、
│                  外との出入りは、道具の箱（Toolbox）などの引数で受け取る → テストしやすい・Workers でも動く
├── io/          ← 外との出入り（コマンドの実行・ファイル・ログ・時刻）。外のコマンドを呼ぶ（child_process）のは、ここだけ
├── commands/    ← サブコマンドの入口（引数・core と io をつなぐ・終了コード）。1 サブコマンド 1 ファイル
├── ui/          ← 端末の入力（キー・確認・ランチャー）
└── cli.ts       ← `sft` の入口（版の受け渡し: 4.2・サブコマンドの表を読んで振り分ける）
lib/             ← 子プロセスで動かす部品（CommonJS。apexlog.js・metasync.js・typecheck.js）
templates/       ← force-* にそのまま置く雛形（ワークフロー 4 本・設定）
config/          ← メタデータの種類の表など
doc/ai-dev-loop.md ← AI 向けの手順書（公開物に入れる）
tests/           ← 8 章
tools/           ← 開発の道具（needs-e2e・docs-stamp・docs-gen）
vscode/          ← VS Code の拡張機能（6.5）
bin/sft.js       ← 凍結した入口（`package.json` の `bin` が指す。yml とフックは、ここを呼ぶ: 4.7）
dist/            ← ビルドの結果（公開用。Git には入れない）
```

この境界は、`tests/ts/boundary.test.ts` が検査する。

### 3.4 Cloudflare との境界

- `src/core/` は、外との出入りを持たない形で書く。そうすれば、同じ関数を、将来 Cloudflare Workers でも動かせる（ウェブの画面・外から `sft metasync` を起こす仕組みなど）。
- **Salesforce の組織の認証情報（JWT の鍵・アクセストークン）は、Cloudflare に置かない。** 手元と GitHub の secrets だけ。
- Cloudflare から GitHub のワークフローを起こすには、**GitHub のトークン（Actions の書き込みの権限）が要る**。この権限は、wf-release の「Re-run jobs」もできる（Re-run が、失敗したリリースのやり直しの正規の手段: `doc/design/one-way-promotion-design.md`）。Cloudflare に置くトークンは、対象のリポジトリの Actions の書き込みだけに絞る。
- Cloudflare 向けのものは、まだ作っていない。境界の決まり（`core` に外との出入りを入れない）だけを守る。

## 4. 配り方と版

### 4.1 npm のパッケージ

- 名前: **`@tama-create/sf-tools`**。`sf-tools`・`sft` は、npm で、他の人がすでに使っている。
- 公開には、npm のアカウントが要る。**アカウントは、TAMAさんのもの。2 段階認証を必須にする。**
- 公開するのは `package.json` の `files`（`bin/sft.js`・`dist/`・`lib/apexlog.js`・`lib/metasync.js`・`lib/typecheck.js`・`lib/package.json`・`lib/postinstall.js`・`config/`・`templates/`・`doc/ai-dev-loop.md`）だけ。8 章の「決めた一覧」（`tests/ts/pack-files.txt`）も、これと完全に一致させる。`tests/ts/pack.test.ts` が、`src/io` が `../../` で指す先が、すべて公開物に入ることを確かめる。
- npm は `README.md` と `LICENSE` を必ず入れる。npm の画面の説明は、README になる。

### 4.2 入れ方（force-* ごとに版を固定する）

| 場面 | 入れ方 |
|---|---|
| force-* の中 | **`sf-tools/package.json` と `sf-tools/package-lock.json`（SF-TOOLS 専用。Git に入れる）**に、版を固定して書く。入れるのは `npm ci --prefix sf-tools`。force-* の `package.json`（LWC の jest・eslint・prettier など）とは分ける |
| 管理者の保守（`sft project`） | どこからでも打てる。全体の `sft` が、管理者用のフォルダ（`~/sft-work/admin/force-XXXX`）へ移り、最新の `main` にそろえてから（`admin-folder-sync.ts`。読み取りだけなら省く）、その中の版に処理を渡す（決め方の正本は `src/core/project/admin-place.ts`。どのプロジェクトか決められないフォルダがあれば、自動では移らない）。なければ、GitHub の権限で管理者かを確かめ、聞いてから作る（`admin-folder-make.ts`）。開発者の作業フォルダでは、変更を動かさない |
| 毎日の起動 | どこからでも `sft`（全体に入れた `sft`: `npm install -g @tama-create/sf-tools`）。カレントが force-* なら、その中の版に処理を渡す（下記）。全体の `sft` が古ければ、固定した版にそろえる（4.3） |
| 新しいプロジェクトを作る（管理者） | 全体に、決まった版を入れてから `sft project create`。作った force-* には、同じ版を固定する |
| GitHub Actions | `npm ci --prefix sf-tools` のあと、入れた場所の `bin/sft.js` を `node` で直接呼ぶ（4.6）。`git clone` も `npx` もしない |

**SF-TOOLS 専用の場所に分ける理由**
- 雛形の `.gitignore` は、force-* の `package-lock.json` を無視している。force-* の `package.json` に入れると、`npm ci` が動かない。
- 分けておけば、Actions は LWC の重い部品を入れずに済む（テスト用の組織の Actions の無料枠は、月 2,000 分）。LWC の部品の更新で、SF-TOOLS のロックファイルがコンフリクトすることもない。

**全体の `sft` から、force-* の中の版に処理を渡す**
1. 今いる場所から、**Git の作業ツリーの一番上まで**で、`sf-tools/package.json` の依存に SF-TOOLS があるフォルダを探す。それより上の固定は使わない（上の階層に置かれたプログラムを、確認なしで動かさないため）。一番上は git に聞く（`git rev-parse --show-toplevel`。`.git` という名前があるだけでは信じない）。git の中でなければ固定なし。**git に聞けない・ほかの理由で失敗する・返った一番上が今の場所の上にないときは止まる**。git の指定の環境変数（`GIT_DIR`・`GIT_WORK_TREE`・`GIT_COMMON_DIR`・`GIT_CEILING_DIRECTORIES`）は、消して聞く。場所は、ジャンクションやリンクをたどった実際の場所で比べる。固定は、`dependencies`（か `devDependencies`）に `1.2.3` の形で書き、`package-lock.json` の版が同じで、入手元（`resolved`）が npm の公式の置き場のその版の包み（完全一致）で、`integrity` があること。入っているパッケージの名前も確かめる。**どれか 1 つでも違えば、自分の版で動かずに止まる**。
2. 固定した版が入っていない・違う・npm が入れ終えていない（`node_modules/.package-lock.json` にない）ときは、事実を出して、`npm ci --prefix sf-tools --ignore-scripts` を動かす（人が使うときは、聞かずに入れる。入るのは npm の公式の置き場のこのパッケージの版だけ。AI と Actions のときは止まる。`sft mcp` は、標準入力が通信路なので、聞かずに止まる）。**中の版を直接起動して違うとき（Actions・フックの呼び方: 4.6・5.7）は、聞かず・入れずに止まる**（入れ直しても、読み込み済みの古いコードが動き続けるため）。どの呼び方でも、入れ直した回に、入った版の入口が動いている自分と同じなら、動かさずに止まる。
3. そろったら、**同じプロセスの中で**、入っている版の入口を `import(pathToFileURL(...))` で読み込んで渡す（Windows で Node を 2 回起こさない。`C:\` のパスは、そのままでは `import()` に渡せないため、file URL にする）。
4. **force-* の中で、固定した版と違う版のまま動くことはない（例外は、戻すための `sft project upgrade --rollback` だけ。4.3）。** 全体の `sft` が自分で動くのは、固定のない場所（`project create`・`job` のクローンまで・`update-cli`・`--help`・`--version`）だけ。
5. 全体の `sft` と、中の版との受け渡しの約束（入口の名前・引数の形）は、凍結する（4.7）。

**Windows**: npm が `sft.cmd` と `sft.ps1` を作るので、PowerShell・コマンドプロンプト・Git Bash のどれからでも打てる。ただし、Windows の既定の実行ポリシー（Restricted）では、`sft.ps1` が「スクリプトの実行が無効」で止まる。文書サイトに、`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` の案内と、`sft.cmd` で呼ぶ案内を書く。

**受け渡しの約束（約束の版 1。凍結する）**: 渡す側は、中の版の入口を同じプロセスで読み込む。読み込まれた入口は、`process.argv` の引数で動き、終了コードを `process.exitCode` に入れてから、読み込みを終える。渡す側は、環境変数 `SFT_DELEGATED` に「約束の版|渡す先の入口」（例: `1|C:\…\bin\sft.js`）を入れる。受けた側は、この環境変数をすぐ消し（子のプロセスが版の確認を飛ばさないように）、**もう一度は渡さない**。宛先が自分でなければ止まる（Windows は大文字・小文字を区別しない）。約束の版が大きくなっても、宛先が自分なら受ける。**この印には、あとから項目を足さない**（`|` のあとは、全部が宛先。ほかに渡すものができたら、別の環境変数にする）。

**残る危険**: 固定の確認は、`package.json`・ロックの記録・名前を見るだけで、`node_modules` の中のファイルそのものは確かめない。リポジトリに `node_modules` を含めて配られると、見抜けない。信頼しないリポジトリの中では `sft` を動かさない（git のフックと同じ扱い）。

### 4.3 更新（`sft project upgrade`）

- **force-* の SF-TOOLS の版は、管理者が `sft project upgrade [<版>]` で、予行演習をしてから全段階まで一気に上げる。**版を省くと公開中の最新の安定版（`latest`）。試験版は版を指定したときだけで、版の指定なしでは下げない。 戻すときは `sft project upgrade --rollback`（全段階を一度で）:
  1. `origin/main` から作業ブランチ `system-upgrade-sft-<版>` を作り、版を書き換え、**その版の雛形**でワークフローを上書きして push する。
  2. 予行演習: 段階ごとに一時的な PR を作り、`wf-validate`（組織は変えない）だけを確かめて、閉じて消す。1 つでも失敗したら、何も上げない。
  3. 確認して、develop → staging → main の順に、同じコミットで PR → 検査 → マージ → リリース（一方通行は守る）。
  - 利用者の環境で e2e は動かさない（組織に作って消すため、本番では危険）。コマンド全体の確かめは、安定版の公開前の e2e の役目。
  - `--rollback` は、固定した版に渡さず全体の sft で動かす（固定した版が壊れていても戻せるように）。戻るのはツールの版だけで、組織の中身は戻らない。
  - 版の履歴（`sft --version --history`）は、段階のブランチの Git の履歴から読む（記録用のファイルは作らない。利用者のパソコンの情報は集めない）。
  - 下の段階だけが別の版で止まっているときは、その版の作業ブランチから新しい作業ブランチを作る（main から作ると、ぶつかる）。
- **一方通行の規則**: リリースの対象（deploy-target）が空の PR には、通常は R0〜R3 を確かめない。そのままでは、版の更新の PR が、develop を飛ばして main に入れられる。そこで、**SF-TOOLS の版（`sf-tools/package.json`・ロックファイル）と `.github/workflows/` を変えた PR には、対象が空でも、前の段階を通った印を求める**。wf-release の印だけを付ける手順（`mark_only`）が、組織へは出さずに印だけを付ける。
  - 対象に `sf-tools/config/` は含めない。`branches.txt` は「main のものが唯一のスイッチ」で、`add-tier`・`remove-tier` は main を変える PR を作る（`doc/design/tier-scaling-design.md`）。段階を外す・足す PR に、前の段階の印を求めると、手順が成り立たない。
- 人が新しい版に気づく場所: ランチャーが「SF-TOOLS の新しい版があります（今 1.3.0 → 1.4.0）」と表示する（知らせるだけ）。npm に問い合わせるのは 1 日 1 回まで。
- **作業中のブランチにも、管理者が変えた版を取り込む**（2026-12-24。`src/core/daily/work-branch-sync.ts`）。引数なしの `sft` の起動のとき、`main` の固定した版が今のブランチと違えば、`main` を取り込んでから中の版へ渡す。渡す側（全体の `sft`）で行うので、フォルダの中の版が古くても働く。ぶつかるときは何も変えずに続ける。
- **全体の `sft`（プロジェクトの外で動く部分）も、管理者が上げた版にそろえる**（2026-12-24。`src/core/shared/self-update.ts`）。管理者が `sft project upgrade` を行えば、開発者は `sft` を打つだけで、中も外も新しくなるようにするため。
  - 動かすのは**中の版**（`sft` の起動と、`upgrade` の終わり）。全体の `sft` がどれだけ古くても、中の版が新しければ動く。
  - **聞かない**: 管理者が予行演習のうえで上げた版なので、管理者の承認とみなす。公開されたばかりの最新版ではなく、固定した版に合わせる。
  - **古くしない・試験版は入れない**: 全体の `sft` は 1 台に 1 つなので、いちばん新しい版が残る。`--rollback` でも戻らない（中は戻る。外の部分は、新しい版でも動く: 4.7 の約束）。
  - **止めない**: 権限・通信で入れられないときは、直し方を出して続ける。同じ版は 1 日試さない。`SFT_NO_SELF_UPDATE=1` で止められる（会社がツールの配布を管理しているとき）。
  - **安全**: 先に受け取ってから入れ替える（途中で切れて `sft` がなくならないように）。npm はホームフォルダで動かす（リポジトリの `.npmrc` の置き場の指定を使わないため）。`npm link` のものは触らない。`sft update-cli` と同じロックを使う。
- Dependabot は使わない（2.3）。
- 既知の制限: ワークフローは雛形をそのまま写す。廃止したワークフローの削除と、`sf-tools/config` の追加分の更新は、`upgrade` では行わない（形を変える移し方が要るときに作る: 4.7）。

### 4.4 ビルド

- 開発中: `.ts` を、そのまま Node で動かす（Type Stripping。Node 22.18 以降で既定で有効）。
- 公開: `tsc` で JavaScript に変換して `dist/` に置く（`tsconfig.build.json`）。**Node は、`node_modules` の中の `.ts` を変換なしでは動かさない**ので、公開物は JavaScript にする必要がある。
- 直接動かすことと、変換して公開することを両立する `tsconfig.json` の設定（9 章）: `erasableSyntaxOnly`・`verbatimModuleSyntax`・読み込みに `.ts` を付ける・`rewriteRelativeImportExtensions`・`module: nodenext`。
- 型の確認（`tsc`）と、整形（Prettier）・書き方の検査（Biome）は、開発と CI（`npm run check`）。

### 4.5 版の付け方と公開

- 版は、意味のある番号の付け方（semver: 壊す変更は 2.0.0、機能を足したら 1.4.0、直しは 1.3.1）。
- **開発中の版**: `1.4.0-dev.N` を、npm の `next` の札（dist-tag）で公開する。e2e と、検証用の force-* は、これを固定して使う。`latest` は、安定版の正式公開のときだけ。
- **公開は、TAMAさんが「リリースして」と指示した回だけ。** Claude が、作業ツリーだけで `version` と `private` を変え（コミットしない）、Git Bash から `npm publish --tag <next または latest>` を動かす。TAMAさんは、ブラウザで npm の承認を 1 回行うだけ。公開後、`.tgz` が 200 になり `dist-tags` が変わるのを待ち、`package.json` を元に戻す。手順の正本は CLAUDE.md 1.3.3。
- **公開前の検査**（`prepublishOnly`）: `npm run check`（約 15 分）。包みの中身は、完全一致の検査（8 章）。
- **安定版の前提**: rr 済み（`development` の内容が `origin/main` に入っている）・`main` の最新のコミットの CI が緑・公開する中身の試験版で e2e が成功（要否と手順は CLAUDE.md 1.3.3）。**同じ版の番号は、二度と使えない。**
- `.github/workflows/publish.yml`（版のタグから公開する仕組み）は、今は使わない。npm の Trusted Publisher の登録に、物理のセキュリティキーかパスキーが要るため。登録できたら使う（`npm trust github …`）。それまでタグ `v*` は打たない。
- **公開の守りが前提とすること**: npm のアカウントが守られている（2 段階認証）。公開は取り消しにくい（取り消せるのは、原則 72 時間以内）。
- 出どころの証明（provenance）は、公開リポジトリから Trusted Publisher で公開するときに付く。

### 4.6 force-* の GitHub Actions のワークフロー

- ワークフローは、`npm ci --prefix sf-tools --ignore-scripts` のあと、`node sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js ci <手順>` を呼ぶ（凍結した入口: 4.7。長いので、雛形のワークフローの中で、環境変数 `SFT` として 1 か所に書く）。
- `actions/setup-node` の npm のキャッシュは、`cache-dependency-path: sf-tools/package-lock.json` を必ず指定する（LWC の部品のロックファイルを鍵にしない）。
- **yml の中の処理は、`sft ci <手順>` に置く**: 段階の読み取り・リリースの印・Slack の通知など。yml に残すのは、Actions の手順の並びと、`sft ci` の呼び出しだけ。軽いジョブ（対象のファイルの確認など）にも、sft を入れる時間がかかる。
- PR の先端のコミットの確認（一方通行）は、そのコミットの `sf-tools/package.json` の版の sft も入れて動かし、組織にログインする前に終える（ログイン後だと、組織の認証情報がある環境で、PR のコードが動くため）。
- **検証環境**: 検証用の force-* は、`sf-tools/package.json` に、開発中の版（`next`）を固定する。`development` が進むたびに、`sft project upgrade` で上げる（PR を 3 段階通す）。
- ワークフローの定義の正本は `templates/.github/workflows/`（`tests/ts/workflow-templates.test.ts` が静的に検査する）。配り方は `doc/design/wf-distribution-strategy.md`。

### 4.7 版をまたぐ約束（凍結するもの）

develop・staging・main は、それぞれのブランチの版で動く。版をまたいで読み書きされるものは、**同じメジャー版（1.x）の間は、形を変えない**。

| 凍結するもの | 理由 |
|---|---|
| 一方通行の印（commit status の context の名前・`path`） | 前の段階の、別の版の wf-release が付けた印を、次の段階が読む（R1） |
| `sf-tools/config/branches.txt` の形 | どの段階も、常に origin/main から読む |
| `sf-tools/release/<ブランチ>/` の形・`metadata.txt` の形 | ブランチをまたいで使う |
| yml から呼ぶ `sft ci` の引数と終了コード | yml と SF-TOOLS の版がずれたときに、壊れない |
| 凍結した入口 `bin/sft.js` の場所（`sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js`） | 全 force-* の yml とフックに書かれる。中の `dist/` の作りは、自由に変えてよい |
| 全体の `sft` と、force-* の中の版の受け渡し（4.2） | 全体の版と、中の版は、別々に上がる |
| `sf-tools/package.json` と `sf-tools/package-lock.json` の場所と形（固定の書き方: 4.2） | 固定を読むのは、全体に入れた古い版。場所や形を変えると、古い版は「固定なし」と見て、自分の版で動いてしまう |
| `sft project upgrade` で版を上げるとき（4.3） | 固定した版のコードが、新しい版の雛形を写して使う |
| 進み具合の記録（2.4.2）・ログの 1 行の形 | 古い版で書いたものを、新しい版が読む |
| 画面とのやり取りの形（`--events` の JSON の行: 6.5）・MCP の道具の名前と引数（6.6） | VS Code の拡張機能・エージェントと、force-* の中の版は、別々に上がる。同じメジャー版の間は、足すだけにする |

- **読む向きは、両方ある**: 版の更新は develop が先なので、新しい develop が付けた印を、古い staging・main の wf-release が読む（古い版が、新しい版の書いたものを読む）。逆に、古い版が書いた記録を、新しい版が読むこともある。
- **互換の決まり**:
  - 新しい版は、同じメジャー版のどの古い版が書いたものも読める。
  - 同じメジャー版のどの古い版も、新しい版が書いたものを読める（新しい版は、古い版が読めない形で書かない）。
  - `upgrade` は、版を飛ばして上げてよい（1.3 → 1.6 など）。その間、staging の 1.3 が develop の 1.6 の書いたものを読むため、上の 2 つを「1 つ前」ではなく「同じメジャー版の全部」にしている。
  - どちらもテストで確かめる（8 章）。
- **形を変えるとき**（メジャー版を上げるとき）: 全部の段階が新しい版になるまで、**古い形でも書き続ける**（両方の形で書く）。古い形は、次のメジャー版で消す。段階ごとに 1.x と 2.x が混ざっている間に、壊れないため。移す手順は、`sft project upgrade` の新しい版の側に入れる（4.3）。

## 5. コマンドの約束

### 5.1 終了コード

- **全体で共通にするのは、0（成功）・1（失敗）・20（AI 操作の確認待ち: 5.4）・130（Ctrl+C での中断: 6.3）だけ**（`src/core/shared/exit-codes.ts`）。
- そのほかの意味のあるコードは、**コマンドごとに**、サブコマンドの定義の表（`exitCodes`）に書く（`--help` と `doc/reference/commands.md` に出る）。例:

| コマンド | 意味のあるコード |
|---|---|
| `sft ci promote-check` | 2 = 判断できない（R0。引数の誤りも、わざと 2 にして止める側に倒す）。wf-sequence がこのコードを読む |
| `sft metasync` | 3 = 削除を保留した・4 = 秘密情報の疑い・5 = 公開リポジトリ（または確認できない）で止めた |
| `sft log` | 20 = 確認待ち（AI 操作）。自動の取り始め（ランチャーの裏）の内部では、10 = 取らない判断 |
| `sft project update-workflows --check` | 1 = 違いがある |
| 中の関数 | 「変更なし」は、関数の戻り値の型で表す（終了コードにしない） |

### 5.2 出力

- 人向け: ログの段階（`INFO`・`SUCCESS`・`WARNING`・`ERROR`・`FATAL`）と色。
- `--json`: 結果を 1 つの JSON で、標準出力へ。人向けの文は、標準エラーへ（対応するコマンドだけ）。
- `--verbose`（`-v`）: 外のコマンドの応答も画面に出す案。**多くのコマンドは、受け付けるだけで表示は変わらない**（実際の扱いは `doc/reference/commands.md`）。

### 5.3 ログ

- 場所: force-* の `sf-tools/logs/<サブコマンド>.log`。
- 毎日のコマンド（check・dryrun・deploy・release・push・pr）は、画面に出した行・[CMD] の行・終了コードを書く。**外のコマンドの出力は書かない**（画面に出さない応答に、形の分からない秘密がありうるため）。
- 1 行の形は、AI が読む（`doc/ai-dev-loop.md`）。
- 失敗したときは、git・node・sf・SF-TOOLS の版を、ログに 1 行書く（不具合の再現のため）。

### 5.4 確認と AI 操作

- 確認の質問には、名前を付ける（例: `deploy.force`）。名前の一覧は、サブコマンドの定義の表（`questions`）が正本。
- AI のときは、環境変数 `SF_TOOLS_AI=1`。確認に来たら、質問の名前と文を出して、終了コード 20 で止まる。
- 答えは環境変数 `SF_TOOLS_ANSWERS`（`deploy.force=y` のように、`名前=y` / `名前=n` を空白で区切る）。使ったら、画面とログに「（AI 経由の回答: deploy.force=y）」と残す。
- **答えは、1 回の実行の中の 1 つの物（実行の文脈）が持つ。** 同じプロセスの中で、別のコマンドを呼ぶとき（deploy → release など）も、同じ文脈を渡す。答えは、**1 回使ったら消す**。子のコマンドが 20 で止まったら、そのまま 20 を返す。
- **別のプロセスへの受け渡し**: `SF_TOOLS_AI=1` を、子のプロセス（`git commit` が起こすフックの `sft hook run` など）に渡す。`SF_TOOLS_ANSWERS` は、子のプロセスに渡さない（フックの中の確認は、答えなしで 20 になる。最後の守り）。どちらも、テストで確かめる。
- テキストの入力（コミットのメッセージなど）も、引数で渡す。

### 5.5 秘密情報

- トークンなどの入力は、表示しない（`*` で表示）。画面にもログにも出さない。
- **端末でないとき（6.2 の mintty など）は、表示を止められないので、秘密の入力を受け付けない。** 事実だけを出して止まり、推奨の端末を示す。環境変数 `SFT_SECRET_STDIN=1` のときだけ、端末でなくても、標準入力の 1 行を受け取る（e2e・自動化用。値は画面・ログに出さない）。環境変数で値そのものを渡す道・ファイルから読む道は作らない（子のプロセスへ値が渡る・残るため）。
- ログに書く前に、URL の中の認証情報・Token を伏せる（`src/core/shared/mask.ts`）。

### 5.6 管理者向けの警告

- 赤い枠の警告と、確認（N と q で中断）を、必ず組で出す。枠と文面は `src/core/shared/admin-warning.ts` の 1 か所で決め、どのコマンドも同じにする。
- 診断や調査をしてから変更するコマンドは、調べるより先に、始めの確認（`src/core/project/admin-gate.ts`: 警告 → gh の認証ユーザーが管理者か → 「続けますか？」）を通す。管理者でない人を、時間と通信を使う前に止めるため。することを見せてから聞く確認は、これとは別に出す。
- だれのためのコマンドか（開発者・管理者・自動）は、`Command` の `audience` で決める。`--help`・README・コマンド一覧は、この分類で並べる。
- `sft ci` でも省略しないコマンド: `project create`・`add-tier`・`remove-tier`・`reconnect`・`update-workflows`・`upgrade`。`admin test-types` と `project verify` は、GitHub Actions の上では動かさない。
- `admin test-types` の安全ガード（予約名・本番・共有の組織（組織 ID）を拒む・`SfToolsE2eMin` を含むものだけを作って消す）を、緩めない。

### 5.7 フック

- force-* の `.git/hooks/pre-commit` などは、`node` で、凍結した入口 `sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js hook run pre-commit "$@"` を呼ぶだけの数行にする（`npx` は使わない）。
- **入っている版の確認**: フックは、全体の `sft` を通らないので、4.2 の 1 の比べ方を通らない。`hook run` の最初に、`sf-tools/package-lock.json` の版と、入っている版（その版の `package.json`）の 2 つのファイルを読んで比べる（軽い）。違えば、事実を出して止める（`git pull` で固定の版が変わったあとに、古い版で動き続けないため）。
- Windows でも、git は自分に付いてくる `sh` でフックを動かすので、利用者が Git Bash を使わなくても動く。
- **`node` を探す順番**: ① `PATH` の `node` ② フックを入れたとき（`sft hook install`）に記録した `node` の絶対パス。macOS の GUI の Git のアプリ（Dock から起動すると、nvm の `PATH` を読まない）や、nvm-windows で Node を切り替えたときに備える。記録する場所が Homebrew の版つきの場所（`<接頭辞>/Cellar/node/<版>/bin/node`）なら、Node の更新で消えるので、同じ実体を指す版を含まない場所（`<接頭辞>/bin/node`）に直して記録する（`src/io/hook-install-deps.ts`。nvm の場所は、版を外せないので、そのまま）。
- **見つからないとき・`sf-tools/node_modules` がないとき**: 事実を出して、コミット・プッシュを止める（止める側）。
- husky が設定されていれば `core.hooksPath` を外す（`hook-install.ts`）。`sft hook remove` は、SF-TOOLS が入れたフックだけを消す。

## 6. ランチャーと画面

### 6.1 ランチャー

- ランチャーの表示: 状況・結果の 1 行・次の番号の案内・段階の並び・デバッグログの状態・「SF-TOOLS の新しい版」「Salesforce CLI などの更新」。
- 項目は、サブコマンドの表（3.1）から作る。
- 番号のキーを押すと、すぐ動く（Enter は要らない）。

### 6.2 端末の対応

- キー 1 つの読み取りには、端末であることが必要（`process.stdin.isTTY`）。Windows Terminal・VS Code・Mac のターミナルは、問題ない。
- **Git Bash の標準の端末（mintty）では、Node から見て端末ではないことがある。** そのときは、番号を打って Enter を押す形に、自動で切り替える（止まらない・壊れない）。ただし、秘密の入力は受け付けない（5.5）。
- 推奨する端末を、文書サイトに書く（Windows は Windows Terminal か VS Code）。

### 6.3 デバッグログの取得役

- `sft` が、同じ Node の中で、取得の繰り返しを動かす（別のプロセスを起こさない）。ランチャーを閉じたら止めて、TraceFlag を消す。
- **取得が止まらないための決まり**: `io/run` は非同期だけにする（`spawnSync` などの、同期の起動を使わない。テストで確かめる）。ほかのコマンドの実行中も、取得の繰り返しが動き続ける（遅れて一覧に現れるログを取りこぼさない）。
- 複数の `sft`（複数のジョブ・同じ組織）が同時にありうるので、持ち主の一覧を持つ。後から起動したものを優先する決まり・終了の結果の表示は、`doc/design/sf-log-design.md` のとおり。
- **異常に終わったとき**（強制終了・PC の停止）: TraceFlag は、期限で自然に切れる長さにしてある。次の `sft` の起動で、持ち主のいない TraceFlag を片付ける。
- **Ctrl+C**: ランチャーの中では、無効にする（誤って閉じない）。サブコマンドの実行中は、後始末（7.3）をして、終了コード 130 で終わる。

### 6.4 入力の部品

| 部品（`src/ui/`） | 役割 |
|---|---|
| キー 1 つ | ランチャーの番号 |
| 打って Enter | コマンドの中の番号・Y/N/q（押し間違いで進まないように。空の Enter は聞き直し） |
| 1 行の入力 | 空 Enter は無視・q で中断 |
| Enter 待ち | |
| Y/N/q の確認 | 質問の名前つき（5.4）。AI のときは確認待ち（終了コード 20） |
| 秘密の入力 | `*` で表示。端末でなければ受け付けない（5.5） |
| セットアップの画面 | `doc/design/wizard-ux-design.md` |

- 端末の画面の部品は、追加のパッケージなしで作る。日本語の文字幅（全角は 2 マス）を、正しく数える関数を 1 つ持つ。

### 6.5 VS Code の拡張機能

- 画面の主は、VS Code の拡張機能（`vscode/`）にする。サイドバーに、状況（ブランチ・組織・変更の数・デバッグログ）・段階の並び・作業の順のボタン（6.1 と同じ項目。サブコマンドの表から作る）を出す。下の帯に、組織とログの状態を出す（下の帯は未実装）。結果は、通知とログの欄に出す。設計: `doc/design/vscode-extension-plan.md`。
- **拡張機能は、判定の中身を持たない。** その force-* に固定された版の `sft`（`sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js`）を、`node` で起動するだけ。版の固定（4.2）と一方通行（4.3）が、そのまま効く。拡張機能の版は、`sft` と別に上げてよい。
- **画面とのやり取りの形**: `sft <サブコマンド> --events` で、標準出力に、1 行に 1 つの JSON（`log`・`question`・`result`。先頭に形の版 `"v": 1`）を出す。答えは、標準入力で返す。この形は、凍結するもの（4.7）に入れる（`doc/design/events-protocol.md`）。
- 確認の質問は、`sft` が出す（5.4 の名前つき）。拡張機能は、VS Code の確認の画面に写すだけ。画面ごとに確認を作らない（抜けを出さない）。
- 拡張機能には、管理者向けの操作を、今は出していません（未実装）。出すときは、管理者向けの警告（5.6）を、拡張機能でも、赤の警告と確認の組で出す。拡張機能の中で、警告を省く道を作らない。
- ターミナル版のランチャー（6.1）は残す（VS Code を使わない人・拡張機能が動かないときの逃げ道。GitHub Actions の `sft ci` と、同じ中身）。
- **拡張機能の決まり 4 つ**:
  1. **開いただけで、プロジェクトのファイルを書き換えない。** 画面の色や拡張機能の設定は、Git で管理するファイル（`.vscode/settings.json` など）に書かない。保存が要るときは、VS Code の拡張機能用の保存の場所を使う。
  2. **接続先の組織は、古い保存の情報で表示しない。** 表示の前に、今のフォルダの設定から読み直す。確かめられないうちは「確かめています」と出し、前の値や別のフォルダの値を出さない。組織を変える操作の確認の画面には、`sft` がその時に読んだ組織を出す。
  3. **利用状況を、外へ送らない。** 拡張機能にも `sft` にも、利用状況の収集（テレメトリ）を入れない。失敗の情報の自動の送信も作らない。外への通信は、人が使う機能（Salesforce・GitHub・設定した通知など）に必要なものだけにする。
  4. **部品を、勝手に入れたり、更新したりしない。** 足りないもの・古いものは、名前を示して知らせるだけにする。まとめて入れるボタンは作らない。拡張機能が、ほかの拡張機能や sf のプラグインを一緒に入れる形にもしない。
  - 1 と 4 を守るため、**拡張機能が、開いたときや表示の更新で呼んでよいのは、読み取りだけのサブコマンド**にする。`doctor` の直し（`npm install`・フックの入れ直し・`release/` の準備: 2.4.1）は、人が押したときだけ動かす。どれが読み取りだけかは、サブコマンドの表（3.1）に持たせる。
- 配り方: VS Code の Marketplace と、.vsix のファイル（拡張機能の入れ方が制限された会社向け）。

### 6.6 AI エージェントとの連携（MCP）

- `sft mcp` で、`sft` を MCP のサーバーとして動かす（標準入出力。`src/io/mcp-server.ts`。設計: `doc/design/mcp-design.md`）。特定のエージェントに縛らない。使ってよいエージェントは、会社ごとに違うため。
- 出す道具は、AI 操作（`doc/design/ai-operation-design.md`）で AI に許したものだけ。共有の組織（予約名）・本番・管理者向けの操作の拒否は、コマンド側の守りのまま（MCP の印があっても変わらない）。
- 拡張機能があるときは、拡張機能が、この MCP のサーバーを VS Code に登録する（VS Code の `registerMcpServerDefinitionProvider`）。ないときは、エージェントの設定に、利用者が書く。
- **組織を変える操作の「はい」**: 今は、AI の振る舞いの決まりで守っている（`doc/design/ai-operation-design.md`。コマンドは、答えが人のものかを確かめられない）。拡張機能があるときは、AI からの組織を変える操作の確認を、拡張機能の画面で人に出し、AI は答えられないようにする。**仕組みで守れるのは、MCP の経路だけ**。端末を使える AI は、コマンドに答えを渡せるし、sf CLI を直接使えるので、そこは決まりで守る。
- **AI に渡すデータ**: デバッグログや組織のデータには、個人の情報が入りうる。AI に渡してよいかは、会社の規則による。管理者が、SF-TOOLS の設定で「AI に渡さない」を選べるようにする（**未実装**。今は、選べない）。渡すときに何を伏せるかは、これから決める。
- **守りの範囲**: SF-TOOLS が責任を持つのは、**SF-TOOLS を使う場合だけ**（2026-12-21 決定）。素の sf CLI・Salesforce の拡張機能・DX MCP Server（`@salesforce/mcp`。Agentforce Vibes には初めから入っている）など、SF-TOOLS を通らない道具からの操作は範囲外で、止めたい人は、Salesforce の権限などで、各自で閉じる。文書サイトでも、その案内はしない（範囲外の道具の穴に一部だけ触れると、かえって混乱するため）。SF-TOOLS の MCP は、SF-TOOLS にしかない流れ（ターゲットファイル・check → dryrun → deploy・ログの取得・PR）を出す。
- **共有の組織の見分け方**: 共有の組織（本番・staging・develop）は、エイリアスの名前ではなく、**組織 ID** で見分ける（`src/core/shared/org.ts` の `orgLocalReleaseCheck`。GitHub の Variable `SF_ORG_ID_PROD`・`_STG`・`_DEV` と比べる）。GitHub から読めないときは、警告を 1 回出して、名前と種類だけの判定に戻る。`sft metasync` と管理者のセットアップは、対象外。

## 7. 外との出入り（`src/io/`）

### 7.1 コマンドの実行

- `run(cmd, args, options)` 1 つにまとめる: 終了コードで成否を決める・出力をログに残す・時間の上限・**非同期だけ**（6.3）。
- **Windows の `.cmd`**: Node は、安全のための修正（CVE-2024-27980）以降、`.cmd` を、シェルの指定なしでは起動できない。シェル（cmd.exe）を通すと、引数はつなぐだけでエスケープされず、`%` などは確実にはエスケープできない。
- **対策**: npm が作った起動ファイル（`sf.cmd`・`npm.cmd` など）は、中の JavaScript の入口（例: Salesforce CLI の `bin/run.js`）を探して、`process.execPath`（今の Node）で直接起動する。cmd.exe を通らないので安全。探し方は、`PATH` から `sf.cmd` のあるフォルダを見つけ、その下の `node_modules/@salesforce/cli/bin/run.js` を見る。**`.cmd` に書いてある Node の旗（`sf.cmd` は `--no-deprecation`）も、同じく渡す**（`.cmd` を読んで取り出す）。見つからないときは、事実を出して止まる。
- **npm だけは、形が違う**: `npm.cmd` は、同じフォルダの `node_modules/npm/bin/npm-prefix.js` を Node で動かして全体の場所を聞き、その下に `node_modules/npm/bin/npm-cli.js` があれば、そちらを優先する（利用者が npm を別に上げていると、こちらが動く）。sft も、同じ順で探す（どちらも Node の直接の起動で、cmd.exe は通らない）。
- 例外: npm のものでない `.cmd`（VS Code の `code.cmd` など）だけは、cmd.exe を通す。引数は、SF-TOOLS が作った決まった値だけにする（利用者の入力を、そのまま渡さない）。cmd.exe は、Windows の中のもの（`System32\cmd.exe`）を完全な場所で起動し、`NoDefaultCurrentDirectoryInExePath` を付ける。引数に、`& | < > ^ % ! "` と改行、または末尾の `\` があれば、起動しない。利用者のフォルダのパスを渡すときも、この確認を通す。
- 時間切れと中断では、子の子も止める（Windows は `taskkill /T`。macOS・Linux は `ps` で子孫を調べて TERM のあと KILL）。プロセスのグループは分けない（端末の Ctrl+C が子にも届くように）。
- sf の呼び出しは、`sf` を外から呼ぶ。Salesforce の部品（`@salesforce/core`）を直接使う形は、sf のプラグインにするときに考える（11 章）。

### 7.2 差し替えられる作り（テストのため）

- `run`・ファイル・時刻・画面の入出力は、コマンドに「道具の箱」（`Toolbox`）として渡す。テストでは、偽物の箱（`tests/ts/fake-toolbox.ts`）を渡す。
- これで、`PATH` に偽物の実行ファイルを置かずに、sf・gh・git の応答を決めて、テストできる。
- **ただし、`io/run` 自体は、本物の起動を通してテストする**: 偽物の実行ファイル（`.exe`・npm の形の `.cmd` と中の `.js`）を置き、Windows・macOS・Linux の CI で、日本語・空白・記号（`^ & % "`）の入った引数が、そのまま届くことを確かめる。

### 7.3 一時ファイルと中断

- 一時ファイル・一時フォルダは、`try/finally` と、中断（Ctrl+C。6.3）の処理で、必ず消す。Windows の `EPERM` は `src/io/temp-dir.ts` の仕組みを使う。

## 8. テスト

| 層 | 中身 | 道具 |
|---|---|---|
| 中身のテスト | `src/core/` の関数 | `node:test`・`node:assert`（Node 標準） |
| コマンドのテスト | サブコマンドを、偽物の道具の箱（7.2）で動かす。画面・ログ・ファイル・終了コードを見る | 同上 |
| 起動のテスト | `io/run` を、本物の起動で（7.2） | 同上（3 つの OS の CI） |
| 結合テスト | 本物の git ＋ 偽物の sf・gh で、流れを通す | 同上 |
| e2e | 本物の GitHub・Salesforce で、作成・リリース・削除を通す（`tests/e2e/`）。**npm に公開した版（`next`）を、作った force-* に固定して**動かす（4.5）。**安定版の公開の前に 1 回だけ**動かす（ほかに、月 1 回の定期の実行） | `e2e.yml` |
| 版をまたぐテスト | 4.7 の両方の向き: 古い版が書いたものを、新しい版が読める／新しい版が書いたものを、古い版が読める（**未整備**） | 同上 |
| 静的な検査 | `tsc`・Prettier・Biome・雛形とフックと文書に `npx sft` がない・`child_process` が `src/io/` の外にない・`src/core/` が `src/core/` の外を読み込まない・同期の起動がない | CI |
| 公開物の検査 | `npm pack` の中のファイルの一覧が、`tests/ts/pack-files.txt` と**完全に一致**する（許したフォルダの中に紛れ込んだファイルも見つける）。`files` のフォルダの中で Git が追跡しているファイルが、すべて入る（npm が黙って外す `.gitignore` を見つける）。`README.md`（npm の画面に出る）のリンクが、すべて絶対の URL | CI |

- CI（`test-ts.yml`）は、Windows・Linux で、push ごとに全件。macOS は、`main` へ反映する前に、オーナーの Mac で全件（CLAUDE.md 1.3.2）。
- 必須チェック（Ruleset）の名前は、ジョブ名（`check`）に合わせる（CLAUDE.md 1.3.2）。
- 結合テスト・e2e の観点は `doc/design/integration-test-plan.md`。

## 9. 開発の決まり

- TypeScript の型の確認を通す（`strict`）。`any` を使わない（使うときは、理由をその行に書く）。
- `tsconfig.json`: `erasableSyntaxOnly`・`verbatimModuleSyntax`・`allowImportingTsExtensions` と `rewriteRelativeImportExtensions`（読み込みに `.ts` を付ける）・`module: nodenext`（4.4）。
- 外のコマンドは、`io/run` だけが呼ぶ。同期の起動は使わない（6.3）。
- `src/core/` は、`src/core/` の中だけを読み込む（3.3）。
- 実行時の追加のパッケージは、原則なし。使うときは、1 つずつ理由を書いて決める。
- コメントは日本語。各ファイルの先頭に、役割を書く（仕様の正本）。
- 文字コードは UTF-8、改行は LF（`.gitattributes` で固定）。
- 対応する Node: **24 以上**。`sft` の起動の最初に確かめる（古ければ、事実だけを ERROR で出して止まる）。
- `npx sft` を書かない（3.1）。
- 詳細は CLAUDE.md の 2 章。

## 10. 文書

- 文書の 3 階層（コードが正本 → 技術者向け → 一般向け）。`doc/doc-style.md`。
- 正本は、**サブコマンドの定義の表（3.1）**と、各ファイルの先頭のコメント。`--help`・ランチャーのメニュー・`doc/reference/commands.md` は、表から作る（手で写さない）。文書サイトのコマンド一覧は手書きで、コマンド名とオプションの実在を `docs-facts.test.ts` が検査する。
- `doc/doc-stamps.txt` の仕組み（正本が変わったら、文書を見直す）。
- 文書サイト（`site/`）の使い方の説明は、`sft` の形で書く。PowerShell の実行ポリシーの案内（4.2）・推奨の端末（6.2）も載せる。

## 11. 将来

- **sf のプラグイン**: `src/core/` をそのまま使い、`src/commands/` を oclif のコマンドに差し替える。`sf` の中で動くので、`sf` を呼ぶたびの起動（1〜2 秒）がなくなる。配り方は `sf plugins install`。フックのように、何度も呼ぶものは、`sft` のまま（sf の起動の費用が、毎回かかるため）。
- **Cloudflare**: `src/core/` を Workers で使う。境界の決まり（3.4）を守る。
- **ほかの道具から取り入れる候補**。どれも、一方通行の決まり（1.3）と、ターゲットファイルで人が対象を決める決まりは変えない:
  1. **本番で、変更に関係するテストだけを動かす**: ターゲットファイルの Apex クラスから、テストのクラスを見つけて、`--tests` に渡す。見つからないときは、今と同じ動きにする（止める側）。
  2. **組織の側の変更を、上書きしないかの警告**: リリースの検証（wf-validate）で、対象の部品が、前のリリースのあとに組織の側で変えられていないかを比べ、PR に警告を出す。`sft metasync` の取り込みの記録が使える。
  3. **フローの変更を、色分けして PR に出す**: フローの XML の差を、追加・削除・変更の図にして、PR のコメントに出す。
  4. **デプロイのエラーの、よくある原因と直し方の表**: Salesforce が返すエラーの文と、日本語の説明・直し方の表を持つ。AI に渡す前に、まず表で答える。
  5. **組織の監視の項目を足す**: ガバナ制限・セキュリティの検査・使っていないメタデータ・非推奨の API。`sft metasync` の定期の実行に、読み取りだけの検査として足す。
- 取り入れないもの（考え方が違うため）: Git Flow の hotfix（main への直接の直し）・git の差分による自動の削除・版を固定しない運用（`latest` に追従）。

## 12. 危険と対策

| 危険 | 対策 |
|---|---|
| `npx sft` が、npm の別人の `sft` を入れて実行する（CI では確認なしで入る。secrets のある環境で動く） | `npx` を、どこでも使わない。入れた場所を直接呼ぶ。静的な検査で禁止を確かめる（8 章） |
| Windows の `.cmd`・端末・パスの癖 | 中の JS を直接起動する（7.1）・起動のテスト（7.2） |
| ブランチごとに版が違って壊れる | 4.7 の凍結と、版をまたぐテスト（8 章） |
| 版の更新が、一方通行を飛ばす | `sft project upgrade` と、対象が空でも印を求める規則（4.3） |
| npm の公開の手違い（秘密情報の混入など） | `files` で許すものだけ・公開物のファイルの一覧の完全一致の検査（8 章） |
| 開発中の版が、全員に届く | 開発中の版は `next` の札だけ。`latest` は、安定版の正式公開のときだけ（4.5）。公開は、TAMAさんの指示と、npm の承認があったときだけ |
| 版の固定をすり抜けて、別のプログラムが動く | 作業ツリー（一番上は git に聞く）の中だけを使う・版の形・入手元・名前を確かめ、違えば止まる（4.2）。リポジトリに含めて配られた `node_modules` は見抜けない（信頼しないリポジトリで `sft` を動かさない） |
| e2e で確かめた物と、公開する物が違う | e2e は、公開した版を入れて動かす（4.5）。公開物の完全一致の検査（8 章） |
| npm のアカウントの乗っ取り | 2 段階認証を必須にする。トークンを置かない（公開は、TAMAさんのブラウザの承認） |
| 端末でないときに、秘密の入力が画面に出る | 受け付けない（5.5） |
| フックで `node` が見つからず、コミットが止まる | 探す順番（5.7）。止まったときの文面で、事実を示す |
| PowerShell の実行ポリシーで `sft.ps1` が止まる | 文書サイトの案内（4.2） |
| AI が、SF-TOOLS を通らない道具（DX MCP Server・sf CLI など）で組織を変える | 範囲外（SF-TOOLS の守りは、SF-TOOLS を使う場合だけ。6.6）。共有の組織・本番は、GitHub の側（一方通行・Ruleset）でも守っている |
| エージェント側の「毎回許可」で、確認が素通りになる | 組織を変える操作の確認は、拡張機能の画面で人に出す（6.6） |
| AI に、個人の情報を含むログが渡る | 管理者の設定で止める案（**未実装**）。今は、会社の規則に従って、利用者が判断する。伏せる範囲は、これから決める（6.6） |
| 拡張機能と `sft` の版が合わない | 拡張機能は中身を持たず、固定の版の `sft` を呼ぶ。やり取りの形に版を付ける（6.5） |
