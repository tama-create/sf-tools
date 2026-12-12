# sf-tools の作り直しの仕様書（TypeScript・npm）

> **ステータス: レビュー承認済み・決定済み（2026-11-29）。段階 0〜2 は完了（2026-12-05。進み具合・残りは `doc/design/rebuild-coverage.md`）。段階 3 以降は、コードは移し済みで、実機の確認と案内文の直しが残る。** 独立したエージェントのレビュー 4 回で承認された（16 章）。12 章の決めることは、2026-11-29 に TAMAさんが推奨どおりに決めた。15 章の未確認の事項は、段階 0 で解く条件とする。**2026-11-30 の追記（まだレビューしていない）:** VS Code の拡張機能と AI エージェントとの連携（6.5・6.6・段階 7・D18〜D20）と、ほかの道具から取り入れる候補（13 章）。sfdx-hardis（VS Code の画面と段階の上げ方を持つ無料の道具）と比べ、考え方（一方通行・削除を人が明示・版の固定）が違うため、自分で作る計画のままにした（比べた表は sf-private にある）。**2026-12-01:** sfdx-hardis を実際に試し、プラグインのソースの一部も読んで、この判断を変えないことを確かめた。1.4（強みと向く相手）と、6.5 の拡張機能の決まり 4 つを足した（まだレビューしていない）。段階 0 を始め、4 回目まで作った。5 回目（npm への公開と検証用のプロジェクト）の進め方を決めた（4.5 の「当面の進め方」。D21〜D23）。2026-12-01 の独立レビュー（TypeScript 版の段階 0 の 1〜4 回目と、承認後の追記）は、指摘を直して、5 回の確認で承認された（16 章の 5〜9 回目）。段階 0（11.2）の前に、TAMAさんが npm のアカウント（2 段階の認証つき）を作り、`@tama-create` の名前の範囲を取る（D1）
> 経緯: 2026-11-28 の会話で決めた。Bash は遅く（特に Windows の Git Bash）、長いシェルスクリプトは人が読めず、引き継げない。公開前の今が、作り直すのにいちばん良い時期。今のものを残すことにはこだわらず、時間をかけても、いちばん良い形にする。TypeScript は、今後の Cloudflare での開発とも、方向が合う。
> この文書は、同じ日に書いた「少しずつ TypeScript に移す」案（`doc/ts-migration-design.md`。コミットせずに破棄）を置き換える。

## 1. 概要

### 1.1 目的

| 目的 | 中身 |
|---|---|
| 誰でも読めて、直せる | TypeScript だけで書く。型で、関数の入出力が読める。Salesforce の開発者（LWC を JavaScript で書く人たち）が、そのまま読める |
| 外の人が使い始めやすい | どの端末（PowerShell・Windows Terminal・VS Code・Mac のターミナル）からでも動く。Git Bash を必須にしない |
| 版がある | 「1.4.0 で直った」「1 つ前の版に戻す」ができる |
| 速い | Windows で、小さなコマンドを何度も起こす費用をなくす |
| 将来に広げられる | 中身を、sf のプラグインや Cloudflare Workers でも動かせる形にしておく |

### 1.2 会話で決めたこと

1. **言語は TypeScript だけ。** シェルスクリプトはなくす（git のフックも、TypeScript を呼ぶ数行だけにする: 5.7。GitHub Actions の yml の中のシェルも、`sft ci` に移す: 4.6）
2. **コマンドでも打てて、ランチャーでもまとめて使える。** ランチャーは、コマンドを並べた画面にすぎない（3.1）
3. **今のものを残すことにはこだわらない。** ただし、今のものに詰まった、実機で踏んで直した知恵（Windows の癖・sf-metasync の削除の守り・一方通行のリリースなど）は、テストと設計書を仕様として、漏らさず引き継ぐ（2.4・11.4）
4. **期限はない。** 時間をかけても、いちばん良い形にする
5. **Salesforce CLI などの自動の更新はしない**（2026-11-29）。今の `sf-refresh.sh` の、24 時間ごとに裏で `sf-update-cli.sh` を起こす動きは、なくす。更新は `sft update-cli` を人が単独で動かし、何が更新されたかを見る。ランチャーは「更新があります」を表示するだけ（4.3）

### 1.3 変えないこと（大原則）

- **開発物は一方通行**（開発環境 → develop → staging → main に、同じものを順に上げる）。`doc/design/one-way-promotion-design.md` の規則（R0〜R3）を、そのまま引き継ぐ。**sf-tools の版の更新も、同じ道を通す**（4.3）
- **安全の守り**: 管理者向けの警告と確認・本番への操作の確認・削除の安全ガード（名前の形式・オーナーの一致）・秘密情報の検査。緩めない
- **自動の失敗の通知・送信は作らない**（ログをもらい、同じ版で再現する運用）
- **force-* は Windows と macOS が対象**（WSL は対象外）。Linux は GitHub Actions の上で動く

### 1.4 強みと向く相手（2026-12-01）

**一言でいうと: AI や不慣れな人が使っても、リリースの順番と本番が壊れにくい。** 機能の多さでは競わない。**機能を足すか迷ったら、この一本道を強くするかで決める。**

| 強み | 中身 | 今の状態 |
|---|---|---|
| 一方通行を仕組みで強制 | 同じコミットを、順に上げる。緊急の直しも例外にしない。前の段階を通っていないものは、組織への反映で止まる（GitHub の Ruleset が使えない組織では、PR のマージそのものは止められない） | 今のシェル版にある |
| 危ない操作を止める | 手元から本番・共有の組織へ反映しない（通常の実行で。今のシェル版の拒否は、GitHub Actions で動いているという目印があると省かれる作りで、手元で目印を偽ると働かない）。削除は人が対象を指定する | 今のシェル版にある |
| 確認で止まる | AI 操作（`SF_TOOLS_AI=1`）では、確認が要るところで止まる。**ただし、これは仕組みで破れない守りではない**: 答えが人のものかは、コマンドには確かめられない（AI も答えを渡せる）し、確認を省く指定も一部にある（呼び出し元で確認済みの印・`-y`・GitHub Actions の目印）。人に聞くこと・省く指定を勝手に使わないことは、AI の振る舞いの決まりで守る（`doc/design/ai-operation-design.md` 11.2） | 今のシェル版にある |
| AI がログを読んで直せる | デバッグログを裏で自動で取り、AI に読ませる（**いちばん特徴になる点**） | 今のシェル版にある |
| 最初の準備が自動 | GitHub・ブランチ・鍵・JWT の認証まで、`sf-project` が進める | 今のシェル版にある |
| 版の固定・VS Code の画面・MCP・組織を変える「はい」は人だけ | 4.2・6.5・6.6・D20 | **まだない**（できるまで、強みに数えない） |

| 向く相手 | 向かない相手 |
|---|---|
| AI を使いたいが、本番を壊されたくないチーム。経験の浅い人が混じるチーム。手順の例外を認めたくない現場 | 緊急の直しを本番へ直接入れたいチーム。組織の監視や文書の作成まで、1 つの道具で済ませたいチーム |

- **弱いところ**: 機能の数と実績は、長く公開されている道具にかなわない。VS Code の画面は最後の段階（段階 7）。支えるのは 1 人で、外の利用者はまだいない。実機の確認は Developer Edition が中心
- **分かっていないこと**: この強みを欲しがる人が、どれだけいるか。比べて分かったのは設計の違いで、需要ではない。外の人に使ってもらう前に、早い段階で 1〜2 人に見せて、反応を聞く（今のシェル版でも、一方通行とログは見せられる）。「例外がない」は短所にも見えるので、緊急の直しを本番まで通す時間を測って示す
- 比べた範囲: 中まで調べたのは sfdx-hardis だけ（解説と、2026-12-01 の短い試し・ソースの一部）。**「ほかの道具にはない」とは言わない**

## 2. 今の sf-tools（作り直しの出発点）

### 2.1 機能の一覧と、新しい名前（案）

コマンドは 1 つ（`sft`。12 章の D2）にまとめ、今の 20 本は、サブコマンドにする。

| 今 | 新しい名前（案） | 使い手 | 中身 |
|---|---|---|---|
| `sf-start.sh` + ランチャー | `sft`（引数なし） | 人 | 組織に接続し、手元の準備（`doctor`）をして、ランチャーを開く |
| `sf-refresh.sh` | `sft doctor` | 人・`sft` の起動時 | 手元の準備と確認（2.4 の表） |
| `sf-check.sh` | `sft check` | 人・AI・フック | リリースの対象のファイルの確認 |
| `sf-dryrun.sh` | `sft dryrun` | 人・AI | 検証だけのリリース |
| `sf-deploy.sh` | `sft deploy` | 人・AI | 開発環境へのリリース |
| `sf-release.sh` | `sft release` | Actions（内部） | リリースと検証の本体 |
| `sf-push.sh` | `sft push` | 人・AI | コミットしてプッシュ |
| `sf-pr.sh` | `sft pr` | 人・AI | 次の段階へ PR を出す |
| `sf-promote-check.sh` | `sft promote-check` | Actions・フック | 一方通行の確認 |
| `sf-job.sh` | `sft job` | 人・AI | 作業用のブランチと、手元の準備 |
| `sf-switch-org.sh` | `sft switch-org` | 人 | 接続する組織の切り替え |
| `sf-log.sh` | `sft log` | AI・`sft` の中の取得役 | デバッグログの取得と、AI 向けの要約 |
| `sf-metasync.sh` | `sft metasync` | Actions・管理者 | 組織のメタデータを Git に同期 |
| `sf-update-cli.sh` | `sft update-cli` | 人（単独） | npm・Salesforce CLI・Git の更新。自動では動かさない（1.2 の 5） |
| `sf-hook.sh`・`sf-unhook.sh` | `sft hook install`・`sft hook remove` | 人・`doctor` | git のフックの入れ替え |
| `phases/hook/precommit.sh`・`prepush.sh` | `sft hook run pre-commit`・`pre-push` | git | フックの本体 |
| （yml の中のシェル） | `sft ci <手順>` | Actions | ワークフローの中の処理（4.6） |
| `sf-project.sh`（`--add-tier` などを含む） | `sft project create`・`add-tier`・`remove-tier`・`reconnect`・`status`・`verify` | 管理者 | プロジェクトの作成と保守 |
| （新設） | `sft project upgrade <版>` | 管理者 | force-* の sf-tools の版を上げる（4.3） |
| `sf-update-secret.sh` | `sft project update-secret` | 管理者 | GitHub の JWT の認証情報の更新 |
| `sf-update-workflows.sh` | `sft project update-workflows` | 管理者 | ワークフローを雛形に合わせる（`upgrade` の一部にもなる） |
| `sf-test-types.sh` | `sft admin test-types` | 管理者（開発者） | メタデータの種類ごとの、リリース・削除の可否の確認 |

### 2.2 引き継ぐ約束

| 約束 | 正本（今） | 新しい形 |
|---|---|---|
| 一方通行のリリース | `doc/design/one-way-promotion-design.md` | そのまま。版の更新の PR の規則を足す（4.3） |
| AI 操作（確認待ちで止まる・答えの渡し方・質問の名前） | `doc/design/ai-operation-design.md` | 5.4。質問の名前の一覧は、11.4 の表の必須の項目 |
| AI 向けの手順書 | `doc/ai-dev-loop.md`（force-* の `CLAUDE.md`・`AGENTS.md` が `@~/sf-tools/doc/ai-dev-loop.md` で読む） | 公開物に入れる（4.1）。読み込む場所を、force-* に入れた版の中のパスに変える（版に合った手順書になる） |
| デバッグログ | `doc/design/sf-log-design.md` | 中身はそのまま。取得役の動かし方は 6.3 |
| sf-metasync の検知・指紋・削除の守り・秘密情報の検査 | `doc/design/sf-metasync-redesign.md`・`lib/metasync.js` | そのまま（`lib/metasync.js` はすでに Node） |
| 段階の増減（`branches.txt`） | `doc/design/tier-scaling-design.md` | そのまま |
| セットアップの画面の流れ・途中からの再開 | `doc/design/wizard-ux-design.md`・`phases/project/` | そのまま（画面の部品は 6 章。再開は 2.4） |
| メタデータの種類の表 | `config/*.txt` | そのまま（読み方だけ TypeScript に） |
| force-* の雛形 | `templates/` | 中身はそのまま。`sf-start.sh`・`sf-restart.sh` の入口はなくし、`sf-tools/package.json` を足す（4.2） |
| 環境変数と、force-* の Actions の Variables | 各コマンドの冒頭コメント・雛形の yml（`SF_METASYNC_*`・`SF_RESERVED_ORG_ALIASES`・`SF_TOOLS_BRANCH` など） | 一覧を 11.4 の表で作り、引き継ぐか・名前を変えるか・なくすか（`SF_TOOLS_BRANCH` は 4.6）を 1 つずつ決める |
| 終了コード | 各コマンドの冒頭コメント | コマンドごとに持つ（5.1） |

### 2.3 やめるもの

| やめるもの | 理由 | 代わり |
|---|---|---|
| `git clone` で `~/sf-tools` に置く配り方 | 版がなく、戻せない | npm（4 章） |
| `sf-refresh.sh` の毎回の `git pull`（全員に、すぐ届く） | 何が変わったか分からず、戻せない | force-* ごとに版を固定し、更新は `sft project upgrade` で一方通行に上げる（4.3） |
| 24 時間ごとの、裏の `sf-update-cli.sh` | 何が更新されて動きが変わったか、分からなくなる（1.2 の 5） | `sft update-cli` を人が単独で動かす。ランチャーが「更新があります」と出す |
| Bash 3.2・GNU と BSD の差の決まり（CLAUDE.md 2.2） | シェルがなくなる | 9 章の決まり |
| `PATH` に偽物のシェルを置くテスト | Windows の Node から起動できない | 外のコマンドを差し替えられる作り（7.2） |
| `run` ラッパーの手書きの例外コメント | シェル特有の決まり | 外のコマンドは、すべて `io/run` を通す（検査はテストで: 9 章） |
| Dependabot（検討して、採らない） | develop から切られるので一方通行に合わない・Dependabot の PR では secrets が読めず、検証が動かない・ワークフローの yml を一緒に変えられない | `sft project upgrade`（4.3） |

### 2.4 今の手順の行き先

#### 2.4.1 `sf-refresh.sh`（`sf-start.sh` が毎回、裏で呼ぶ）

| 今の手順 | 新しい行き先 |
|---|---|
| 1. sf の確認（npm 版か。警告のみ） | `sft doctor`（警告のみ。今と同じ） |
| 1. Java 17 以上の確認（警告のみ・成功は 24 時間省略） | `sft doctor`（今と同じ） |
| 2. `~/sf-tools` の `git pull` | なくす（版の固定: 4.2） |
| 3. `metadata.txt`・`branches.txt` がなければ中断 | `sft` の起動の最初（ないときは事実を出して止まる。今と同じ） |
| 4. フックの設置（`sf-hook.sh`） | `sft doctor`（入っている版と違うフックなら、入れ直す） |
| 5. `release/`・`release/<ブランチ>/`（deploy-target.txt・remove-target.txt・README.md）・`branch_name.txt` の準備 | `sft doctor`（今と同じ。main では作らない） |
| 6. `.gitmessage` と `commit.template`（sf-project のときだけ） | `sft project create` |
| 7. `npm install`（ロックファイルの時刻を比べる） | 2 つに分ける: sf-tools は、`sft` が入っている版と固定の版を比べる（4.2）。LWC の部品（force-* の `package.json`）は、`sft doctor` が今と同じ比べ方で `npm install` する |
| 8. 24 時間ごとの裏の `sf-update-cli.sh`・途中で切れたロックの回復 | 自動の更新はなくす（1.2 の 5）。途中で切れた入れ替えの跡の表示（今の `check_sf_cli` の印）は、`sft doctor` と `sft update-cli` に残す |

#### 2.4.2 `sf-project.sh` の、途中からの再開と自分の更新

- 今は、途中の進み具合を `.sf-init*.progress` に残し、次に「続きをやる」で再開する。始める前に、sf-tools を最新にして、動かし直す（`SF_INIT_RESTARTED`）
- 新しい形: 進み具合の記録に、**sf-tools の版を書く**。再開のときに、版が違えば、事実を出して止まる（違う版で、途中から続けない）。自分の更新はしない（管理者が、全体の `sft` を、決まった版で入れる: 4.2）

## 3. 全体の形

### 3.1 コマンドの体系

```
sft                         ← 引数なし: 組織に接続して、ランチャーを開く（人は、ほぼこれだけ）
sft deploy                  ← コマンドでも打てる（ランチャーの項目と、同じもの）
sft ci release --json       ← GitHub Actions 向け（確認なし・結果を JSON で返す）
sft deploy --ai --answer deploy.force=y   ← AI 向け（5.4）
sft deploy --events          ← 画面（VS Code の拡張機能）向け（6.5）
sft mcp                     ← AI エージェント向けの MCP のサーバー（6.6）
sft --help / sft deploy --help
```

- 引数の読み取りは、Node 標準の `node:util` の `parseArgs`（追加のパッケージなし）
- サブコマンドの定義（名前・説明・オプション・使い手・終了コード・確認の質問の名前）は、1 つの表にまとめる。`--help`・ランチャーのメニュー・文書サイトのコマンド一覧を、そこから作る（10 章）
- **`npx sft` は、どこでも使わない**（14 章。npm の `sft` は別人のパッケージ）

### 3.2 3 つの使い手

| 使い手 | 入口 | 確認 | 出力 |
|---|---|---|---|
| 人 | ランチャー・コマンド | 画面で聞く | 色つきの文 |
| AI（Claude など） | コマンド（`--ai`） | 確認待ちで止まる（終了コード 20）。答えは `--answer` で渡す | 文。最後に、結果の要約 |
| GitHub Actions | `sft ci ...`（`GITHUB_ACTIONS=true` でも同じ扱い） | 聞かない（例外は 5.6） | 文と、`--json` |

- VS Code の拡張機能は、「人」の別の画面。中身は持たず、ランチャーと同じく `sft` を呼ぶ（6.5）
- AI は、コマンド（`--ai`）のほかに、MCP からも呼べる（6.6）。どちらも、確認と拒否の決まり（5.4・`doc/design/ai-operation-design.md`）は同じ

### 3.3 フォルダの形

```
src/
├── core/        ← 判定・変換（純粋な関数）。Node 専用の機能（node:fs・node:child_process など）を使わない
│                  → テストしやすい・sf のプラグインや Cloudflare Workers でも動く
├── io/          ← 外との出入り（コマンドの実行・ファイル・ログ・画面・時刻）。外のコマンドを呼ぶのは、ここだけ
├── commands/    ← サブコマンドの入口（引数・core と io をつなぐ・終了コード）。1 サブコマンド 1 ファイル
├── ui/          ← ランチャー・確認・入力・セットアップの画面の部品
└── cli.ts       ← `sft` の入口（版の受け渡し: 4.2・サブコマンドの表を読んで振り分ける）
templates/       ← force-* の雛形
config/          ← メタデータの種類の表など
doc/ai-dev-loop.md ← AI 向けの手順書（公開物に入れる）
tests/           ← 8 章
bin/sft.js       ← 凍結した入口（`package.json` の `bin` が指す。yml とフックは、ここを呼ぶ: 4.7）
dist/            ← ビルドの結果（公開用。Git には入れない）
```

### 3.4 Cloudflare との境界

- `src/core/` は、Node 専用の機能を使わずに書く。そうすれば、同じ関数を、将来 Cloudflare Workers でも動かせる（ウェブの画面・外から sf-metasync を起こす仕組みなど）
- **Salesforce の組織の認証情報（JWT の鍵・アクセストークン）は、Cloudflare に置かない。** 今までどおり、手元と GitHub の secrets だけ
- ただし、Cloudflare から GitHub のワークフローを起こすには、**GitHub のトークン（Actions の書き込みの権限）が要る**。この権限は、過去の wf-release の「Re-run jobs」もできる（今の決まりでは、Re-run がリリースのやり直しの正規の手段: `doc/design/one-way-promotion-design.md`）。Cloudflare に置くトークンは、対象のリポジトリの Actions の書き込みだけに絞り、Re-run で何ができてしまうかを、その別の設計書で扱う
- 今回の作り直しの中では、Cloudflare 向けのものは作らない。境界の決まり（`core` に Node 専用の機能を入れない）だけを守る

## 4. 配り方と版

### 4.1 npm のパッケージ

- 名前: **`@tama-create/sf-tools`**（12 章の D1）。`sf-tools`・`sft` は、npm で、他の人がすでに使っている（2026-11-28 に確認）。`@tama-create` の名前の範囲が取れるかは、段階 0 の前に確かめる
- 公開には、npm のアカウントが要る。**アカウントは、TAMAさんが作る。2 段階認証を必須にする**
- 公開するのは `bin/sft.js`（凍結した入口: 4.7）・`dist/`（JavaScript）・`templates/`・`config/`・`doc/ai-dev-loop.md` だけ（`package.json` の `files`。8 章の「決めた一覧」も、これと同じにする）
- **段階 2 で雛形と設定を作り直すまでは、公開するのは `bin/sft.js` と `dist/` だけ**（D23。シェル版の `templates/`・`config/` を配らない）。npm は `README.md` と `LICENSE` を必ず入れるので、npm の画面の説明は、しばらくシェル版の README になる
  - **2026-12-05 の変更**: `1.4.0-dev.2` で、`sft metasync` が「`lib/metasync.js` が見つかりません」で失敗した（`force-test-ts` の実機）。`lib/`・`config/`・`templates/` を公開物に入れていなかったため。`1.4.0-dev.3` から、`files` に `lib/apexlog.js`・`lib/metasync.js`・`lib/typecheck.js`・`lib/package.json`・`config/`・`templates/` を足した（`templates/` は、いまはシェル版の雛形。入れ替えは、段階 2 の最後）。`tests/ts/pack.test.ts` が、`src/io` が `../../` で指す先が、すべて公開物に入ることを確かめる

### 4.2 入れ方（force-* ごとに版を固定する）

| 場面 | 入れ方 |
|---|---|
| force-* の中 | **`sf-tools/package.json` と `sf-tools/package-lock.json`（sf-tools 専用。Git に入れる）**に、版を固定して書く。入れるのは `npm ci --prefix sf-tools`。force-* の `package.json`（LWC の jest・eslint・prettier など）とは分ける |
| 毎日の起動 | どこからでも `sft`（全体に入れた `sft`: `npm install -g @tama-create/sf-tools`）。カレントが force-* なら、その中の版に処理を渡す（下記） |
| 新しいプロジェクトを作る（管理者） | 全体に、決まった版を入れてから `sft project create`。作った force-* には、同じ版を固定する |
| GitHub Actions | `npm ci --prefix sf-tools` のあと、入れた場所の `cli.js` を `node` で直接呼ぶ（4.6）。`git clone` も `npx` もしない |

**sf-tools 専用の場所に分ける理由**
- 雛形の `.gitignore` は、force-* の `package-lock.json` を無視している。force-* の `package.json` に入れると、`npm ci` が動かない
- 分けておけば、Actions は LWC の重い部品を入れずに済む（テスト用の組織の Actions の無料枠は、すでに 2 回尽きている）。LWC の部品の更新で、sf-tools のロックファイルがコンフリクトすることもない

**全体の `sft` から、force-* の中の版に処理を渡す**
1. 今いる場所から、**Git の作業ツリーの一番上まで**で、`sf-tools/package.json` の依存に sf-tools があるフォルダを探す。それより上の固定は使わない（上の階層に置かれたプログラムを、確認なしで動かさないため）。一番上は git に聞く（`git rev-parse --show-toplevel`。`.git` という名前があるだけでは信じない。ほかの利用者が持つリポジトリは、git の `safe.directory` の確認で失敗する見込み: 未確認）。git の中でなければ固定なし。**git に聞けない・ほかの理由で失敗する・返った一番上が今の場所の上にないときは止まる**。git の指定の環境変数（`GIT_DIR`・`GIT_WORK_TREE`・`GIT_COMMON_DIR`・`GIT_CEILING_DIRECTORIES`）は、消して聞く。場所は、ジャンクションやリンクをたどった実際の場所で比べる。固定は、`dependencies`（か `devDependencies`）に `1.2.3` の形で書き、`package-lock.json` の版が同じで、入手元（`resolved`）が npm の公式の置き場のその版の包み（完全一致）で、`integrity` があること。入っているパッケージの名前も確かめる。**どれか 1 つでも違えば、自分の版で動かずに止まる**
2. 固定した版が入っていない・違う・npm が入れ終えていない（`node_modules/.package-lock.json` にない）ときは、事実を出して、`npm ci --prefix sf-tools --ignore-scripts` を動かす（確認つき。AI と Actions のときは止まる）。**中の版を直接起動して違うとき（Actions・フックの呼び方: 4.6・5.7）は、聞かず・入れずに止まる**（入れ直しても、読み込み済みの古いコードが動き続けるため）。どの呼び方でも、入れ直した回に、入った版の入口が動いている自分と同じなら、動かさずに止まる
3. そろったら、**同じプロセスの中で**、入っている版の入口を `import(pathToFileURL(...))` で読み込んで渡す（Windows で Node を 2 回起こさない。`C:\` のパスは、そのままでは `import()` に渡せないため、file URL にする）
4. **force-* の中で、固定した版と違う版のまま動くことはない。** 全体の `sft` が自分で動くのは、固定のない場所（`project create`・`--help`・`--version`）だけ
5. 全体の `sft` と、中の版との受け渡しの約束（入口の名前・引数の形）は、凍結する（4.7）

**Windows**: npm が `sft.cmd` と `sft.ps1` を作るので、PowerShell・コマンドプロンプト・Git Bash のどれからでも打てる。ただし、Windows の既定の実行ポリシー（Restricted）では、`sft.ps1` が「スクリプトの実行が無効」で止まる。文書サイトに、`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` の案内と、`sft.cmd` で呼ぶ案内を書く

**受け渡しの約束（約束の版 1。凍結する）**: 渡す側は、中の版の入口を同じプロセスで読み込む。読み込まれた入口は、`process.argv` の引数で動き、終了コードを `process.exitCode` に入れてから、読み込みを終える。渡す側は、環境変数 `SFT_DELEGATED` に「約束の版|渡す先の入口」（例: `1|C:\…\bin\sft.js`）を入れる。受けた側は、この環境変数をすぐ消し（子のプロセスが版の確認を飛ばさないように）、**もう一度は渡さない**。宛先が自分でなければ止まる（Windows は大文字・小文字を区別しない）。約束の版が大きくなっても、宛先が自分なら受ける。**この印には、あとから項目を足さない**（`|` のあとは、全部が宛先。ほかに渡すものができたら、別の環境変数にする）

**残る危険**: 固定の確認は、`package.json`・ロックの記録・名前を見るだけで、`node_modules` の中のファイルそのものは確かめない。リポジトリに `node_modules` を含めて配られると、見抜けない。信頼しないリポジトリの中では `sft` を動かさない（git のフックと同じ扱い）

### 4.3 更新（`sft project upgrade`）

> **実装の状況（2026-12-05）**: `sft project upgrade <版>` は、package.json とロックの書き換えまで作った（コミットしない・ワークフローは書き換えない）。下の `--finish` の受け渡しは、まだ作らず、続きの手順（`npm ci` → `sft project update-workflows` → `sft push`）を案内している。

- **force-* の sf-tools の版は、管理者が `sft project upgrade <版>` で上げる。** 今の `sf-update-workflows.sh` と同じ道を通す:
  1. main から作業ブランチを切る（今の `sf-job` と同じ）
  2. `sf-tools/package.json`・`package-lock.json` と、その版の雛形のワークフロー（`.github/workflows/`）・`sf-tools/config` の追加分を、同時に更新する（版とワークフローがずれない）
  3. feature の PR として、develop → staging → main の順に上げる（一方通行。各段階の Actions は、その段階のブランチの版で動く）
- **どの版のコードが、何をするか**（版の受け渡しの約束。4.7）:
  1. force-* に固定した**古い版**が、`sf-tools/package.json` とロックファイルを新しい版に書き換え、`npm ci --prefix sf-tools` で入れる
  2. 古い版は、入れた**新しい版**の `sft project upgrade --finish`（仮の名前）に、処理を渡す
  3. 新しい版が、自分の雛形でワークフロー・`sf-tools/config` の追加分を更新し、形を変える移し方の手順（4.7）を行い、コミットする
  - 古い版は、新しい版の雛形も移し方も知らないので、1 で手を引く。1 と 2 の約束（書き換えるファイル・`--finish` の名前と引数）は、凍結する
- **一方通行の規則の追加（`doc/design/one-way-promotion-design.md` に足す）**: 今は、リリースの対象（deploy-target）が空の PR には、R0〜R3 を確かめない。これでは、版の更新の PR が、develop を飛ばして main に入れられる。**sf-tools の版（`sf-tools/package.json`・ロックファイル）と `.github/workflows/` を変えた PR には、対象が空でも、前の段階を通った印を求める**（印の形は、段階 2 で、R1 の印の仕組みに合わせて決める）
  - 対象に `sf-tools/config/` は含めない。`branches.txt` は「main のものが唯一のスイッチ」で、`--add-tier`・`--remove-tier` は main を変える PR を作る（`doc/design/tier-scaling-design.md`）。段階を外す・足す PR に、前の段階の印を求めると、手順が成り立たない。`branches.txt` は、tier-scaling の決まりのまま。`metadata.txt` の手での変更を対象にするかは、段階 2 で別に決める
- 人が新しい版に気づく場所: ランチャーが「sf-tools の新しい版があります（今 1.3.0 → 1.4.0）」と表示する（自動では入れ替えない）。npm に問い合わせるのは 1 日 1 回まで
- Dependabot は使わない（2.3）

### 4.4 ビルド

- 開発中: `.ts` を、そのまま Node で動かす（Type Stripping。Node 22.18 以降で既定で有効・警告なし。2026-11-28 に、Node 24.14 で、警告なしで動くことを確認した。機能の分類は、まだ「実験中」）
- 公開: `tsc` で JavaScript に変換して `dist/` に置く。**Node は、`node_modules` の中の `.ts` を変換なしでは動かさない**ので、公開物は JavaScript にする必要がある
- 直接動かすことと、変換して公開することを両立する `tsconfig.json` の設定（9 章）: `erasableSyntaxOnly`・`verbatimModuleSyntax`・読み込みに `.ts` を付ける・`rewriteRelativeImportExtensions`（TypeScript 5.7 以上）・`module: nodenext`
- 型の確認（`tsc --noEmit`）と、書き方の検査・整形（Biome）は、開発と CI だけ（12 章の D5）

### 4.5 版の付け方と公開（今の rr）

- 版は、意味のある番号の付け方（semver: 壊す変更は 2.0.0、機能を足したら 1.4.0、直しは 1.3.1）。変更の記録（`CHANGELOG.md`）を、リリースごとに書く
- **試しの版（開発中）**: `development` の CI が緑のコミットから、`1.4.0-dev.N` を、npm の `next` の札（dist-tag）で公開する。e2e と、検証用の force-*（4.6）は、これを固定して使う。最初の 1 回を除き、`latest` は変えない
- **当面の進め方（2026-12-01 決定。D21）**: 段階 2 までは、**試しの版も、公開の待ちに置くだけ（`npm stage publish`）にして、TAMAさんが npm の 2 段階認証で承認したときに公開する**。ワークフローは、人が手で起動する（`workflow_dispatch`）。mm は公開を起こさない。理由: 公開は取り消しにくく、同じ版の番号は二度と使えない（取り消せるのは、原則 72 時間以内）。今は mm を AI の判断に任せている。**守りは、手で起動することではなく、npm での承認**（手での起動は、AI もコマンドでできる）。自動の公開にするかは、段階 2 でもう一度決める（その場合は、下の「この形で守れること」の穴を扱い直す）
- **最初の公開（0-5 の前に確かめ直す）**: 公開元の登録の前に、パッケージが要るかと、最初の版を待ちに置けるか（仮の版 `0.0.0-stage` ができる・npm 11.15.0 以上が要る、という情報がある。手元は 11.14.1）は、**未確認**。最初の版には、`--tag next` を付けても `latest` の札も付くと考えられる（未確認）。この場合は「`latest` は段階 6 まで出さない」の例外として、正式の版を出すまで `latest` が試しの版を指すことを受け入れ、公開の直後に札を確かめて、必要なら、開発中であることを非推奨の知らせ（`npm deprecate`）で示す。公開の前に、CI が緑のコミットの新しい clone で `npm run check` を通し、包みの中身を目で確かめる（`package.json` の `prepublishOnly` でも `npm run check` を動かす）
- **正式の版（今の rr）**: `development` → `main` へ PR → マージ。公開のワークフローは、次をすべて満たすときだけ、npm に `latest` で公開する:
  1. 版のタグのコミットが、main に入っている
  2. そのコミットで、CI が緑
  3. e2e が、**同じ中身の**試しの版で緑（今の「rr の前に e2e」と、`tests/e2e/needs-e2e.sh` の考えを引き継ぐ）。rr は `--merge` なので、main のマージのコミットは、e2e で確かめた development のコミットとは別になる。「同じ中身」は、次の 2 つで確かめる:
     - タグのコミットのツリーのハッシュ（`git rev-parse <sha>^{tree}`）が、e2e で緑だった試しの版のコミットのツリーと一致する（e2e のあとに development へ足されたコミットがあれば、一致しないので止まる）
     - 2 つの `npm pack` の中身が、`package.json` の版の行のほかは同じ
  4. タグの作成を守る Ruleset（TAMAさんだけが作れる）
  5. **npm の staged publishing の承認**: 公開のワークフローは、1〜4 を確かめたあと、`npm stage publish --tag latest` で**公開の待ちに置くだけ**にする。TAMAさんが、npmjs.com の「Staged Packages」で、版・札（`latest`）・公開元（`publish-latest.yml`）・中身のハッシュを見て、**npm の 2 段階認証で承認したときに、はじめて公開される**（2026-11-29 決定。GitHub の environment の承認より強い。ただし、公開元の設定で直接の公開を許さないことが前提: 下の 2 つの公開元の設定を参照）
- **公開のワークフローは 2 つに分ける**: `publish-next.yml`（当面は手で起動・待ちに置くだけ）と `publish-latest.yml`（タグから・待ちに置くだけ）。npm の trusted publishing の公開元の設定も、それぞれ別に登録する
  - **段階 2 までは、どちらの公開元の設定も、許す操作を `npm stage publish` だけにする**（直接の `npm publish` と `npm dist-tag` は許さない）。承認するときは、版・札・公開元に加えて、中身の確認の値（SHASUM）を、公開のワークフローがログに出した値と照らす（手元の新しい clone の `npm pack` と同じ値になるかは、未確認）
  - staged publishing は npm 11.15.0 以上が要る。公開のワークフローで、npm の版を確かめる（古ければ、上げてから動かす）
  - npm のパッケージの設定を「2 段階認証を必須・トークンでの公開を禁止」にする
  - **この形で守れること**: GitHub のトークンやワークフローが書き換えられても、できるのは公開の待ちに置くところまでで、`next` も `latest` も、TAMAさんの npm の承認なしには出ない（npm の側の公開元の設定と、アカウントが守られていることが前提）。**自動の公開（直接の `npm publish`）を段階 2 で許す場合は、穴ができる**: npm の trusted publishing は公開してよい札を制限しないので、`publish-next.yml` を書き換えれば `latest` で直接公開できる。そのときは、公開ワークフローを変える push の制限と、`latest` の毎日の確認を、あわせて決め直す
- 公開は、npm のトークンを置かずに、GitHub から直接公開する仕組み（trusted publishing）を使う。条件（2026-11 のレビューで調べた。段階 0 で確かめる）:
  - npm 11.5.1 以上・Node 22.14 以上・GitHub が用意するランナー
  - 公開元の設定は、npm のパッケージの設定の画面で行う。**最初の 1 回は、TAMAさんが手元から、2 段階認証つきで行う**（先にパッケージが要るか・方法は、0-5 の前に確かめ直す）。公開元を登録したら、2 日以内に、ワークフローからの最初の公開（待ちに置く）を成功させる（しないと、登録が無効になる、という情報がある。15 章の 3）
  - 出どころの証明（provenance）は、公開リポジトリなら自動で付く

### 4.6 force-* の GitHub Actions のワークフロー

- 今の `git clone -b ${SF_TOOLS_BRANCH}` を、`npm ci --prefix sf-tools` → `node sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js ci <手順>` に替える（凍結した入口: 4.7。長いので、雛形のワークフローの中で、1 か所に変数として書く）
- `actions/setup-node` の npm のキャッシュで、毎回の入れる時間を減らす。今の雛形は、npm の自動のキャッシュを、わざと使っていない。使うときは、`cache-dependency-path: sf-tools/package-lock.json` を必ず指定する（雛形の決まり。LWC の部品のロックファイルを鍵にしない）
- **yml の中のシェルは、`sft ci <手順>` に移す**: 段階の読み取り（`tier-switch v1`）・リリースの印・Slack の通知・`node -e` の処理など。yml に残すのは、Actions の手順の並びと、`sft ci` の呼び出しだけ
  - 注意: 今は、軽いジョブ（対象のファイルの確認など）は、sf-tools を入れずに動く。移すと、そのジョブにも入れる時間が増える。段階 2 で、時間を測って、移すか・yml に短く残すかを、ジョブごとに決める（残すものは、ここに一覧で書く）
- **雛形の書き換えの進め方（2026-12-05 決定）**: sft 版の yml は、公開前に実機で動かせないため、配らない場所 `templates-ts/.github/workflows/` に先に作り、静的な検査（`tests/ts/workflow-templates.test.ts`）まで通す。試しの版が npm に出て `force-test-ts` で緑を確かめてから、`templates/` と入れ替える（今のシェル版の force-* を、公開前に壊さない）。対象が空で、sft の版・ワークフローだけを変える PR は、wf-release の「印だけ付ける」ジョブが、組織へは出さずに印だけを付ける（4.3 の R1 の続き）
  - **2026-12-05 の追記（`force-test-ts` の実機で、4 本の動きを確認したあと）**: `templates-ts/` と `templates/` の入れ替えは、**段階 6（シェルを消す）まで行わない**。理由: `templates/` は、シェル版の `sf-project.sh`・`sf-update-workflows.sh` と、シェル版のテスト（`tests/test_wf-*.sh` など）が読むため、入れ替えると、毎日使うシェル版の force-* が、sft のない状態で壊れる。代わりに、sft 版のコマンドが、`templates-ts/.github/workflows` を直接読む: `sft project status`・`update-workflows`（雛形との比較）・`project create`（`templates/` のコピーのあと、ワークフローだけを `templates-ts/` で上書き）。`templates-ts/` は、公開物（`files`）に入れた。`tests/ts/pack.test.ts` が、`src/io`・`src/commands` の `../../` の参照先が、公開物に入ることを確かめる
- **検証環境**（今の `SF_TOOLS_BRANCH=development`）: 検証用の force-* は、`sf-tools/package.json` に、試しの版（`next`）を固定する。`development` が進むたびに、`sft project upgrade --next` で上げる（PR を 3 段階通す。今より手間が増えるのは、版を固定する以上、避けられない。手順を 1 コマンドにまとめて、軽くする）。`SF_TOOLS_BRANCH` はなくす

### 4.7 版をまたぐ約束（凍結するもの）

develop・staging・main は、それぞれのブランチの版で動く。版をまたいで読み書きされるものは、**同じメジャー版（1.x）の間は、形を変えない**。

| 凍結するもの | 理由 |
|---|---|
| 一方通行の印（commit status の context の名前・`path`） | 前の段階の、別の版の wf-release が付けた印を、次の段階が読む（R1） |
| `sf-tools/config/branches.txt` の形 | どの段階も、常に origin/main から読む |
| `sf-tools/release/<ブランチ>/` の形・`metadata.txt` の形 | ブランチをまたいで使う |
| yml から呼ぶ `sft ci` の引数と終了コード | yml と sf-tools の版がずれたときに、壊れない |
| 凍結した入口 `bin/sft.js` の場所（`sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js`） | 全 force-* の yml とフックに書かれる。中の `dist/` の作りは、自由に変えてよい |
| 全体の `sft` と、force-* の中の版の受け渡し（4.2） | 全体の版と、中の版は、別々に上がる |
| `sf-tools/package.json` と `sf-tools/package-lock.json` の場所と形（固定の書き方: 4.2） | 固定を読むのは、全体に入れた古い版。場所や形を変えると、古い版は「固定なし」と見て、自分の版で動いてしまう |
| `sft project upgrade` の、古い版から新しい版への受け渡し（4.3 の 1・2） | 古い版のコードが、新しい版を呼ぶ |
| 進み具合の記録（2.4.2）・ログの 1 行の形 | 古い版で書いたものを、新しい版が読む |
| 画面とのやり取りの形（`--events` の JSON の行: 6.5）・MCP の道具の名前と引数（6.6） | VS Code の拡張機能・エージェントと、force-* の中の版は、別々に上がる。同じメジャー版の間は、足すだけにする |

- **読む向きは、両方ある**: 版の更新は develop が先なので、新しい develop が付けた印を、古い staging・main の wf-release が読む（古い版が、新しい版の書いたものを読む）。逆に、古い版が書いた記録を、新しい版が読むこともある
- **互換の決まり**:
  - 新しい版は、同じメジャー版のどの古い版が書いたものも読める
  - 同じメジャー版のどの古い版も、新しい版が書いたものを読める（新しい版は、古い版が読めない形で書かない）
  - `upgrade` は、版を飛ばして上げてよい（1.3 → 1.6 など）。その間、staging の 1.3 が develop の 1.6 の書いたものを読むため、上の 2 つを「1 つ前」ではなく「同じメジャー版の全部」にしている
  - どちらもテストで確かめる（8 章）
- **形を変えるとき**（メジャー版を上げるとき）: 全部の段階が新しい版になるまで、**古い形でも書き続ける**（両方の形で書く）。古い形は、次のメジャー版で消す。段階ごとに 1.x と 2.x が混ざっている間に、壊れないため。移す手順は、`sft project upgrade` の新しい版の側（4.3 の 3）に入れる

## 5. コマンドの約束

### 5.1 終了コード

- **全体で共通にするのは、0（成功）・1（失敗）・20（AI 操作の確認待ち: 5.4）・130（Ctrl+C での中断: 6.3）だけ**
- そのほかの意味のあるコードは、**コマンドごとに**、サブコマンドの定義の表に書く（`--help` と文書に出る）。今の約束を、そのまま引き継ぐ:

| コマンド | 今の意味のあるコード |
|---|---|
| `sft promote-check` | 2 = 判断できない（R0。引数の誤りも、わざと 2 にして止める側に倒す）。wf-sequence がこのコードを読む |
| `sft metasync` | 3 = 削除を保留した・4 = 秘密情報の疑い・5 = 取得しなかった |
| `sft log` | 10 = 取らない |
| `sft project` | 75 = 初期化の中断（今の `phases/init/02_project_info.sh`） |
| `sft project update-workflows --check` | 1 = 違いがある |
| 中の関数 | `RET_NO_CHANGE`（2 = 変更なし）は、関数の戻り値の型で表す（終了コードにしない） |

- 一覧は、11.4 の表で、すべてのコマンドについて洗い出して、確かめる

### 5.2 出力

- 人向け: 今と同じログの段階（`INFO`・`SUCCESS`・`WARNING`・`ERROR`・`FATAL`）と色
- `--json`: 結果を 1 つの JSON で、標準出力へ。人向けの文は、標準エラーへ
- `--verbose`: 外のコマンドの応答も、画面に出す（今の `-v`）

### 5.3 ログ

- 場所: force-* の `sf-tools/logs/<サブコマンド>.log`（今と同じ）
- 毎日のコマンド（check・dryrun・deploy・release・push・pr）は、画面に出した行・[CMD] の行・終了コードを書く。**外のコマンドの出力は書かない**（今のシェル版と違う点。画面に出さない応答に、形の分からない秘密がありうるため）
- 1 行の形は、今と同じにする（AI が読む: `doc/ai-dev-loop.md`）
- 失敗したときは、git・node・sf・sf-tools の版を、ログに 1 行書く（今の `_log_env_tools`。sf-tools の版が足される）

### 5.4 確認と AI 操作

- 確認の質問には、今と同じ名前を付ける（例: `deploy.force`）。今の名前と、名前の先頭の付け直し（`sf-pr` → `next`・`update.*` の行き先など）は、11.4 の表で、すべて洗い出して引き継ぐ
- AI のときは、`--ai`（または、今と同じ環境変数 `SF_TOOLS_AI=1`）。確認に来たら、質問の名前と文を出して、終了コード 20 で止まる
- 答えは `--answer deploy.force=y`（何度でも指定できる。今の `SF_TOOLS_ANSWERS` も読む）。使ったら、画面とログに「（AI 経由の回答: deploy.force=y）」と残す（今と同じ）
- **答えは、1 回の実行の中の 1 つの物（実行の文脈）が持つ。** 同じプロセスの中で、別のコマンドを呼ぶとき（deploy → release など）も、同じ文脈を渡す。答えは、**1 回使ったら消す**（今の「1 回だけ使う」）。子のコマンドが 20 で止まったら、そのまま 20 を返す（今と同じ）
- **別のプロセスへの受け渡し**: `--ai` を受けたら、`SF_TOOLS_AI=1` を、子のプロセス（`git commit` が起こすフックの `sft hook run` など）に渡す。`--answer` は、子のプロセスに渡さない（フックの中の確認は、答えなしで 20 になる。今の「最後の守り」と同じ）。どちらも、テストで確かめる
- テキストの入力（コミットのメッセージなど）も、今と同じく、引数で渡す

### 5.5 秘密情報

- トークンなどの入力は、表示しない（今の `read_secret`）。画面にもログにも出さない
- **端末でないとき（6.2 の mintty など）は、表示を止められないので、秘密の入力を受け付けない。** 事実だけを出して止まり、推奨の端末を示す**決めた（2026-12-05）**: 環境変数 `SFT_SECRET_STDIN=1` のときだけ、端末でなくても、標準入力の 1 行を受け取る（e2e・自動化用。値は画面・ログに出さない）。環境変数で値そのものを渡す道・ファイルから読む道は作らない（子のプロセスへ値が渡る・残るため）
- ログに書く前に、URL の中の認証情報を伏せる（今の `git_origin_redacted`）

### 5.6 管理者向けの警告

- 赤い枠の警告と、確認（N と q で中断）を、必ず組で出す（今の `print_admin_warning` + `ask_yn || die`）
- `sft ci` でも省略しないコマンド: `project create`・`add-tier`・`remove-tier`・`reconnect`・`update-workflows`・`upgrade`（今と同じ考え）。`admin test-types` と `project verify` は、GitHub Actions の上では動かさない（今と同じ）
- `admin test-types` の安全ガード（予約名・本番を拒む・`SfToolsE2eMin` を含むものだけを作って消す）を、緩めない

### 5.7 フック

- force-* の `.git/hooks/pre-commit` などは、`node` で、凍結した入口 `sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js hook run pre-commit "$@"` を呼ぶだけの数行にする（`npx` は使わない）
- **入っている版の確認**: フックは、全体の `sft` を通らないので、4.2 の 1 の比べ方を通らない。`hook run` の最初に、`sf-tools/package-lock.json` の版と、入っている版（その版の `package.json`）の 2 つのファイルを読んで比べる（軽い）。違えば、事実を出して止める（`git pull` で固定の版が変わったあとに、古い版で動き続けないため）
- Windows でも、git は自分に付いてくる `sh` でフックを動かすので、利用者が Git Bash を使わなくても動く
- **`node` を探す順番**: ① `PATH` の `node` ② フックを入れたとき（`sft hook install`）に記録した `node` の絶対パス。macOS の GUI の Git のアプリ（Dock から起動すると、nvm の `PATH` を読まない）や、nvm-windows で Node を切り替えたときに備える
- **見つからないとき・`sf-tools/node_modules` がないとき**: 事実を出して、コミット・プッシュを止める（止める側。今と同じ）
- 今の約束を引き継ぐ: husky が設定されていれば `core.hooksPath` を外す（CLAUDE.md 4.1）・`sft hook remove` は、sf-tools が入れたフックだけを消す

## 6. ランチャーと画面

### 6.1 ランチャー

- 今のランチャーの表示（状況・結果の 1 行・次の番号の案内・段階の並び・デバッグログの状態）を、そのまま引き継ぐ。「sf-tools の新しい版」「Salesforce CLI などの更新」の表示を足す（4.3・1.2 の 5）
- 項目は、サブコマンドの表（3.1）から作る
- 番号のキーを押すと、すぐ動く（Enter は要らない）

### 6.2 端末の対応

- キー 1 つの読み取りには、端末であることが必要（`process.stdin.isTTY`）。Windows Terminal・VS Code・Mac のターミナルは、問題ない（予想。段階 0 で確かめる）
- **Git Bash の標準の端末（mintty）では、Node から見て端末ではないことがある。** そのときは、番号を打って Enter を押す形に、自動で切り替える（止まらない・壊れない）。ただし、秘密の入力は受け付けない（5.5）
- 推奨する端末を、文書サイトに書く（Windows は Windows Terminal か VS Code）

### 6.3 デバッグログの取得役

- 今は、sf-start が裏で取得役（シェル）を起こしている。新しい形では、`sft` が、同じ Node の中で、取得の繰り返しを動かす（別のプロセスを起こさない）。ランチャーを閉じたら止めて、TraceFlag を消す
- **取得が止まらないための決まり**: `io/run` は非同期だけにする（`spawnSync` などの、同期の起動を使わない。9 章でテストして確かめる）。ほかのコマンドの実行中も、取得の繰り返しが動き続ける（遅れて一覧に現れるログを取りこぼさない: 2026-11-24 の実証）
- **持ち主の一覧は残す**: 複数の `sft`（複数のジョブ・同じ組織）は、今後もありえる。後から起動したものを優先する決まり・終了の結果の表示は、今の `doc/design/sf-log-design.md` のとおり
- **異常に終わったとき**（強制終了・PC の停止）: TraceFlag は、期限で自然に切れる長さにしておく（今と同じ）。次の `sft` の起動で、持ち主のいない TraceFlag を片付ける
- **Ctrl+C**: ランチャーの中では、今と同じく無効にする（誤って閉じない）。サブコマンドの実行中は、後始末（7.3）をして、終了コード 130 で終わる
- Git Bash と WSL の混在の安全策は、同じ Node の中で動かすことで要らなくなるものがある。11.4 で、1 つずつ判断する

### 6.4 入力の部品

| 今（`lib/input.sh`） | 新しい部品（`src/ui/`） |
|---|---|
| `read_key` | キー 1 つ |
| `read_input`・`read_or_quit` | 1 行の入力（空 Enter は無視・q で中断） |
| `press_enter` | Enter 待ち |
| `ask_yn` | Y/N/q（質問の名前つき。5.4） |
| `need_answer` | AI の確認待ち（終了コード 20） |
| `read_secret` | 秘密の入力（`*` で表示。端末でなければ受け付けない: 5.5） |
| `lib/wizard.sh` | セットアップの画面（`doc/design/wizard-ux-design.md`） |

- 端末の画面の部品は、まず追加のパッケージなしで作る。日本語の文字幅（全角は 2 マス）を、正しく数える関数を 1 つ持つ

### 6.5 VS Code の拡張機能

- 画面の主は、VS Code の拡張機能にする（D18）。サイドバーに、状況（ブランチ・組織・変更の数・デバッグログ）・段階の並び・作業の順のボタン（6.1 と同じ項目。サブコマンドの表から作る）を出す。下の帯に、組織とログの状態を出す。結果は、通知とログの欄に出す
- **拡張機能は、判定の中身を持たない。** その force-* に固定された版の `sft`（`sf-tools/node_modules/@tama-create/sf-tools/bin/sft.js`）を、`node` で起動するだけ。版の固定（4.2）と一方通行（4.3）が、そのまま効く。拡張機能の版は、`sft` と別に上げてよい
- **画面とのやり取りの形**: `sft <サブコマンド> --events` で、標準出力に、1 行に 1 つの JSON（`log`・`progress`・`question`・`result`。先頭に形の版 `"v": 1`）を出す。答えは、標準入力で返す。この形は、凍結するもの（4.7）に入れる
- 確認の質問は、`sft` が出す（5.4 の名前つき）。拡張機能は、VS Code の確認の画面に写すだけ。画面ごとに確認を作らない（抜けを出さない）
- 管理者向けの警告（5.6）は、拡張機能でも、赤の警告と確認の組で出す。拡張機能の中で、警告を省く道を作らない
- ターミナル版のランチャー（6.1）は残す（VS Code を使わない人・拡張機能が動かないときの逃げ道。GitHub Actions の `sft ci` と、同じ中身）
- **拡張機能の決まり 4 つ**（2026-12-01 に sfdx-hardis を試して見つけた困りごとを、作らないための決まり。例は、その試しで見たこと）:
  1. **開いただけで、プロジェクトのファイルを書き換えない。** 画面の色や拡張機能の設定は、Git で管理するファイル（`.vscode/settings.json` など）に書かない。保存が要るときは、VS Code の拡張機能用の保存の場所を使う（例: 開くだけで色の設定が書き込まれ、未コミットの変更になった）
  2. **接続先の組織は、古い保存の情報で表示しない。** 表示の前に、今のフォルダの設定から読み直す。確かめられないうちは「確かめています」と出し、前の値や別のフォルダの値を出さない。組織を変える操作の確認の画面には、`sft` がその時に読んだ組織を出す（例: 直前に別のウィンドウで開いた組織が、今の組織として表示された）
  3. **利用状況を、外へ送らない。** 拡張機能にも `sft` にも、利用状況の収集（テレメトリ）を入れない。失敗の情報の自動の送信も作らない。外への通信は、人が使う機能（Salesforce・GitHub・設定した通知など）に必要なものだけにする
  4. **部品を、勝手に入れたり、更新したりしない。** 足りないもの・古いものは、名前を示して知らせるだけにする。まとめて入れるボタンは作らない。拡張機能が、ほかの拡張機能や sf のプラグインを一緒に入れる形にもしない（D16 と同じ考え）
  - 1 と 4 を守るため、**拡張機能が、開いたときや表示の更新で呼んでよいのは、読み取りだけのサブコマンド**にする。`doctor` の直し（`npm install`・フックの入れ直し・`release/` の準備: 2.4.1）は、人が押したときだけ動かす。どれが読み取りだけかは、サブコマンドの表（3.1）に持たせる
  - 版の受け渡しの前の表示（版がそろわないときの確認・`npm ci` の出力: 4.2）も、`--events` のときは同じ JSON の行にする（段階 7 までに作る）
- 配り方: VS Code の Marketplace と、.vsix のファイル（拡張機能の入れ方が制限された会社向け）。Cursor など、VS Code の仲間の編集ソフトへの対応は、段階 7 で決める（15 章）

### 6.6 AI エージェントとの連携（MCP）

- `sft mcp` で、`sft` を MCP のサーバーとして動かす（標準入出力。D19）。特定のエージェントに縛らない。使ってよいエージェントは、会社ごとに違うため
- 出す道具は、AI 操作（`doc/design/ai-operation-design.md` 3 章）で AI に許したものだけ。共有の組織（予約名）・本番・管理者向けの操作の拒否は、コマンド側の守りのまま（MCP の印があっても変わらない）
- 拡張機能があるときは、拡張機能が、この MCP のサーバーを VS Code に登録する（VS Code の `registerMcpServerDefinitionProvider`）。ないときは、エージェントの設定に、利用者が書く
- **組織を変える操作の「はい」**（D20）: 今は、AI の振る舞いの決まりで守っている（`doc/design/ai-operation-design.md` 11 章。コマンドは、答えが人のものかを確かめられない）。拡張機能があるときは、AI からの組織を変える操作の確認を、拡張機能の画面で人に出し、AI は答えられないようにする。**仕組みで守れるのは、MCP の経路だけ**。端末を使える AI は、コマンドに答えを渡せるし、sf CLI を直接使えるので、そこは今までどおり決まりで守る（どう結びつけるか・範囲を広げるかは、段階 7 の設計で決める）
- **AI に渡すデータ**: デバッグログや組織のデータには、個人の情報が入りうる。AI に渡してよいかは、会社の規則による。管理者が、sf-tools の設定で「AI に渡さない」を選べるようにする。渡すときに何を伏せるかは、段階 7 で決める
- **Salesforce DX MCP Server（`@salesforce/mcp`）との関係**: Agentforce Vibes（Salesforce の VS Code 向けのエージェント）には、DX MCP Server が初めから入っている。DX MCP Server は、メタデータの同期など、組織を直接変えられるので、**sf-tools の守り（一方通行・共有の組織の拒否）を通らずに、組織を変えられてしまう。** DX MCP Server が触れられる組織（許可の一覧）を、開発者の自分の組織だけにするよう、文書サイトで案内する。sf-tools の MCP は、sf-tools にしかない流れ（ターゲットファイル・check → dryrun → deploy・ログの取得・PR）を出し、一般的な作業は DX MCP Server に任せる
- 出典（2026-11-30 に確認）: Salesforce DX MCP Server and Tools（developer.salesforce.com/docs/platform/sfdx-dev/guide/sfdx-dev-mcp.html）・Agentforce Vibes の MCP Servers（developer.salesforce.com/docs/platform/agentforcevibes/guide/afv-mcp-servers.html）

## 7. 外との出入り（`src/io/`）

### 7.1 コマンドの実行

- `run(cmd, args, options)` 1 つにまとめる: 終了コードで成否を決める・出力をログに残す・`--verbose` で画面にも出す・時間の上限（今の `run_with_timeout`）・**非同期だけ**（6.3）
- **Windows の `.cmd`**: Node は、安全のための修正（2024-04。CVE-2024-27980）以降、`.cmd` を、シェルの指定なしでは起動できない。シェル（cmd.exe）を通すと、引数はつなぐだけでエスケープされず（Node 24 は DEP0190 の警告を出す）、`%` などは確実にはエスケープできない
- **対策（推奨）**: npm が作った起動ファイル（`sf.cmd`・`npm.cmd` など）は、中の JavaScript の入口（例: Salesforce CLI の `bin/run.js`）を探して、`process.execPath`（今の Node）で直接起動する。cmd.exe を通らないので安全（起動の時間は、cmd 経由と同じ。15 章の 1）。探し方は、`PATH` から `sf.cmd` のあるフォルダを見つけ、その下の `node_modules/@salesforce/cli/bin/run.js` を見る（npm の起動ファイル自体も、自分のフォルダから同じ場所を見ている。`npm prefix -g` を呼ぶと、`npm.cmd` の起動が要るので使わない）。**`.cmd` に書いてある Node の旗（`sf.cmd` は `--no-deprecation`）も、同じく渡す**（`.cmd` を読んで取り出す）。見つからないときは、事実を出して止まる
- **npm だけは、形が違う**: `npm.cmd` は、同じフォルダの `node_modules/npm/bin/npm-prefix.js` を Node で動かして全体の場所を聞き、その下に `node_modules/npm/bin/npm-cli.js` があれば、そちらを優先する（利用者が npm を別に上げていると、こちらが動く）。sft も、同じ順で探す（どちらも Node の直接の起動で、cmd.exe は通らない）
- 例外: npm のものでない `.cmd`（VS Code の `code.cmd` など）だけは、cmd.exe を通す。引数は、sf-tools が作った決まった値だけにする（利用者の入力を、そのまま渡さない）
- cmd.exe は、Windows の中のもの（`System32\cmd.exe`）を完全な場所で起動し、`NoDefaultCurrentDirectoryInExePath` を付ける。引数に、`& | < > ^ % ! "` と改行、または末尾の `\`（次の引数とつながる）があれば、起動しない。利用者のフォルダのパスを渡すときも、この確認を通す
- 時間切れと中断では、子の子も止める（Windows は `taskkill /T`。macOS・Linux は `ps` で子孫を調べて TERM のあと KILL）。プロセスのグループは分けない（端末の Ctrl+C が子にも届くように）。Ctrl+C を中断の合図につなぐのは、あとの段階（6.3・7.3）
- sf の呼び出しは、まず今と同じく、`sf` を外から呼ぶ。Salesforce の部品（`@salesforce/core`）を直接使う形は、sf のプラグインにするときに考える（13 章）

### 7.2 差し替えられる作り（テストのため）

- `run`・ファイル・時刻・画面の入出力は、コマンドに「道具の箱」として渡す。テストでは、偽物の箱を渡す
- これで、`PATH` に偽物のシェルを置かずに、sf・gh・git の応答を決めて、テストできる
- **ただし、`io/run` 自体は、本物の起動を通してテストする**: 偽物の実行ファイル（`.exe`・npm の形の `.cmd` と中の `.js`）を置き、Windows・macOS・Linux の CI で、日本語・空白・記号（`^ & % "`）の入った引数が、そのまま届くことを確かめる

### 7.3 一時ファイルと中断

- 一時ファイル・一時フォルダは、`try/finally` と、中断（Ctrl+C。6.3）の処理で、必ず消す（今の `trap ... EXIT`）

## 8. テスト

| 層 | 中身 | 道具 |
|---|---|---|
| 中身のテスト | `src/core/` の関数 | `node:test`・`node:assert`（Node 標準） |
| コマンドのテスト | サブコマンドを、偽物の道具の箱（7.2）で動かす。画面・ログ・ファイル・終了コードを見る | 同上 |
| 起動のテスト | `io/run` を、本物の起動で（7.2） | 同上（3 つの OS の CI） |
| 結合テスト L1 | 本物の git ＋ 偽物の sf・gh で、流れを通す（今の `tests/integration/`） | 同上 |
| e2e | 本物の GitHub・Salesforce で、作成・リリース・削除を通す（今の `tests/e2e/` のシナリオ）。**npm の試しの版（`next`）を、作った force-* に固定して**動かす（4.5） | `e2e.yml` を書き直す |
| 版をまたぐテスト | 4.7 の両方の向き: 古い版が書いたものを、新しい版が読める／新しい版が書いたものを、古い版が読める。古い版は、**1 つ前のマイナー版**と、**同じメジャー版のいちばん古い版**の 2 つで確かめる（版を飛ばす `upgrade` のため）。`sft project upgrade` の古い版から新しい版への受け渡しも、同じ 2 つの版から | 同上（古い版は、npm から入れて動かす） |
| 静的な検査 | `tsc --noEmit`・Biome・雛形とフックと文書に `npx sft` がない・`node:child_process` が `src/io/` の外にない・`src/core/` が `node:` を読み込まない・同期の起動がない | CI |
| 公開物の検査 | `npm pack` の中のファイルの一覧が、決めた一覧と**完全に一致**する（許したフォルダの中に紛れ込んだファイルも見つける）。`files` のフォルダの中で Git が追跡しているファイルが、すべて入る（npm が黙って外す `.gitignore` を見つける: 15 章の 11）。`README.md`（npm の画面に出る）のリンクが、すべて絶対の URL | CI |

- CI は、今と同じく、Windows・macOS・Linux で、push ごとに全件
- 必須チェック（Ruleset）の名前は、新しいジョブ名に合わせて更新する（`doc/dev-reference.md` 9.5）
- 今のテスト（69 本・約 28,600 行）は、**どの動きを確かめているかの一覧**として使う。機能ごとに、新しいテストに書き直したことを、11.4 の表で確かめる

## 9. 開発の決まり（CLAUDE.md の 2 章を置き換える）

- TypeScript の型の確認を通す（`strict`）。`any` を使わない（使うときは、理由をその行に書く）
- `tsconfig.json`: `erasableSyntaxOnly`・`verbatimModuleSyntax`・`allowImportingTsExtensions` と `rewriteRelativeImportExtensions`（読み込みに `.ts` を付ける）・`module: nodenext`（4.4）
- 外のコマンドは、`io/run` だけが呼ぶ。同期の起動は使わない（6.3）
- `src/core/` は、`node:` で始まる読み込みをしない（3.4）
- 実行時の追加のパッケージは、原則なし。使うときは、1 つずつ理由を書いて決める
- コメントは日本語。各ファイルの先頭に、役割を書く
- 文字コードは UTF-8、改行は LF（`.gitattributes` で固定）
- 対応する Node: **24 以上**（12 章の D4）。`sft` の起動の最初に確かめる（古ければ、事実だけを ERROR で出して止まる）
- `npx sft` を書かない（3.1）
- 今の決まりのうち、残すもの: mm・rr の手順（公開の部分は 4.5 に置き換える）・GO を待つ・`die` に復旧の案内を書かない・ログの段階・管理者向けの警告（5.6）・文書の 3 階層（10 章）

## 10. 文書

- 文書の 3 階層（コードが正本 → 技術者向け → 一般向け）は、そのまま
- 正本は、**サブコマンドの定義の表（3.1）**と、各ファイルの先頭のコメント。`--help`・ランチャーのメニュー・文書サイトのコマンド一覧は、表から作る（手で写さない）
- `doc/doc-stamps.txt` の仕組み（正本が変わったら、文書を見直す）は、正本の場所を変えて、引き継ぐ
- 文書サイト（`site/`）の、使い方の説明は、`sft` の形に書き直す（切り替えのとき: 11.3）。PowerShell の実行ポリシーの案内（4.2）・推奨の端末（6.2）を足す

## 11. 進め方

### 11.1 並べて作る

- 同じリポジトリ（sf-tools）の中に、`src/`・`package.json` などを足して作る。今のシェル（`bin/`・`lib/`・`phases/`・`hooks/`）は、**切り替えまで、そのまま動かし続ける**（TAMAさんが毎日使うため）
- **新しい作り専用の検証用プロジェクト（例: `force-test-ts`）を作る。** force-test-win・force-test-mac は、段階 6 まで、シェルのままにする（毎日使うシェルの Actions の経路を、実機で確かめ続けるため）
- 今のシェルには、不具合の直しだけを入れる。新しい機能は、新しい作りにだけ入れる

### 11.2 段階

| 段階 | 中身 | 終わりの印 |
|---|---|---|
| 0. 土台 | `package.json`・`tsconfig.json`・Biome・CI（3 OS・型・書き方・静的な検査・公開物の検査）・`sft` の入口と、サブコマンドの表・`io/run`（Windows の `.cmd`・起動のテスト）・ログ・終了コード・道具の箱（7.2）・端末の試し（6.2）・npm への試しの版の公開（`next`・trusted publishing）・全体の `sft` から中の版への受け渡し（4.2）・`force-test-ts` の作成（今の sf-project で作り、`sf-tools/package.json` を手で足す） | 空の `sft --help` が、3 つの OS と GitHub Actions で動き、`next` の版を、`force-test-ts` に入れて動かせる |
| 1. 共通の中身 | プロジェクトの特定・ブランチと段階（`branches.txt`）・マニフェスト（package.xml）・メタデータの種類の表 | 今の `lib/identity.sh`・`branches.sh`・`package-xml.sh` のテストの中身を、新しいテストで満たす。11.4 の表（`doc/design/rebuild-coverage.md`）を作る |
| 2. GitHub Actions で動くもの | `sft ci`（metasync・release・promote-check・yml の中のシェル）・ワークフローの雛形の書き換え・版の更新の PR の一方通行の規則（4.3） | `force-test-ts` の Actions が、新しい作りで、検証・リリース・同期を通す |
| 3. 毎日の操作 | `sft check`・`dryrun`・`deploy`・`push`・`pr`・`job`・`switch-org`・フック | ランチャーなしで、1 日の作業を、コマンドで通せる |
| 4. ランチャーとログ | `sft`（引数なし）・ランチャー・`sft log`（取得役）・`update-cli`・`doctor` | 今の sf-start の 1 日の流れを、`sft` で通せる |
| 5. 管理者の操作 | `sft project`（作成・段階の増減・再接続・状況・検証・`upgrade`・`update-secret`・`update-workflows`）・`admin test-types` | e2e（作成から削除まで）が、新しい作りで緑 |
| 6. 切り替え | force-test-win・force-test-mac を、新しい作りにする（`sft project upgrade`）。シェルを消す。開発の道具（11.5）も移す。文書・CLAUDE.md・雛形の CLAUDE.md・AGENTS.md を書き直す。1.0.0 を公開する | リポジトリの中のシェルのファイルが 0 本（雛形の `.git/hooks` の数行を除く）。e2e が緑 |
| 7. VS Code と AI | 拡張機能（6.5）・`sft mcp`（6.6）・Marketplace と .vsix での配布 | 拡張機能から、`force-test-ts` で、1 日の作業（check → dryrun → deploy → push → PR）を通せる。AI が MCP から deploy を呼ぶと、人の確認の画面が出る |

- 段階 2 を先にするのは、Linux（GitHub Actions）で動くものから始めると、Windows の難しさに最初に当たらないため。段階 0 で、Windows の難しいところ（`.cmd`・端末・受け渡し）だけは、先に試す
- 段階 7 は、1.0.0（段階 6）のあとに作る。作り直しを先に終わらせるため（D10 と同じ考え）。ただし、段階 0〜4 で、次の形にしておく（あとで作り直さないため）: ① サブコマンドの表に、画面に出す名前と順番を持たせる ② 確認の質問を、画面の部品からではなく、実行の文脈（5.4）から出す ③ `--events` の形を、段階 4 のターミナル版のランチャー自身が使う（2 つの画面のずれを防ぐ）

### 11.3 切り替え

- 公開前なので、今の利用者への移行の配慮は要らない（force-test-win・force-test-mac だけ）
- 切り替えの前に、TAMAさんが、`force-test-ts` で、1 日の作業を、新しい作りで通す
- 切り替えたら、今の `bin/`・`lib/`・`phases/`・`hooks/`・シェルのテストを消す（残さない）

### 11.4 引き継ぎの確認表

- 機能ごとに、「今のテストが確かめていること」「今の設計書の決まり」「新しいテスト」の対応表を作り、漏れがないことを確かめてから、その段階を終える
- **必須の項目**: 終了コード（5.1）・確認の質問の名前（5.4）・環境変数と Actions の Variables（2.2）・ログの形（5.3）・`sf-refresh` と `sf-project` の手順（2.4）
- 表は、`doc/design/rebuild-coverage.md`（段階 1 で作る）に置く。新しい形で要らなくなる決まり（シェル特有のもの）は、その理由を書いて外す

### 11.5 並行期間の、rr・e2e・開発の道具

| 項目 | シェル（今） | 新しい作り |
|---|---|---|
| 配り方 | main の `git clone`（今と同じ） | npm（`next` は手で起動して待ちに置き、TAMAさんが承認する: D21・`latest` は段階 6 まで出さない。最初の公開の例外は 4.5） |
| rr | 今と同じ（CI・`needs-e2e.sh`・シェルの e2e が止める） | 段階 6 までは rr しない。`next` の公開は、development の CI が緑のコミットだけ |
| e2e | 今の `e2e.yml`（force-test-win などの組織を使う） | 新しい `e2e` を、`next` の版で動かす。**同じテスト用の組織を取り合うので、同時に動かさない**（ワークフローの `concurrency` で 1 つずつ） |
| Actions の無料枠 | テスト用の組織の月 2,000 分を、両方で分ける | 新しい作りの e2e は、段階 2・5・6 の終わりにだけ動かす |

- 開発の道具（`tests/e2e/run.sh`・`scenario.sh`・`doctor.sh`・`needs-e2e.sh`・`tests/docs-stamp.sh`・`tests/run_tests.sh`）も、段階 6 で TypeScript に移す（「シェルのファイルが 0 本」に含める）

## 12. 決めたこと（2026-11-29 決定）

| # | 決めること | 決定 | 理由 |
|---|---|---|---|
| D1 | npm のパッケージの名前 | **`@tama-create/sf-tools`** | `sf-tools` は他の人が使っている。自分の名前の範囲なら、ぶつからない。npm のアカウントは TAMAさんが作る |
| D2 | コマンドの名前 | **`sft`** | 短く、`sf`（Salesforce CLI）の仲間だと分かる。npm の `sft`（別物）とは、全体に入れたときだけぶつかる。`npx` を禁止するので、別物が勝手に動く危険はない（3.1） |
| D3 | 版の固定の場所 | **force-* の `sf-tools/package.json`（sf-tools 専用）**（4.2） | `npm ci` が動き、Actions が軽く、LWC の部品とコンフリクトしない |
| D4 | Node の最低の版 | **24**（前の案の 22.18 から変更） | Node 22 の保守は 2027-04-30 に終わり、作り直しが終わる前に切れる見込みが高い。24 の保守は 2028-04 まで |
| D5 | 開発の道具 | **TypeScript（`tsc`）と Biome だけ。どちらも開発専用** | 利用者の手元は増えない |
| D6 | 実行時の追加のパッケージ | **原則なし（1 つずつ決める）** | 今の方針と同じ。依存が少ないほど、壊れにくく、安全 |
| D7 | AI 操作の渡し方 | **`--ai`・`--answer` を足し、今の環境変数も読む**（5.4） | コマンドを見れば、何を答えたかが分かる |
| D8 | sf の呼び方 | **まずは今と同じく、`sf` を外から呼ぶ。Windows では中の JS を Node で直接起動する**（7.1） | 今の動きを確実に引き継げ、Windows の引用符の危険を避けられる |
| D9 | 段階の順番 | **11.2 のとおり（Actions で動くものから）** | Windows の難しさを、最初に当てない |
| D10 | sf のプラグイン・Cloudflare | **今回は作らない。境界の決まり（3.4）だけ守る** | 作り直しを、まず終わらせる |
| D11 | sf-tools の版の上げ方 | **`sft project upgrade` で、feature として一方通行に上げる。Dependabot は使わない**（4.3） | 一方通行の決まりに乗る。版とワークフローが一緒に変わる |
| D12 | 版の更新の PR の、一方通行の規則 | **リリースの対象が空でも、sf-tools の版（`sf-tools/package.json`・ロックファイル）と `.github/workflows/` を変えた PR には、前の段階の印を求める。`sf-tools/config/` は含めない**（4.3） | 今は対象が空の PR を確かめないので、main に直接入れられる。`branches.txt` を含めると、段階の増減の手順が成り立たない |
| D13 | 検証用のプロジェクト | **`force-test-ts` を新しく作る**（11.1） | 毎日使う force-test-win・mac を、シェルのまま確かめ続けられる |
| D14 | 正式の版の公開の守り | **4.5 の 5 つをすべて必須**（main に入っている・CI と e2e が緑・タグの Ruleset・**npm の staged publishing での TAMAさんの承認**。承認の方法は 2026-11-29 に、GitHub の environment から変更） | 配布は全員に届く。今の main の守りと同じ強さにする。承認を npm の 2 段階認証にし、公開元の設定で直接の公開を許さなければ、GitHub 側が破られても公開されない |
| D15 | 版をまたぐ互換 | **同じメジャー版の間は 4.7 の形を変えない。同じメジャー版のどの版との間でも、両方の向きに読める。形を変えるときは、全段階が新しい版になるまで、古い形でも書き続ける**（4.7） | 版の更新は develop が先なので、古い staging・main が、新しい develop の書いたものを読む |
| D16 | Salesforce CLI などの自動の更新 | **しない（決定済み。2026-11-29）** | 何が更新されたかを、人が単独で動かして見る |
| D17 | 公開のワークフロー | **`publish-next.yml` と `publish-latest.yml` に分け、npm の公開元の設定も別にする。公開元の設定は `npm stage publish` だけを許し、TAMAさんが npm で承認する**（4.5。2026-11-29 に変更。2026-12-01 に、段階 2 までは `next` 側も同じにした） | `next` の公開の経路から、`latest` が出ないようにする |
| D18 | 画面の主 | **VS Code の拡張機能。ターミナル版も残す**（6.5。2026-11-30） | 開発者は、もともと VS Code の中で作業する。AI とランチャーとエディタが、1 つの画面にそろう |
| D19 | AI との連携 | **MCP（`sft mcp`）。特定のエージェントに縛らない**（6.6。2026-11-30） | 許可されるエージェントは、会社ごとに違う。主なエージェントは MCP に対応している |
| D20 | AI の操作の確認 | **MCP の経路では、組織を変える操作の「はい」は、拡張機能があるとき、人の画面でだけ押せる。共有の組織・本番・管理者向けの拒否は、今のまま**（6.6。2026-11-30。2026-12-01 に、MCP の経路に限ると明記） | 端末を使える AI は、コマンドに答えを渡せる（`--ai --answer`）し、sf CLI を直接使える。そこは、AI の振る舞いの決まりで守る。仕組みで守れる範囲を広げるかは、段階 7 で決める |
| D21 | 試しの版の公開 | **段階 2 までは、待ちに置くだけにして、TAMAさんが npm で承認する。ワークフローは手で起動する。段階 2 で見直す**（4.5。2026-12-01） | 公開は取り消しにくい。守りを、手順ではなく npm の承認に置く |
| D22 | 段階 0 の `force-test-ts` の組織 | **空の Developer Edition を 1 つ使い、段階は `main` だけ。足りなくなったら `--add-tier` で増やす。定期の取り込みは止める**（2026-12-01） | 段階 0 は 1 つで足りる。毎日使う組織と混ぜない。Actions の無料枠を使わない |
| D23 | 段階 2 までの公開の中身 | **`bin/sft.js` と `dist/` だけ**（4.1。2026-12-01） | 作り直していない雛形と設定を配らない |
| D24 | 設計書になかった追加の承認（2026-12-07。独立レビューの指摘 6） | **次の 4 つを、設計に加える: ①環境変数 `SFT_NO_UPDATE_CHECK=1`（起動時の新しい版の知らせを省く）②環境変数 `SFT_DEBUG=1`（ランチャーの受け渡しを stderr に出す）③`sf-tools/config/reviewers.txt`（`sft pr` の PR に付けるレビュアー。1 行に 1 人・`#` はコメント・なければ指定しない）④`doc/dev-guide.md` の e2e の節目の表（いつ回すか）** | どれも、動作を足すだけで、一方通行・安全ガードを緩めない。実際に使われているので、設計書に残す |
| D25 | PR の先端の sft を動かす位置 | **組織にログインする前（wf-validate・wf-release。2026-12-07）** | PR の作者が書き換えられるコードを、組織の認証情報がある環境で動かさない |
| D26 | 確認の省略の判定 | **TypeScript 版も、`GITHUB_ACTIONS=true` だけでは省略しない。`isRealGithubActions`（org.ts）を使う。対象は、確認・警告を省く・管理者向けの拒否を外す箇所（release・metasync・update-secret）。更新の知らせ・ログの取得などの「省く側が安全」な箇所は、そのまま**（2026-12-07。シェル版は 2026-12-02） | 手元の誤操作と、AI の迂回を防ぐ |

## 13. 将来

- **sf のプラグイン**: `src/core/` をそのまま使い、`src/commands/` を oclif のコマンドに差し替える。`sf` の中で動くので、`sf` を呼ぶたびの起動（1〜2 秒）がなくなる。配り方は `sf plugins install`。フックのように、何度も呼ぶものは、`sft` のまま（sf の起動の費用が、毎回かかるため）
- **Cloudflare**: `src/core/` を Workers で使う。境界の決まり（3.4）を守る

- **ほかの道具から取り入れる候補**（2026-11-30 に sfdx-hardis と比べて見つけたもの）。どれも、一方通行の決まり（1.3）と、ターゲットファイルで人が対象を決める決まりは変えない
  1. **本番で、変更に関係するテストだけを動かす**: ターゲットファイルの Apex クラスから、テストのクラスを見つけて、`--tests` に渡す。本番のリリースの時間を縮める。見つからないときは、今と同じ動きにする（止める側）
  2. **組織の側の変更を、上書きしないかの警告**: リリースの検証（wf-validate）で、対象の部品が、前のリリースのあとに組織の側で変えられていないかを比べ、PR に警告を出す。sf-metasync の取り込みの記録が使える
  3. **フローの変更を、色分けして PR に出す**: フローの XML の差を、追加・削除・変更の図にして、PR のコメントに出す
  4. **デプロイのエラーの、よくある原因と直し方の表**: Salesforce が返すエラーの文と、日本語の説明・直し方の表を持つ。AI を使わずに、画面・ログ・PR に出す（AI に渡す前に、まず表で答える）
  5. **組織の監視の項目を足す**: ガバナ制限・セキュリティの検査・使っていないメタデータ・非推奨の API。sf-metasync の定期の実行に、読み取りだけの検査として足す
- 取り入れないもの（考え方が違うため）: Git Flow の hotfix（main への直接の直し）・git の差分による自動の削除・版を固定しない運用（`latest`）

## 14. 危険と対策

| 危険 | 対策 |
|---|---|
| `npx sft` が、npm の別人の `sft` を入れて実行する（CI では確認なしで入る。secrets のある環境で動く） | `npx` を、どこでも使わない。入れた場所を直接呼ぶ。静的な検査で禁止を確かめる（8 章） |
| 作り直しの途中で、今の知恵が漏れる | 11.4 の対応表（必須の項目つき）。今のテストを「確かめていることの一覧」として使う |
| 並行期間の二重の作業 | 今のシェルには、不具合の直しだけを入れる（11.1） |
| Windows の `.cmd`・端末・パスの癖 | 中の JS を直接起動する（7.1）・起動のテスト（7.2）・段階 0 で先に試す |
| ブランチごとに版が違って壊れる | 4.7 の凍結と、版をまたぐテスト（8 章） |
| 版の更新が、一方通行を飛ばす | `sft project upgrade` と、D12 の規則（4.3） |
| npm の公開の手違い（秘密情報の混入など） | `files` で許すものだけ・公開物のファイルの一覧の完全一致の検査（8 章） |
| 開発中の版が、全員に届く | 試しの版は `next` の札だけ（最初の公開の例外は 4.5）。`latest` は 4.5 の 5 つの守りを通ったときだけ。公開のワークフローを 2 つに分ける（D17） |
| `next` の公開の経路から、`latest` が出る（npm の trusted publishing は、札を制限しない） | 段階 2 までは、どちらの公開元も待ちに置くだけで、TAMAさんが npm で承認する（4.5・D21）。自動の公開を許すときは、決め直す |
| 版の固定をすり抜けて、別のプログラムが動く | 作業ツリー（一番上は git に聞く）の中だけを使う・版の形・入手元・名前を確かめ、違えば止まる（4.2）。リポジトリに含めて配られた `node_modules` は見抜けない（信頼しないリポジトリで `sft` を動かさない） |
| e2e で確かめた物と、公開する物が違う | ツリーのハッシュと `npm pack` の中身の比べ（4.5 の守り 3） |
| npm のアカウントの乗っ取り | 2 段階認証を必須にする。trusted publishing で、npm のトークンを置かない |
| 端末でないときに、秘密の入力が画面に出る | 受け付けない（5.5） |
| フックで `node` が見つからず、コミットが止まる | 探す順番（5.7）。止まったときの文面で、事実を示す |
| PowerShell の実行ポリシーで `sft.ps1` が止まる | 文書サイトの案内（4.2） |
| AI が、DX MCP Server を使って、sf-tools の守りを通らずに組織を変える | DX MCP Server の許可の一覧を、自分の組織だけにする案内（6.6）。共有の組織・本番は、GitHub の側（一方通行・Ruleset）でも守っている |
| エージェント側の「毎回許可」で、確認が素通りになる | 組織を変える操作の確認は、拡張機能の画面で人に出す（D20） |
| AI に、個人の情報を含むログが渡る | 管理者の設定で止められる。伏せる範囲は段階 7 で決める（6.6） |
| 拡張機能と `sft` の版が合わない | 拡張機能は中身を持たず、固定の版の `sft` を呼ぶ。やり取りの形に版を付ける（6.5） |

## 15. 未確認の事項（段階 0 で確かめる）

2026-11-29 に、段階 0 の前に、Windows 11 の手元（Node 24.14・npm 11.14・sf 2.159.7）の使い捨ての試しと、npm の公式文書で調べた。

| # | 事項 | 状態 | 結果 |
|---|---|---|---|
| 1 | Windows での、npm の起動ファイルから中の JS を探して、Node で直接起動するやり方（7.1）。Salesforce CLI・npm・gh | **確認済み** | `sf.cmd` は cmd-shim の形（`"%_prog%" --no-deprecation "%dp0%\node_modules\@salesforce\cli\bin\run.js" %*`）。**`.cmd` に書いてある Node の旗（`--no-deprecation`）も、同じく渡す**。直接起動で、空白・`"`・`&`・`%`・`^`・`!`・日本語・空の引数・`\` で終わる引数・`\|`・`<>` の 11 個が、そのまま届いた。`cmd` を通すと、`"` で切れ、`<in>` が読み込みの記号になって失敗した。起動の時間は、直接起動と `cmd` 経由で同じ（約 2.8〜3 秒）。**npm は形が違う**: `npm.cmd` は、`npm-prefix.js` で全体の場所を聞き、そこに npm があれば優先する（この手元は、`AppData\Roaming\npm` の npm が動いていた）。同じ順で探す。gh・git は `.exe` を、シェルなしで、そのまま起動できた |
| 2 | mintty・Windows Terminal・VS Code の端末での、キー 1 つの読み取り（6.2） | 一部確認 | **mintty（Git Bash の窓・UCRT64。今の sf-start が動く端末）: 確認済み**。stdin は端末・raw モードで、`y`・Enter（`0d`）・Esc（`1b`）・↑（`1b5b41`）・数字・Ctrl+C（`03`）の 6 つすべてが Enter なしで届き、抜けたあと端末が元に戻った（以前の Node は mintty で stdin が端末にならなかったが、今は問題ない）。**VS Code の端末（PowerShell）: 確認済み**（6 つすべて、Esc も届いた）。**Windows Terminal（コマンドプロンプト）: 確認済み**（`y`・Enter・Esc・数字・`q` が届いた。↑・Ctrl+C は押していない）。ただし、Windows 11 の既定の端末として開いたときは、環境変数 `WT_SESSION` が無かった（端末の種類を、環境変数で見分けることに頼らない）。Claude のアプリの端末（ConPTY）: 確認済み（6 つすべて。1 回目は Esc が出なかったが、2 回目に届いた＝押し漏れだった）。**2026-12-01: 本実装の `src/io/keys.ts` でも、mintty で `y`・Enter・Esc・↑・数字・Ctrl+C の 6 つを確認**（手動の確認 `tests/ts/manual/key-check.ts`）。macOS の端末は未確認 |
| 3 | npm の trusted publishing の条件と、最初の 1 回の公開の方法（4.5） | **0-5 の前に確かめ直す**（2026-12-01 の独立レビューでは、「先にパッケージが要る」の記述を確かめられなかった） | 条件: npm 11.5.1 以上・Node 22.14 以上・GitHub が用意するランナー・ワークフローに `id-token: write`。登録は**パッケージの設定**で、ワークフローのファイル名（`.github/workflows/` の中・拡張子つき）を書く。**以下は未確認（0-5 の前に確かめ直す）**: 登録には先にパッケージがあることが要る（そのため、最初の 1 回は TAMAさんが手元から公開する）という点・staged publishing では `0.0.0-stage` の仮の版が先にできるという点・登録から 2 日以内に最初の公開を成功させないと登録が無効になるという点。1 つのパッケージに、登録は 10 個まで（`next`・`latest` を分けられる。D17）。公開元の証明（provenance）は、公開リポジトリ・公開パッケージなら自動で付く。登録のあと、パッケージの「Publishing access」を「2FA を必須にし、トークンを禁止」にするのが推奨 |
| 4 | `@tama-create` の名前の範囲が取れるか（4.1） | **済み** | 2026-11-29 に、npm のユーザー `tama-create` を作った（2 段階の認証つき） |
| 5 | 全体の `sft` から中の版への受け渡し（`import(pathToFileURL(...))`）の、Windows での動き（4.2） | **確認済み** | フォルダ名に空白・日本語・`#`・`%`・それらの混在がある 5 か所で、`pathToFileURL(...).href` の `import()` が動き、`main(argv)` の引数と戻り値（終了コード）が渡った。素の絶対パスの `import()` は、5 か所すべてで失敗した（`C:` が URL のスキームに見える）。**骨組みでも確認**: `npm pack` した包みを、`npm install -g --prefix` で全体に、`npm install --prefix sf-tools` で中に入れ（ネットにつながない）、全体の `sft.cmd` を、プロジェクト（名前に日本語・`#`）の 2 段下から動かすと、中の版が動き、終了コードもそのまま返った。凍結した入口は、渡した先でもう一度探さない印（環境変数）を付ける。`node_modules` の中の `.ts` は、型を外す機能が効かない（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`）ので、公開物は組み立てが必須（3.3・4.6 のとおり） |
| 6 | yml の中のシェルを `sft ci` に移したときの、軽いジョブの時間の増え方（4.6） | 未確認 | 段階 2 で測る |
| 7 | npm の trusted publishing が、GitHub の environment を確かめるか（4.5） | **不要になった** | npm の登録に「Environment name」の欄がある（任意）。合わない environment からの公開を断るかは、文書に書いていない。`latest` の承認を staged publishing に変えたので、守りの条件ではなくなった（下） |
| 8 | VS Code の MCP の登録の API（`registerMcpServerDefinitionProvider`）が、提案の段階か正式か（6.6） | **正式（2026-12-11 に、型定義 1.101.0 で確認。VS Code 1.101 から）** | 対象にする VS Code の版で確かめる。Cursor は別の API（`vscode.cursor.mcp.registerServer`）を持つ |
| 9 | DX MCP Server の許可の一覧で、組織を本当に絞れるか（6.6） | 未確認（段階 7 で確かめる） | 一部の文書では、DX MCP Server はベータの扱い |
| 10 | VS Code の Marketplace の公開者のアカウントと、Open VSX（Cursor などが使う拡張機能の置き場）（6.5） | 未確認（段階 7 で確かめる） | |
| 11 | npm の公開物に入らないファイル名（4.1・8 章） | **済み（2026-12-04。雛形は `templates/gitignore.template`。`03_repo_create.sh` が `.gitignore` に戻す）** | npm は、`.gitignore` という名前のファイルを公開物に入れない（2026-12-01 に `npm pack` で確認。`templates/` と `config/` で抜けるのは `templates/.gitignore` だけ）。このままでは、新しい版で作った force-* に `.gitignore` が入らない。雛形は別の名前で持ち、置くときに `.gitignore` にする。**抜けの検査は先に入れた**（2026-12-04）: `tests/ts/pack.test.ts` が、`files` に書いたフォルダの中で Git が追跡しているファイルが、すべて `npm pack` に入ることを確かめる。`files` に `templates/` を足したとき、`templates/.gitignore` が残っていると赤くなる |
| 12 | Node の `fs.cpSync`（雛形を置く処理で使う場合） | **分かった（使わない）** | Node 24.14 の Windows では、日本語を含む場所へのフォルダのコピーが、**エラーを出さずに何もコピーしない**（2026-12-01 に確認。テストの中では、プロセスごと落ちた）。ファイルが黙って欠けるので、本体では `fs.cpSync`・`fs.cp` を使わず、自分で 1 つずつコピーする。静的な検査で確かめる（Node の版を上げるときに、もう一度確かめる） |

**開発の道具の試し（D5。2026-11-29・Windows）:** TypeScript 7.0.2（ネイティブ版）・Biome 2.6.7・`@types/node` 24.19.2 を、試しの場所にだけ入れて確かめた（`--ignore-scripts`）。
- `tsc --noEmit` は、型の誤り（TS2322）と、`enum`（TS1294。`erasableSyntaxOnly`）を見つけ、終了コード 1。変換は約 1 秒で、`import` の `.ts` を `.js` に書き換えた（`rewriteRelativeImportExtensions`）。変換した `dist` で、上の 5 の受け渡しも通った。`npm pack` の中身は、`bin/sft.js`・`dist/`・`package.json` だけ
- Biome の推奨の規則は、`any`・`==`・`debugger` を見つけ、終了コード 1（5 ファイルで約 40 ms）。**`biome migrate` は、`"recommended": true` を `"preset": "none"`（規則なし）に書き換えた**。設定を作ったら、わざと誤りを入れたファイルで、規則が効いているかを確かめる（CI の検査にも入れる）
- 大きさ: TypeScript 7 は Windows の実行ファイルを含み、`node_modules` は 144 MB になった（開発と CI だけ。利用者の手元には入らない）

**新しく分かったこと（2026-11-29 に採用）:** npm に **staged publishing** がある（npm 11.15.0 以上）。`npm stage publish` は公開の待ちに置くだけで、メンテナーが npm の画面か CLI で、**2 段階の認証で承認したときに、はじめて公開される**。trusted publishing の登録ごとに、「待ちに置くだけ」か「直接の公開も許す」かを選べる。`latest` の承認を、GitHub の environment からこちらに変えた（4.5・D14・D17）。そのため、7（npm が environment を確かめるか）は、守りの条件ではなくなった（確かめなくてよい）。

（Type Stripping は、Node 24.14 で実機確認済み。22.18 で既定で有効・警告なしになったことは、リリースノートで確認した。最低の版を 24 にしたので、未確認の事項から外した）

## 16. レビューの記録

| 回 | レビュアー | 日付 | 結果 |
|---|---|---|---|
| 1 | 独立したエージェント（この会話を知らない Claude） | 2026-11-29 | 21 件（重大 4・中 12・軽 5）。退けたものはない。20 件をこの改訂で反映した。#21（今の雛形の `templates/sf-start.sh`・`sf-restart.sh` が、存在しない場所を呼ぶ不具合）は、作り直しとは別に、今のシェルで直す |

| 2 | 同じエージェント | 2026-11-29 | 承認しない（前回の 20 件は承認・#5 は不十分）。新しい指摘 11 件（中 5・軽 6）。すべてこの改訂で反映した: N1（e2e と公開物の同一性）→ 4.5 の守り 3 / N2（`latest` の技術の守り）→ 4.5・D17・14 章 / N3（D12 の範囲）→ 4.3・D12 / N4・#5（互換の向き）→ 4.7・8 章・D15 / N5（`upgrade` の版の受け渡し）→ 4.3・4.7 / N6（フックの版の確認）→ 5.7 / N7（凍結した入口）→ 3.3・4.6・4.7・5.7 / N8（`run.js` の探し方）→ 7.1 / N9（130）→ 5.1 / N10（15 章の 7）→ 15 章 / N11（キャッシュの鍵）→ 4.6 |
| 3 | 同じエージェント | 2026-11-29 | 承認しない（前回の 12 件のうち 11 件を承認・N2 は不十分）。新しい指摘 3 件（中 1・軽 2）。反映した: M1（mm は PR を通らないので CODEOWNERS では止まらない）→ 4.5 の (a)(b)・14 章 / M2（`bin/sft.js` が公開物にない）→ 4.1 / M3（版を飛ばす `upgrade`）→ 4.7・8 章 |
| 4 | 同じエージェント | 2026-11-29 | **承認する**（M1〜M3 をすべて承認・新しい問題なし。15 章の事項は、段階 0 で解く条件）。補足: 毎日の確認（4.5 の (b)）は schedule で動き、schedule は既定のブランチ（main）のワークフローで動くので、development で書き換えても止められない |
| 5 | 独立したエージェント（別の、この会話を知らない Claude） | 2026-12-01 | 対象: TypeScript 版の段階 0 の 1〜4 回目のコードと、4 回目の承認より後の追記。**承認しない**（18 件: 重大 3・中 10・軽 5。重大は、固定の探索が上の階層まで届く・入れ直した直後に古いコードが動く・公開の準備が足りない）。直して、再確認を受ける |
| 6 | 同じエージェント（5 回目と同じ） | 2026-12-01 | **承認しない**。大部分の直しは承認。残り: 入れ直した直後に古いコードが動く（ジャンクション越し）・空の `.git` での植え込み・強みの表の一文・テストの見逃し 2 つ・軽い新しい指摘 5 つ。直して、再確認を受ける |
| 7 | 同じエージェント | 2026-12-01 | **承認する**（最初の公開を止める指摘はない）。新しい軽い指摘 4 つ（一番上が今の場所の上にない場合・`GIT_CEILING_DIRECTORIES`・JWT の伏せる範囲・テストの見逃し 2 つ）は直して、確認を受ける |
| 8 | 同じエージェント | 2026-12-01 | 7 回目の軽い指摘 4 つのうち、3 つ（一番上が今の場所の上にない場合・`GIT_CEILING_DIRECTORIES`・テストの見逃し）は承認。**JWT の伏せる範囲は承認しない**（8 MB ほどの長い英数字の並びで、正規表現が例外になる） |
| 9 | 同じエージェント | 2026-12-01 | **承認する**。残る指摘はない（コミット 4eb740f） |
| 10 | 独立したエージェント（この会話を知らない Claude） | 2026-12-07 | 対象: development の 130 件ほどのコミット（段階 5〜6 の途中）。重大な問題なし。指摘 1・2（冒頭コメントの `#` 抜け・e2e の `sft_version` の入力検査）は c04c487 で直した。3（TS の確認の省略の判定）→ D26、4（PR の先端の sft の位置）→ D25、6（設計外の追加）→ D24。5 は意図どおり、7 は段階 6 の C で対応（呼び出し側が、ガードを通したあとに `GITHUB_ACTIONS`・`CI` を外す）。8 は、公開がすべて本人の指示だったことを確認 |

1 回目の主な反映先: 重大 1（Dependabot と一方通行）→ 4.3・D11・D12 / 重大 2（`npm ci` とロックファイル）→ 4.2・D3 / 重大 3（`npx` の危険）→ 3.1・14 章 / 重大 4（e2e と公開）→ 4.5・4.6・D14 / 中 5〜16 → 4.7・4.2・5.1・5.4・5.5・7.1・5.7・2.4・2.2・11.1・11.5・3.4・6.3 / 軽 17〜20 → D4・4.4・4.5・4.2・8 章
