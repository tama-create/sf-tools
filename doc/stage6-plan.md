# 段階 6（切り替え）の作業計画

> 2026-12-06 作成。設計の正本は `doc/design/rebuild-design.md` の 11 章。ここは、その実施の順序・棚卸し・各段階の「終わった」の条件を書く。
> 方針（2026-12-06 決定）: **先に TypeScript の道具と CI を揃え、最後にシェルを消す。** それまで、シェルを消さず、rr（main への配布）も止めたままにする。

## 1. 棚卸し（2026-12-06 時点）

### 1.1 消すシェルのファイル（git 管理で 150 本）

| 場所 | 本数 | 内容 |
|---|---|---|
| `bin/` | 20 | シェル版のコマンド（`sf-*.sh`）。TS 版は `sft`（`src/commands/`） |
| `lib/` | 15 | 共通ライブラリ。TS 版は `src/core/`・`src/io/` |
| `phases/` | 34 | `sf-project.sh` などの部品 |
| `tests/` | 81 | シェルの単体テスト 69・e2e の道具 10・結合テストの部品 2 |

### 1.2 TypeScript に移す開発の道具（5,094 行）

| 道具 | 行数 | 役割 | 移し先の案 |
|---|---|---|---|
| `tests/e2e/lib.sh` | 1,072 | e2e の共通部品 | `tests/e2e/lib.ts` |
| `tests/e2e/scenario.sh` | 1,222 | 実環境のシナリオ | `tests/e2e/scenario.ts` |
| `tests/e2e/run.sh` | 935 | 通し検証の本体 | `tests/e2e/run.ts` |
| `tests/e2e/bootstrap.sh` | 346 | e2e の土台づくり | `tests/e2e/bootstrap.ts` |
| `tests/e2e/doctor.sh` | 249 | e2e を動かせる環境の確認 | `tests/e2e/doctor.ts` |
| `tests/e2e/cleanup.sh`・`ci-*.sh` | 248 | 後始末・CI の準備・通知 | `tests/e2e/*.ts` |
| `tests/e2e/needs-e2e.sh` | 76 | rr の前の「e2e が要るか」の判定 | `tools/needs-e2e.ts`（対象のパスを TS 版に合わせる） |
| `tests/docs-stamp.sh` | 150 | 文書の印の確認・更新 | `tools/docs-stamp.ts`（H で、文書の書き直しと一緒に移す。印は、シェルの冒頭コメントの cksum なので、基にするコードが TS に替わる H で、印の作り直しになる） |
| `tests/run_tests.sh` | 663 | テストの実行（分割・変更分だけ） | `npm test` と `node --test` に置き換え（分割は CI のマトリクス） |

実行は `node <ファイル>.ts`（Node 24 は型を取り除いて動かせる）。外部のパッケージは増やさない。

### 1.3 CI の切り替え

- `test.yml`: シェルの全件テスト（3 OS・分割）と shellcheck → 削除。TS の検査は `test-ts.yml` に集約済み。
- `e2e.yml`: シェルの道具を呼んでいる → TS の道具を呼ぶ形に書き換え。
- 必須チェック（Ruleset `protect-main` の 11 個）の名前が、ジョブ名と一致している必要がある（`doc/dev-reference.md` 9.5）。シェルのジョブを消すときは、Ruleset も同時に更新する。

### 1.4 雛形・文書

- `templates/`（シェル版のワークフロー）→ `templates-ts/` に入れ替える（設計 4.6）。入れ替えるまで、シェル版の `sf-project.sh` は `templates/` を読む。
- `CLAUDE.md`・`README.md`・`doc/*.md`・`site/`・`templates` の `CLAUDE.md`・`AGENTS.md` を TS 版の言葉に書き直す。

## 2. 順序

| 順 | 作業 | 終わった条件 |
|---|---|---|
| A | `needs-e2e` を移す（`tools/needs-e2e.ts`。済み 2026-12-06）。`docs-stamp` は H に回す | TS 版が動き、テストがある。CLAUDE.md・文書が指す先は、G でシェル版を消すときに替える |
| B | `tests/run_tests.sh` を `npm test` に集約し、CI を TS のみで緑にする（シェルのテストは、まだ消さない） | `test-ts.yml` だけで、3 OS が緑 |
| C | e2e の道具を移す（lib → bootstrap・doctor・cleanup → run → scenario）。1 本ごとに、実機で動きを確かめる | TS 版の e2e が、テスト用の組織で緑（121 件以上） |
| D | `e2e.yml` を TS の道具に切り替える | Actions の e2e が緑 |
| E | `templates/` を `templates-ts/` に入れ替える。**G と一緒に行う**（2026-12-07 判断: `templates/` の中身を替えると、シェルのテスト約 10 本（`test_wf-*.sh`・`test_sf-update-workflows.sh` など）が、シェル版のワークフローを読んでいて壊れる。直すには、そのテストを消すしかなく、削除は G で確認を取るため）。先に F を進める | `sft project create`・`update-workflows`・e2e が緑 |
| F | force-test-win・force-test-mac を `sft project upgrade` で新しい作りにする | 2 つの実機で、1 日の作業（check → dryrun → deploy → Push & PR）が通る |
| G | シェルの 150 本と、`test.yml`・shellcheck・`.shellcheckrc` を消す。Ruleset の必須チェックを更新する | リポジトリのシェルが 0 本（雛形の `.git/hooks` の数行を除く） |
| H | 文書・CLAUDE.md・AGENTS.md を書き直す | 文書の印の検査が緑 |
| I | 1.0.0 の公開の準備（`private` を外す・版・`latest` の札・包みの中身を目で確かめる）。**公開は TAMAさんの操作** | 公開の直前の状態まで用意して報告 |

- A〜E は、シェルの毎日の使い方を壊さない（足すだけ・読み先を変えるだけ）。
- F は、実機（組織）に触れる。変える前に、変更内容を TAMAさんに見せる。
- G と I は、取り戻しにくい。G は F の確認のあと、I は G のあとに、それぞれ別の確認を取る。
- 各区切り（A・C・E・G）で、独立した確認（レビュー）を入れる。

### 2.1 H（文書の書き直し）の棚卸し（2026-12-07）

G のあと（シェルのコマンド・ファイルが消えたあと）に、次の順で行う。対象は、`*.md` 27 本（約 8,800 行）と `site/` の HTML 14 本。

| 順 | 対象 | 内容 |
|---|---|---|
| 1 | `tests/docs-stamp.sh` → `tools/docs-stamp.ts` | 文書の印（`doc/doc-stamps.txt` の 108 行）を、シェルの冒頭コメントの cksum から、TS のコードの冒頭コメントへ。印を作り直す |
| 2 | `CLAUDE.md`（309 行・`.sh` への言及 51 か所） | mm・rr の手順・テストの決まり・シェルの規約（run ラッパー・Bash 3.2・GNU 固有の禁止）を、TS 版の決まりに。シェルの規約の節は消す |
| 3 | `doc/dev-reference.md`（1,315 行）・`doc/dev-guide.md` | スクリプト別の処理概要を、`src/commands/`・`src/core/` の説明に |
| 4 | `README.md`・`site/`（HTML 14 本） | コマンドを `sft` に。ランチャー・インストール・管理者ガイド・リファレンスを TS 版の言葉に。`commands-auto.html` は、`sft` の定義から自動で作る形を検討する |
| 5 | `templates/CLAUDE.md`・`templates/AGENTS.md`（force-* に入る 1 行） | `sft` を指す |
| 6 | 設計書（`doc/*-design.md`・`sf-*.md` など） | 書き換えない。冒頭に「シェル版の設計。TS 版では `src/` が正本」と注記する |

## 3. 注意

- e2e は、テスト用の組織の Actions の無料枠（月 2,000 分）を使う。C・D の確認は、手元で必要な分だけ動かし、Actions の e2e は、D の終わりと E・F の終わりにだけ動かす。
- 手元の Windows は、プロセスの起動が 1 回約 1 秒かかる。e2e の移し替えでは、呼び出しを同時に動かせるところを同時にする。
- 移し替えの途中で、シェル版の e2e が必要になった場合に備えて、G まではシェルの道具を消さない。

## 4. C の進み（2026-12-07 時点）

「部品」は、外との出入りを ctx で受け取る形で TypeScript に移し、単体テスト（偽物）で確かめた。実機（読み取りのみ）でも、doctor と掃除の一覧を確かめた。

| 順 | 移し先 | 元（`lib.sh` など） | 状態 |
|---|---|---|---|
| 1〜3 | `guards.ts`・`remote.ts` | 名前の判定・ガード・鍵一式・段階の判定・リポジトリ/アプリ/Apex の一覧と削除 | 済み |
| 4 | `session.ts` | 認証 URL の取得・sf のエイリアスの保存と復元・管理用ログイン | 済み |
| 5 | `cleanup.ts` | ローカルの一覧と削除（名前に加え、置き場所も照合）・Salesforce の掃除・一括の掃除 | 済み |
| 6 | `github.ts`・`remote.ts` | PR の作成・マージ・クローズ・コメント・リリースの印・実行の取り消し・Hello の配備と件数 | 済み |
| 7 | `report.ts` | 秘密の検査・版の選択・前回のフォルダ探し・OS の表示・記録の 1 行・失敗ログの整形 | 済み |
| 8 | `doctor.ts` | `doctor.sh`（実機で確認: 18 件 OK。残り 2 件は、この PC の gh のアカウントと、作業フォルダの設定） | 済み |
| 9 | `context.ts`・`cleanup-cli.ts` | 鍵一式の読み込み・ガード・本物のファイル操作・`cleanup.sh`（実機の一覧で確認） | 済み |
| 10 | `bootstrap.ts` | `bootstrap.sh`（鍵一式をつくる・`--add-orgs`・`--refresh-orgs`）。実機の `--refresh-orgs` で、3 組織が有効と確認 | 済み |
| 11 | `run-input.ts`・`shims.ts`・`run-core.ts` | `run.sh` の土台: sft の質問への入力の組み立て・差し替えコマンド（sf・code・git・ブラウザ。Node だけで動く。実機の Windows で、sft の起動の仕組みを通して動くことを確認）・確認の記録（chk）と sft の実行（出力のファイル・経過の表示・上限時間・作業フォルダの外では実行しない） | 済み |
| 12 | `repo-state.ts`・`run-project.ts`・`run.ts`（第 1 段） | 前掃除 → `sft project create` → Secret・Variable・ブランチ・ワークフロー・管理者用フォルダ・Token の漏れの確認 → 後掃除・検証の記録。Actions の確認・`--add-tier`・`--resume`・`--interrupt` は未移植 | 済み（実機の Windows で 43 件成功 / 0 件失敗・10 分 43 秒。公開版の sft 1.4.0-dev.17 で動かす。4.1 の注意） |
| 13 | `run-hello.ts`・`run.ts` の `--resume` | Hello World のリリースと削除（`sft job`→`sft`→`sft dryrun`→`sft push`→PR→wf-validate→マージ→wf-release→リリースの印→組織のクラス）・`sft pr`・`sft deploy` の拒否・再削除・wf-sequence（2 層以上）。実機の Windows（`--resume`・1 層）で 44 件成功 / 0 件失敗・22 分 16 秒。`sft pr`・`sft deploy` は、あとから実機で個別に確認。2 層・3 層・wf-sequence・`--interrupt` は未確認 | 1 層は済み |
| 14 | `run-tier.ts` | `--add-tier staging`（管理者用のクローンから実行 → 組織への接続・Secret / Variable・ブランチ・PR → マージ → main の branches.txt・wf-release・伝播しない）。完全な通し（作成 → Hello World → `--add-tier`）が、実機の Windows（1 層）で 103 件成功 / 0 件失敗・38 分 52 秒 | 済み |
| 15 | `run.ts` の `--interrupt`（`run-project.ts`・`shims.ts` の git の差し替え） | `sft project create` を、初回コミットの push（Phase 8）でわざと失敗させ、「続きをやる」で再開する。止まった時点の状態（リポジトリ・main・進捗・出力の漏れ）と、再開後の初回コミットが 1 つであることを確認。単体テストは済み | 実機は未確認 |
| 16 | `scenario.ts`・`scenario-core.ts`・`scn-github.ts`・`run-context.ts`（第 1 段） | シナリオの土台（元に戻す仕組み・状態の記録と比較・名前で選んで実行）と、GitHub だけを使う 3 シナリオ（`log-secrets`・`manual-delete`・`validate-fail`）。`run.ts` の本物の ctx の組み立ては、`run-context.ts` に切り出した。単体テストは済み | 済み（実機は 17 で確認） |
| 17 | `scn-admin.ts`（`update-secret`・`sync-wf`） | `scenario.sh` の `scn_update_secret`・`scn_sync_wf`。シナリオ 5 本（`log-secrets`・`manual-delete`・`update-secret`・`sync-wf`・`validate-fail`）を、実機の Windows（2 層のリポジトリ・公開版 sft 1.4.0-dev.17）で実行し、すべて成功（6 分 54 秒）。2 層の通し（`run.ts --layout 2`）は 145 件成功 / 1 件失敗で、失敗（削除後の別名切れ）は直した | 済み |
| 18 | `scn-org.ts`（`cross-os`・`restart-org`・`metasync-diff`） | `scn_cross_os`（clone した記録の改行・`sft hook install` のフック・ワークフローが雛形と同じ）・`scn_restart_org`（`sft switch-org` で staging の組織に切り替え → `sft dryrun` → 元に戻す。差し替えの sf・認証 URL のファイル・エイリアスの保存と復元を、シナリオの側で用意する）。`scn_metasync_diff`（組織へ直接デプロイした Hello World が、wf-metasync で main に反映される。終了時に、組織の Apex と main のファイルを実行前に戻す）。実機の Windows（2 層）で 3 本とも成功（`cross-os`・`restart-org` は 6 分 29 秒・`metasync-diff` は 6 分 33 秒）。`deployHello` が、一時フォルダの EPERM でデプロイの成否を失う欠陥を、実機で見つけて直した | 済み |
| 19 | `scn-oneway.ts`（`one-way`）・`scn-tier.ts`（`tier-switch`） | `scn_one_way`（P へ順序どおり → 印・R2 の抜けで検証失敗・R1 違反で PR が止まる・そのままマージしても組織へ出さない）・`scn_tier_switch`（`sft project remove-tier` → 検証・リリースが止まる・手動実行できない → `add-tier` で戻す → また動く）。実機の Windows（2 層）で成功（`one-way` 13 分 44 秒・`tier-switch` 5 分 28 秒）。実機で、Slack の応答 JSON は日本語がエスケープされるため、止めた印は `:no_entry:` で見分けると分かった | 済み |
| 20 | `ci-fixture.ts`・`ci-mask.ts`・`ci-notify.ts` | `ci-*.sh` の移し先（Actions の e2e.yml が呼ぶ 3 つの手順）。単体テストは済み。Actions 上の実機確認は、段階 D（e2e.yml の書き換え）で行う | 単体テストのみ |
| 21 | `.github/workflows/e2e.yml`（段階 D） | TS の道具（`run.ts`・`scenario.ts`・`ci-*.ts`）を呼ぶ形に書き換え。sft は常に公開版（既定 `next`）を入れる。`tests/ts/e2e-workflow.test.ts` で内容を確認。**Actions の実機（4227cea・`development` への手動実行）で、Windows の通し検証とシナリオ 10 本・macOS のクライアント側が、すべて成功** | 済み |
| 22 | 独立レビュー（段階 6 C） | 指摘 8 件（終了シグナル・ファイルの有無と取得失敗・確認の空振り・出力の伏せ字・一時フォルダの保護・エイリアス一覧・tier-switch の後始末・テスト）に対応し、再確認の指摘 3 点も直した。最後の追加分（051b866）のレビュアー確認は未取得 | 対応済み・最終確認待ち |
| 23 | 段階 F（force-test-win・force-test-mac の切り替え） | 各リポジトリに、sft の版の固定（`sf-tools/package.json`・`package-lock.json`・`.gitignore` の `!sf-tools/package-lock.json`）と、TS 版のワークフロー 4 本（`sft project update-workflows`）を、同じブランチ `ts-migrate-20261207` で、develop → staging → main の順に PR でマージ（win は #36・#37・#38、mac は #14・#15・#16）。各段階で、順序チェック・対象ファイル確認が通り、`released-develop`・`released-staging`・`released-main` の印が付いた。組織へのリリースは起きていない（版・ワークフローだけの PR）。`sft project status` は、どちらも「不足なし」。1 日の作業（check → dryrun → deploy → Push & PR）は、TS 版の force-test-ts（`C:\Users\tamas\sf-dev\TSUTAO-TEST\force-test-ts`）で、TAMAさんが 2026-12-06 に確認済み（ワークフローと sft は、win・mac と同じ TS 版。win・mac は dev.17、force-test-ts はその時点で dev.16）。win・mac での同じ確認は、必須にしない | 済み |
| 24 | `run.ts --layout 3`（3 層の実機） | 実機の Windows・公開版 sft 1.4.0-dev.17・コミット f96a0c2（2026-12-07）で、**180 件成功 / 0 件失敗・64 分 48 秒**。9.7 の表は列がシェル版のため、H の書き直しで反映する | 済み |
| 26 | 段階 H の 3（`doc/dev-guide.md`・`doc/dev-reference.md`） | TS 版の地図と手順に書き直した（詳細は各ファイルの冒頭コメントが正本）。`tests/e2e/run.ts` に冒頭コメントを足した。**書き直しで見つけた残り:** Variable `SF_TOOLS_BRANCH` は、TS 版のワークフローでは使わないのに、`project create` が登録し、`status`・`verify` が確認し、`e2e.yml` のコメントにも残る（次の版で整理する） | 済み |
| 27 | 段階 H の 5（雛形の AI 向け案内） | `doc/ai-dev-loop.md` を `sft` のコマンドに直し、npm の公開物に含めた。雛形の `CLAUDE.md`・`AGENTS.md` は、固定した版の中の手順書を指す（`~/sf-tools` は npm 版にないため）。`sft` の起動の警告も合わせた。**注意:** 既存の force-test-* は古い行のままなので、次の版を入れると警告が出る（行を差し替える） | 済み |
| 28 | 段階 H の 4（`README.md`・`site/`） | `sft` の内容に直した。古い全体図の画像はページから外した（ファイルは残る）。`tests/ts/site.test.ts` を追加。直したコードの欠陥: `sft project verify` が `SF_TOOLS_BRANCH` の未登録で必ず止まる（シェル版からの欠陥）。**残り:** ① 管理者ガイドの細部は、シェル版の説明の呼び方を直したもので、冒頭コメントとの 1 行ずつの突き合わせ・独立レビューは未実施 ② TS 版は失敗時の `error.log`・`[ENV]` を残さない（`createLogger` が未使用） ③ `sft project create` の「sf-tools の版」の質問と `SF_TOOLS_BRANCH` の登録・確認は、次の版でなくす（e2e の入力の台本と一緒に） ④ 画面の見出しに旧名（`(sf-push)` など）が残る ⑤ `latest` の札は 1.4.0-dev.1。1.0.0 は番号がそれより小さくなるので、I で版の付け方を決める |
| 29 | 段階 H の 6 と、H の完了の条件 | 設計書 11 本に「実装の正本は `src/`」の注記。文書サイトを雛形のワークフローと画面の文言に突き合わせて誤りを直した（版・ワークフローの PR の扱い、PR の編集でも動くこと など）。印に本体（`src/core`・`src/ui`）の行を足し、全部を付けた。`tests/ts/docs-stamp.test.ts` が実際の文書の印を検査する（`--check` が緑 = H の条件）。突き合わせは作成者の自己確認で、独立レビューは未実施。**残り（次の版で）:** 雛形のワークフローの冒頭コメントに、シェル版の説明と `lib/project.sh` の記述が残る |
| 30 | 後片付け | 画面の旧名（`(sf-push)` など）・雛形と `config/` の古いコメントを直し、毎日のコマンドが失敗したら記録に `[ENV]`（版だけ）を残す。**以後の順番（2026-12-07 に TAMAさんが決定）:** ① 全体のコードレビュー・開発物のフォルダー構成・文書の書き方・ソースのインデントなどの調整 → ② VS Code の拡張機能 → ③ 最終テスト・動作確認 → ④ 公開（試しの版を npm に出すことも含めて、最後）。`rebuild-design.md` 11 章の「段階 7 は 1.0.0 のあと」は、この決定で置き換える |
| 25 | 段階 G（と E） | シェルのファイル 150 本と、シェルのテスト専用のファイル（`tests/mock-*.js`・`tests/package.json`・`tests/e2e/shims/`・`.shellcheckrc`・`test.yml` など）を削除。`templates-ts/` を `templates/` に移した。シェル版の雛形を前提にした処理（`shellTemplateDir`・`workflowsDir`・`tierWfBlock`）を削った。`tools/needs-e2e.ts` の対象のパスを TS 版に。TS の検査 664 件成功。**Ruleset の必須チェックの変更は、rr の直前に確認して行う** | 済み（Ruleset は rr の直前） |
| 残 | `dist-main`（TS 版では、Actions が固定した npm 版の sft を使うため、前提が変わる。移さない）。`--interrupt` の実機確認は、行わない（単体テストで確認済み。2026-12-07 判断） | `scenario.sh` の `scn_dist_main` | 対象外 |

### 4.1 実機で動かすときの注意（run.ts）

- **公開済みの sft を `E2E_SFT` に指定する**。開発中の `bin/sft.js`（版 0.0.0-dev.0）で作ったリポジトリには、固定する sft の版（`sf-tools/package-lock.json`）が入らず、Actions の wf-metasync が失敗する（Node のセットアップが、ロックファイルを探して止まる）。`e2e.yml` と同じく、`npm install --ignore-scripts @tama-create/sf-tools@next` を一時フォルダに入れて使う
- **gh は、鍵一式の `E2E_GH_USER`（tamashimon）のアカウントで動かす**（`GH_TOKEN` に `gh auth token --user tamashimon` を渡す）。鍵一式の Classic PAT（`E2E_PAT_TOKEN`）は失効する。`node tests/e2e/bootstrap.ts --refresh-pat` で取り替える（持ち主・Classic・repo と workflow の権限を確かめてから保存）
- **Windows の PowerShell から動かすときは、PATH に `C:/Git/usr/bin`（openssl・sh）を足す**。足りないと、sft の JWT 用証明書の生成と、`hook-install` のテストが失敗する
- **`sft job` の入力は 2 段階に分ける**。`sft job` は、固定した版を入れたあと、同じプロセスのまま中の版に引き継ぐ。このとき、先に読み込まれた入力の残りが失われる（人が端末で打つときは起きない）。① `sft job --name <名前>` に `Y`（作成）・`Y`（npm ci）だけを流し（組織のエイリアスの質問で入力が尽きて終わる。終了コードは見ず、固定した版が入ったことを確かめる）、② クローンの中で `sft`（引数なし）に、組織のエイリアス・ログイン先（`2`）を流す
- sft の出力は、画面にも流す（動いている様子を見せるため）。`sft job` の `npm install` は約 3 分かかる
- 一時フォルダの削除が、Windows で `EPERM` になることがある（sf の子プロセスが、少しの間、フォルダを掴む）。e2e の部品は、待ってやり直し、失敗しても成否を失わない。sft 本体（`src/io/temp-dir.ts` の `removeTree`）は、すぐの再試行で消せなければ、保留にして、10 秒おき・最大 1 分やり直し、終了時にも最後の 1 回を試す。それでも消せなかったものだけ、終了時に警告する
- 2 層以上では、`sft`（start）の `sf org logout --target-org e2e-job` が、同じユーザー（main の組織）の別名（`sf-tools-e2e-admin`）まで消す。削除用ジョブの起動のあと、「後ろの段階の組織に、まだ残っている」の確認が `NamedOrgNotFoundError` で失敗した（2 層の実機・2026-12-07）。後ろの段階の組織を調べる前に、管理用ログインをやり直す（run-hello.ts）。残りの 145 件は成功

### 4.2 run・scenario は、単純な移植ではない

`run.sh`・`scenario.sh` は、**シェル版のコマンド**（`sf-job.sh`・`sf-dryrun.sh`・`sf-push.sh`・`sf-pr.sh`・`sf-deploy.sh`）を呼び、その**出力の文言**（「全段階にリリース済みです」「テストクラス合計: 1件」「共有環境（予約名）のため」など）で確かめている。質問への答えも、シェル版の質問の順番に合わせて流している。TS 版だけの e2e にするには、これを `sft job`・`sft dryrun`・`sft push`・`sft pr`・`sft deploy` に置き換え、**sft の質問・出力に合わせて書き直す**必要がある。

- 質問の順番と文言は、`sft` の実機（force-test-ts の通し。2026-12-06）で確かめたものを基にする。書き直しのたびに、実機で動かして確かめる（1 回 約 26 分。Actions の無料枠を使うため、手元の `--resume` 相当で、短い確認を繰り返す）
- 先に、部品を `run.ts` の形にまとめ（段階ごとの確認の関数）、そのうえで `sft` の呼び出しを 1 つずつ差し替える順にする
- 区切りの独立レビューは、`run.ts` が動いた時点で入れる
