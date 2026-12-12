# 引き継ぎの確認表（TypeScript 版への作り直し）

> **本書の位置づけ:** `doc/design/rebuild-design.md` の 11.4 で決めた、機能ごとの「今のテストが確かめていること」「今の設計書の決まり」「新しいテスト」の対応表。段階を終える前に、漏れがないことを、ここで確かめる。
> 新しい形で要らなくなる決まり（シェル特有のもの）は、その理由を書いて外す。

---

## 1. 必須の項目の進み具合

| 項目 | 設計書の章 | 状態 | 担当の段階 |
|---|---|---|---|
| 終了コード | 5.1 | 共通の 0・1・20・130 は、`src/core/shared/exit-codes.ts` にある。コマンドごとの意味のあるコードは、コマンドを移すときに表にする | 段階 2 以降（コマンドごと） |
| 確認の質問の名前 | 5.4 | 一覧は 3.5（`doc/design/ai-operation-design.md` 4.1 の名前と、移した先）。名前のない確認は、AI 操作では答えで進めない（確認待ち 20） | 済み（新しい確認を足すときに、3.5 に足す） |
| 環境変数と Actions の Variables | 2.2 | 一覧は 3.6（シェル版の `SF_*` の、引き継ぎ・新設・不要の分け）。段階 1 の部品は、環境変数を読まない（`SF_CHECK_IGNORE_CAPABILITY` は、呼ぶ側が `ignore` で渡す） | 済み（足すときに、3.6 に足す） |
| ログの形 | 5.3 | 段階 0 で、`src/core/shared/log-format.ts` に移し、テスト済み | 済み |
| `sf-refresh` と `sf-project` の手順 | 2.4 | `sf-refresh` は `sft doctor` に移した（下の表）。`sf-project` は create・status・verify・reconnect・add-tier・remove-tier・upgrade を移した（upgrade の `--finish` の受け渡しは見送り: 5 章） | 段階 4・5 |

## 2. 段階 1（共通の中身）の対応表

### 2.1 ブランチと段階

| 今（シェル） | 今のテスト | 新しい部品 | 新しいテスト |
|---|---|---|---|
| `lib/branches.sh` の `get_branch_list` | `tests/test_common.sh` | `src/core/shared/branches.ts` の `branchList` | `tests/ts/branches.test.ts` |
| 同 `get_tier_list`（`--strict` を含む） | `test_get_tier_list`・`test_get_tier_list_strict` | `tierList` | 同上 |
| 同 `is_protected_branch` | `test_is_protected_branch` | `isProtectedBranch` | 同上 |
| 同 `is_reserved_org_alias` | `test_is_reserved_org_alias` | `isReservedOrgAlias` | 同上 |
| 同 `required_status_check_names` | `tests/test_sf-project.sh`（ジョブ名との突き合わせ） | `requiredStatusCheckNames` | 値の確認は済み。**ワークフローのジョブ名との突き合わせは、雛形を移す段階 2 で足す** |

- シェルは、ファイルがなければ画面に WARNING を出す。新しい部品は、ファイルを読まず、警告を戻り値（`warnings`）で返す。出すかどうかは、呼ぶ側が決める（`core` は画面を持たない）

### 2.2 プロジェクトの特定

| 今（シェル） | 今のテスト | 新しい部品 | 新しいテスト |
|---|---|---|---|
| `lib/identity.sh` の `parse_github_remote` | `test_parse_github_remote` | `src/core/shared/identity.ts` の `parseGithubRemote` | `tests/ts/branches.test.ts` |
| 同 `normalize_project_name` | `test_normalize_project_name` | `normalizeProjectName` | 同上 |
| 同 `origin_repo`・`require_origin_repo` | `test_origin_repo` | `src/core/shared/origin.ts` の `originRepo`・`originProblem` | `tests/ts/origin.test.ts` |
| 同 `git_origin_redacted` | `test_git_origin_redacted` | `redactedOrigin` | 同上 |
| 同 `discover_clones` | `test_discover_clones` | `discoverClones`（`Files` に `listDir` を足した） | 同上 |
| `lib/admin-clone.sh` の `clone_matches_repo`・`state_matches_repo` | `test_clone_matches_repo`・`test_state_matches_repo`・`..._case_insensitive` | `src/core/project/admin-clone.ts` | `tests/ts/admin-clone.test.ts` |
| 同 `mark_setup_complete`・`clear_setup_mark`・`clone_setup_completed` | `test_setup_complete_mark`・`test_clone_setup_completed` | 同上 | 同上 |
| `lib/identity.sh` の `gh_owner_candidates`・`gh_existing_projects` | `test_gh_owner_candidates` | `src/core/shared/gh-identity.ts` の `ghOwnerCandidates`・`ghExistingProjects` | `tests/ts/gh-identity.test.ts` |
| 同 `prompt_project_identity`・`resolve_init_identity`・`resolve_job_identity`・`_pick_from_list` | `test_init_identity_*`・`test_job_identity*`・`test_pick_from_list_decimal` | `resolve_job_identity` → `src/core/daily/job.ts`・`resolve_init_identity`・`prompt_project_identity` → `src/core/project/project-create.ts` の `resolveIdentity`・`_pick_from_list` → `src/ui/prompt.ts` の `chooseNumber` | `tests/ts/job.test.ts`・`tests/ts/project-create.test.ts`・`tests/ts/prompt.test.ts` |

### 2.3 マニフェスト（package.xml）

| 今（シェル） | 今のテスト | 新しい部品 | 新しいテスト |
|---|---|---|---|
| `lib/package-xml.sh` の `merge_package_xml` | `test_merge_package_xml` | `src/core/shared/package-xml.ts` の `mergePackageXml` | `tests/ts/package-xml.test.ts` |
| 同 `manifest_overlap` | `test_manifest_overlap` | `manifestOverlap` | 同上 |
| 同 `manifest_missing_in_org` | `tests/test_sf-release.sh` の削除の流れ | `manifestMissingInOrg`（組織への問い合わせは、関数で渡す。`sf` を呼ぶ側は、段階 2 の `release`） | 同上（問い合わせは偽物） |
| 同 `manifest_drop_pairs` | 同上 | `manifestDropPairs` | 同上 |
| `lib/manifest.sh` の `manifest_parse_list`・`manifest_generate`・`manifest_build` | `tests/test_sf-release.sh`・`test_sf-check.sh` | `src/core/daily/manifest-build.ts` の `parseTargetList`・`buildManifest`（段階 2 で移した。`Files` に `removeFile` を足した） | `tests/ts/manifest-build.test.ts` |

- 並び順は、シェルが `LC_ALL=C` の `sort -u`（UTF-8 のバイト順）。新しい部品は、`compareBytes` で同じ順にする（JS の既定は UTF-16 順で、日本語の名前で食い違う）。テストで固定した

### 2.4 メタデータの種類の表

| 今（シェル） | 今のテスト | 新しい部品 | 新しいテスト |
|---|---|---|---|
| `bin/sf-check.sh` の `load_capability_table`・`lookup_capability` | `tests/test_sf-check.sh` の `test_capability_table_duplicate_and_crlf` | `src/core/daily/metadata-types.ts` の `parseCapabilityTable` | `tests/ts/metadata-types.test.ts` |
| 同 `check_capability` | `test_capability_ng_release_error`・`..._ng_delete_only_in_remove`・`..._limited_warning_only`・`..._unknown_and_unlisted_pass`・`..._override_env` | `checkCapability` | 同上 |
| 同 `type_of_path` | `test_capability_files_path_maps_to_type` | `typeOfPath` | 同上 |
| `config/metadata-capability.txt` の形 | `test_capability_shipped_table_wellformed`・`..._blocks_standard_value_set_delete` | 実際の表を読めること | 同上（形の細かい検査は、**段階 2 で、`sf-check` を移すときに足す**） |
| `config/metadata-dirs.txt` | `tests/test_metasync-js.sh`（`lib/metasync.js` が読む） | `parseMetadataDirs` | 同上 |
| `config/changeset-types.txt` | `tests/test_sf-test-types.sh`（`--coverage`） | `parseTypeList` | 同上（337 種類） |

- 表の中身（`config/*.txt`）は、そのまま使う（`doc/design/rebuild-design.md` 2.2）。`sf-test-types.sh --coverage` の突き合わせは、`admin test-types` を移す段階 5 で移す
- `SF_CHECK_IGNORE_CAPABILITY` の環境変数は、`checkCapability` の `ignore` で受ける。環境変数を読むのは、コマンドの側（段階 2 以降）

## 3. 段階 2（GitHub Actions で動くもの）の対応表

### 3.1 一方通行の確認（`sf-promote-check.sh`）

| 今（シェル） | 今のテスト | 新しい部品 | 新しいテスト |
|---|---|---|---|
| リリースの印（commit status）を信じる条件（`_has_mark`）のうち、判定の部分 | `tests/test_sf-promote-check.sh`・`test_wf-one-way.sh` | `src/core/daily/promote.ts` の `selectMarkStatus`・`checkMarkRun`（事実は、呼ぶ側が集めて渡す） | `tests/ts/promote.test.ts` |
| R2 の部品の読み取りと比べ（`_pairs_all`・欠けの判定） | 同上 | `pairsAll`・`missingParts` | 同上 |
| 段階の 1 つ前・環境ブランチ（R3）・`--plan` の次の段階 | 同上 | `prevTier`・`envBranches`・`nextTier` | 同上 |
| `--json` の形・終了コード（0・1・2） | 同上 | `promoteJson`・`PROMOTE_EXIT`（凍結: 4.7） | 同上 |
| 事実を集める部分（`gh`・`git fetch`・作業ツリー）と、引数の読み取り・画面の表示・R0〜R3 の流れ | 同上 | `src/core/daily/promote-check.ts` の `runPromoteCheck`（`sft ci promote-check`。道具の箱を通す。一時フォルダとマニフェストの作成は `PromoteDeps` で渡す） | `tests/ts/promote-check.test.ts`（偽物の `gh`・`git` で、PR・`--plan`・R1・R2・R3・スキップ・判断できない場合） |

### 3.2 ワークフローの中のシェル（`sft ci`）

| 今（yml の中） | 新しい部品 | 新しいテスト |
|---|---|---|
| `wf-validate.yml` の「対象ファイル確認」（tier-switch v1 の `load_tiers`・`tier_enabled`・対象ファイルの内容の確認） | `src/core/ci/ci-check-branch.ts`（`sft ci check-branch`。入力は環境変数 `HEAD_REF`・`BASE_REF`・`GITHUB_OUTPUT`） | `tests/ts/ci-check-branch.test.ts` |
| `wf-release.yml` の tier-switch v1（同じ中身） | 同上の `loadTiers`・`tierEnabled`（呼び出しは、雛形を書き換えるときに足す） | 同上 |
| `wf-release.yml` の「リリース先を確認」「リリースを実行」「リリースの印を付ける」「Slack に結果を通知」 | `src/core/ci/ci-release-steps.ts`（`sft ci release-info`・`release-run`・`release-mark`・`slack-release`。入力は環境変数） | `tests/ts/ci-release-steps.test.ts` |
| `wf-sequence.yml` の「デプロイ対象ファイルを確認」「マージ順序を検証」「Slack に順序未確認を通知」「順序の結果を PR に投稿」 | `src/core/ci/ci-sequence-steps.ts`（`sft ci sequence-branch`・`sequence-check`・`slack-sequence`・`sequence-comment`。PR への投稿は `gh api`） | `tests/ts/ci-sequence-steps.test.ts` |
| `wf-validate.yml` の「デプロイ検証を実行」「検証結果を PR に投稿」「検証失敗時はマージをブロック」 | `src/core/ci/ci-validate-steps.ts`（`sft ci validate-stack`・`validate-release`・`validate-comment`・`validate-gate`。積み重ねの確認は、PR の先端を取得した作業ツリーの中で動かす） | `tests/ts/ci-validate-steps.test.ts`。変えたもの: sft 版の雛形は、wf-validate・wf-sequence が PR の `edited`（マージ先の変更）でも動く |
| 3 つの yml の「接続先組織を選択」「Salesforce 組織にログイン」（JWT） | `src/core/ci/ci-login-steps.ts`（`sft ci select-org`・`login`。秘密鍵は環境変数でだけ受け取り、本人だけが読める権限で作って、成否にかかわらず消す。実体は `src/io/key-file.ts`） | `tests/ts/ci-login-steps.test.ts` |
| `sf-check.sh` の入口（引数なし = branch_name.txt のブランチ・パスを渡す・`-v`・不明なオプション） | `src/commands/check.ts`（`sft check`。検証の本体は `src/core/daily/check-targets.ts`） | `tests/ts/check-command.test.ts` |
| `sf-deploy.sh`（保護ブランチ・`-t` の検査・予約名と本番の拒否・確認（deploy.force）・`SF_DEPLOY_CONFIRMED` で release の確認を省く）と、AI 操作の答えの受け取り（`SF_TOOLS_ANSWERS` の形の検査・1 回だけ使う・確認待ち 20） | `src/core/daily/deploy.ts`・`src/core/shared/ai-answers.ts`・`src/commands/deploy.ts`（`sft deploy`） | `tests/ts/deploy.test.ts`。**未了**: `release` の確認も、`ai-answers` に載せ替える（今は、AI 操作で止まるだけ） |
| `sf-dryrun.sh`（release に引数をそのまま渡す） | `src/commands/dryrun.ts`（`sft dryrun`。本体は `src/core/daily/release.ts`） | `tests/ts/release.test.ts`（release の検証モードの流れ） |
| `sf-push.sh`（取り込み・カレント配下のステージ・未プッシュだけの push・ターゲットの検証・メッセージの整形・`-m`・AI 操作の確認待ち 20・保護ブランチの拒否） | `src/core/daily/push.ts`・`src/core/daily/check.ts`・`src/commands/push.ts`（`sft push`） | `tests/ts/push.test.ts` |
| `sf-pr.sh`（保護ブランチの拒否・promote-check --plan の結果の表示・next-status.txt・`--status`・`--create`（gh pr create）・ブラウザで開く・確認 pr.create・AI 操作の確認待ち 20） | `src/core/daily/pr.ts`・`src/io/open-browser.ts`・`src/commands/pr.ts`（`sft pr`） | `tests/ts/pr.test.ts`。足したもの: 対象のファイルにコミット前の変更があるときは PR を勧めない（`--create` はエラー）。記録は `sf-tools/logs/pr.log`（`src/core/log/log-box.ts` の `commandLogged`。check・dryrun・deploy・release・push も同じ）。**未了**: 表示の色（今は、記号だけ。画面の部品は段階 4） |
| `phases/hook/precommit.sh`・`prepush.sh`（コミット前の検証・保護ブランチの上からと保護ブランチへのプッシュの拒否・削除の拒否・fetch の対象の絞り込み・自ブランチと main の取り込み・取り込んだらプッシュ中止・merge の失敗は --abort） | `src/core/daily/hook.ts`・`src/io/push-refs.ts`（標準入力を 1 行ごとに最大 2 秒待って読む）・`src/commands/hook.ts`（`sft hook run pre-commit・pre-push`） | `tests/ts/hook.test.ts`。`hook run` の最初に、版の確認（`sf-tools/package-lock.json` の固定の版と入っている版を比べ、違えば止める。設計 5.7。`hookVersionProblem`。テストは `tests/ts/hook-install.test.ts`） |
| `sf-hook.sh`・`sf-unhook.sh`（husky の `core.hooksPath` を外す・ほかの `core.hooksPath` の警告・2 つのフックを上書き・目印のある pre-push だけを消す） | `src/core/project/hook-install.ts`（`sft hook install`・`sft hook remove`。フックは node で凍結した入口を呼ぶ数行の sh。node は PATH → 入れたときに記録した絶対パスの順）。実体は `src/io/hook-install-deps.ts` | `tests/ts/hook-install.test.ts`（目印がシェル版と同じこと・`sh -n` で文法を確かめる）。入口（`sf-tools/node_modules/...`）がないプロジェクトには入れない（公開と段階 5 の前は、どこにも入らない） |
| 一方通行の規則の追加（設計 4.3）: 対象が空でも、`sf-tools/package.json`・`package-lock.json`・`.github/workflows/` を変える PR は、前の段階の印を求める（R1） | `src/core/daily/promote.ts` の `isToolingPath`・`src/core/daily/promote-check.ts`（`sft ci promote-check --pr`。`sf-tools/config/` は含めない） | `tests/ts/promote.test.ts`・`tests/ts/promote-check.test.ts`。`sequence-branch`・`check-branch` が、対象が空でも、版・ワークフローを変える PR を見分ける（`toolingChange`。`gh api repos/…/pulls/N/files`。読めなければ、素通りも・印も出さない側）。wf-release（sft 版）に、ジョブ「印だけ付ける」（`check-branch` の出力 `mark_only`）を入れた（`templates-ts/`） |
| `sf-metasync.sh` と `phases/metasync/`（順序・Git・確認・終了コード 3/4/5・公開リポジトリの拒否・Slack 通知・検知と指紋で取得を省く判定・取得の再試行・反映の取り消し） | `src/core/daily/metasync.ts`（`sft metasync`。計画・反映・検知・指紋・秘密の検査の本体は、これまでどおり Node の `lib/metasync.js` を `node` で動かす。設計 4.4 の「そのまま」）。実体は `src/io/metasync-deps.ts` | `tests/ts/metasync.test.ts`。**未了**: `lib/metasync.js` と `config/` を npm の公開物に入れる（pack の一覧の見直しと一緒に、公開の直前に行う） |
| `sf-job.sh`（admin・force-* での拒否・引数とクローンの origin からのプロジェクトの特定・gh の認証・リポジトリの確認・ジョブ名の検査・同名のフォルダ・同名のブランチの確認（job.existing）・最後の確認（job.create）・main からのブランチの作成・core.longpaths 付きのクローン・AI 操作はクローンまで） | `src/core/daily/job.ts`（`sft job`）。実体は `src/io/job-deps.ts` | `tests/ts/job.test.ts`。対話（クローンの番号選び・gh の候補からのオーナー選び・XXXX の入力と確認・ジョブ名の入力と聞き直し）は `src/ui/prompt.ts` で、AI 操作では確認待ち（名前なし・20）。変えたもの: `gh auth login` は動かさず、未認証なら事実を出して止める。クローンのあとは、クローン先で `sft`（引数なし）と同じ手順（版の固定の確認・中の版への受け渡し → `src/commands/start.ts`。実体は `src/io/job-deps.ts`） |
| `sf-refresh.sh`（設定ファイルがなければ中断・sf と Java の確認（警告のみ）・フックの設置・リリース管理ディレクトリ・LWC の `npm install`） | `src/core/project/doctor.ts`（`sft doctor`。フックは、入っているものがこの版と違うときだけ入れ直す）。実体は `src/io/doctor-deps.ts` | `tests/ts/doctor.test.ts`。なくしたもの（設計 2.4.1）: `~/sf-tools` の `git pull`・24 時間ごとの裏の `sf-update-cli.sh`。`.gitmessage` は `sft project create` へ。Java の成功は `~/.sf-tools-java-check` に記録し、同じ java・PATH なら 24 時間は確かめない（シェル版の sf-refresh.sh と同じく、sf は毎回確かめる）。**未了**: `config/install/release/` を npm の公開物に入れる（公開の直前） |
| `sf-update-cli.sh`（sf の更新のロック・npm の更新と「Not compatible」の案内・入れ替えが途中で切れた跡の検出と印・npm 版の版比べ・sf update・Windows の Git の更新・失敗の一覧） | `src/core/shared/update-cli.ts`（`sft update-cli`。人が単独で動かす。自動では動かさない: 設計 1.2 の 5）。ロックは `src/io/update-cli-deps.ts`（シェル版と同じ場所・形・O_EXCL） | `tests/ts/update-cli.test.ts` |
| `sf-update-workflows.sh`（force-* と環境ブランチの確認・警告と確認（Actions の上でも省かない）・`--check`・`--remove`（雛形にないものだけ。確認 2 回）・新規と差分の表示（CR の違いは無視）・上書き） | `src/core/project/update-workflows.ts`（`sft project update-workflows`。差分の表示は `git diff --no-index`） | `tests/ts/update-workflows.test.ts`。なくしたもの: sf-tools 自身を更新して再実行する手順（版の固定。設計 2.4.2）。**未了**: 雛形（`templates/.github/workflows/`）を npm の公開物に入れる（公開の直前） |
| `lib/input.sh`（`read_or_quit`・`read_secret`・番号のメニュー） | `src/io/keys.ts`（`readLine`・`readSecret`: 端末のときだけ、Enter まで raw のまま * を出す。端末でなければ受け付けない: 設計 5.5）・`src/ui/prompt.ts`（`readOrQuit`・`readSecretValue`・`chooseNumber`: 9 個まではキー 1 つ） | `tests/ts/keys.test.ts`・`tests/ts/prompt.test.ts`。実機の確認は `tests/ts/manual/key-check.ts` に足す（未了） |
| `sf-update-secret.sh` と `lib/org.sh` の `org_choose_login_url`・`org_jwt_test`・`org_guard`・`org_save`、`lib/project.sh` の `check_gh_owner`（警告と確認・origin・オーナーの確認・sf の確認・4 つのメニュー・一時ホームでの JWT の接続テスト・本番と判定できない組織は main だけ・組織の情報の保存・登録） | `src/core/project/update-secret.ts`（`sft project update-secret`。秘密鍵とコンシューマーキーは gh の標準入力で渡し、記録は伏せ字）。実体は `src/io/update-secret-deps.ts` | `tests/ts/update-secret.test.ts` |
| `phases/init/status.sh`（`sf-project.sh --status`）と `lib/diag.sh`（`diag_run`）・`init-common.sh` の `tier_switch_wf_problems`・`lib/org.sh` の `org_kind_label`（force-* と origin の確認・セットアップの診断 5 項目・段階ごとの接続先・同じ組織と本番が main 以外の検出・origin/main の段階の切り替えの診断） | `src/core/project/project-status.ts`（`sft project status`）・`src/core/shared/diag.ts`（`runDiag`） | `tests/ts/project-status.test.ts`。表示に色は付けない。`sft project create` の完了済みの選択画面（[1] いまの接続を見る）からも呼ぶ |
| `phases/init/verify.sh`（`sf-project.sh --verify`。Hello World の通し: 前提・段階の判定・診断・同名のファイル・実行内容の表示・管理者向けの確認・環境の確認（SF_TOOLS_BRANCH・ログの Token・wf-metasync）・リリース・削除・段階ごとの確認・1 回の再実行・作業用ブランチの後始末）と `lib/verify-common.sh`（Hello World の本文・gh の PR・実行の待ちと読み取り・API のブランチとファイル） | `src/core/project/project-verify.ts`（`sft project verify`）・`src/core/project/verify-gh.ts` | `tests/ts/project-verify.test.ts`。`--components`・`--validate-only`・`--with-objects` のサンプル（`lib/verify-samples.sh`）は `src/core/project/verify-samples.ts`（本文はシェル版と同じ文字であることを確かめた）。e2e（`tests/e2e`）は、シェル版の `verify-common.sh` を使い続ける。ログは、force-* の `sf-tools/logs/project-verify.log`（`src/core/log/log-box.ts`。実行ごとに新しく書く） |
| `phases/init/reconnect.sh`（`sf-project.sh --reconnect`。段階の判定・branches.txt・いまの接続の表示・管理者向けの警告と確認・鍵と証明書・古い組織に残るアプリの案内）と `phases/init/init-common.sh` の `generate_eca_metadata`・`register_jwt_secret_eca`（ログイン先・ブラウザのログイン・種類の確認（本番は main のみ）・アプリの deploy・鍵の retrieve・一時ホームでの JWT の接続テストとリトライ・登録・組織の情報の保存） | `src/core/project/project-reconnect.ts`（`sft project reconnect`）・`src/core/project/eca.ts` | `tests/ts/project-reconnect.test.ts`。メタデータは、シェル版と同じバイト列であることを確かめた。ログは、force-* の `sf-tools/logs/project-<サブコマンド>.log`（`src/core/log/log-box.ts`。実行ごとに新しく書く） |
| `phases/init/add_tier.sh`（`sf-project.sh --add-tier`。origin/main の branches.txt での確かめ・警告と確認・未コミットの確認・残った接続情報なら、つなぎ直さずに戻す・ECA での接続・段階のブランチ（あれば遅れを表示）・行を足す PR・実行前のブランチへ戻る）と `phases/init/remove_tier.sh`（`--remove-tier`・`--purge-secrets`。workflow の対応の確かめ・影響 a〜d の表示・行を消す PR・接続情報の削除）、`init-common.sh` の `tier_text_has_line`・`tier_text_without_line` | `src/core/project/project-tier.ts`（`sft project add-tier`・`remove-tier`） | `tests/ts/project-tier.test.ts`。branches.txt は、一時ファイル + mv ではなく、Node で直接書く。ログは、force-* の `sf-tools/logs/project-<サブコマンド>.log`（`src/core/log/log-box.ts`。実行ごとに新しく書く） |
| `phases/init/01_check_env.sh`〜`05_setup_branches.sh`（sf-project の Phase 1〜5: 準備の確認・プロジェクトの確認と状態ファイル・リポジトリの作成とクローンと雛形のコピー・設定ファイル（シェル版は sf-refresh.sh の初期化モード）・ブランチの構成） | `src/core/project/create-setup.ts`・`src/core/project/create-state.ts`（状態ファイルは、シェル版と同じ KEY="値" の形）・`src/core/shared/scoped-box.ts`（admin/ やクローンの中で動く道具の箱） | `tests/ts/create-setup.test.ts`。変えたもの: gh が未認証なら、gh auth login を動かさずに案内して止める（対話が要るため）。~/sf-tools の最新化（git pull）はしない（版の固定: 設計 2.4.2）。コマンドへの接続は、下の `sft project create` |
| `phases/init/06_pat_token.sh`〜`10_sf_auth.sh`（sf-project の Phase 6〜10: PAT の確かめと登録・Slack・初回コミットと PAT での push とブランチの作成・Ruleset とリポジトリの設定・JWT の鍵と証明書と段階ごとの接続）と `init-common.sh` の `generate_jwt_cert`・`ensure_jwt_cert_subject`・`delete_existing_ruleset` | `src/core/project/create-connect.ts` | `tests/ts/create-connect.test.ts`。変えたもの: push の PAT は、一時スクリプトの GIT_ASKPASS ではなく、その場だけの git の認証ヘルパー（環境変数から渡す。引数・URL・.git/config には入らない）。openssl を Node から直接動かすため、-subj は Git Bash の // の書き分けが要らない。コマンドへの接続は、下の `sft project create` |
| `bin/sf-project.sh` と `phases/project/`（args・start・env・finish: 引数・実行場所の確かめ・オーナーと XXXX の決定・開始画面と管理者向けの警告・gh のオーナーの確かめ・admin/ と別のクローンの検出・同時実行のロック・前回の状態（続き / 最初から・完了済みの選択画面と後片付け）・Phase の順の実行と進捗の記録・失敗時のやり直しの案内・Token の値の削除・最初のメタデータの同期・動作の確認・admin ブランチと push・完了の印・完了画面） | `src/core/project/project-create.ts`（`sft project create`）。実体は `src/io/create-deps.ts` | `tests/ts/project-create.test.ts`。変えたもの: ~/sf-tools の最新化と自分の動かし直しはせず、進捗に sft の版（`SF_INIT_SFT_VERSION`）を書いて、版が違う進捗からは再開しない（設計 2.4.2）。Ctrl+C は無効にしない。完了画面の次の一歩は `sft job`。ログは、作業フォルダの `admin/logs/project-create.log`（admin/ を作ったあとから。`src/core/log/log-box.ts`）。**未了**: npm の版の固定（`sf-tools/package.json`。公開のあと）・雛形（`templates/`・`config/install/`）を npm の公開物に入れる（公開の直前） |
| `sf-test-types.sh`（警告と確認（読み取りのみのモードも。`-y` は確認だけ省く）・`--coverage` の突き合わせ・`--list`・安全の確認（Actions の上・`--org` なし・予約名・sf・組織の情報を読めない・本番・判定できない）・一時フォルダ・lib/typecheck.js の終了コード） | `src/core/daily/test-types.ts`（`sft admin test-types`。サンプルの作成・削除と、SfToolsE2eMin を含むものだけを扱う判定は、これまでどおり `lib/typecheck.js`） | `tests/ts/test-types.test.ts`。`--coverage` の出力は、シェル版と同じことを実ファイルで確かめた（2026-12-04）。**未了**: `lib/typecheck.js`・`config/` を npm の公開物に入れる（公開の直前） |
| `sf-switch-org.sh`（force-* の確認・接続設定の退避と削除・ログインのやり直し・失敗したら新しい設定がないときだけ元に戻す） | `src/core/daily/switch-org.ts`（`sft switch-org`）。実体は `src/io/switch-org-deps.ts` | `tests/ts/switch-org.test.ts`。ログインのやり直しは、`sft` の起動と同じ `loginOrg`（`src/core/daily/start.ts`） |
| `sf-start.sh`（force-* の確認・接続の確認（sf org display・エイリアスと 00D・認証の期限切れ）・エイリアスの入力・ログイン先の選択（`SF_INIT_LOGIN_URL_START`）・sf org logout と login web・失敗なら中断・接続設定の書き込み・VS Code の起動・AI 向けの案内の確認・ランチャーを開く）と `lib/org.sh` の `org_choose_login_url`・`org_is_auth_expired` | `src/core/daily/start.ts`（`sft` を引数なしで force-* の中で打つ。`loginOrg` は `sft switch-org` も使う）・`src/core/project/login-url.ts`・`src/commands/start.ts` | `tests/ts/start.test.ts`。`sf-refresh.sh` の代わりに、ランチャーの前に `sft doctor` を動かす。`sft job` は、クローン先に移って同じ流れを動かす。なくしたもの: sf-tools の git pull と 24 時間ごとの CLI の更新（設計 1.2 の 5・2.4）・WSL の wslview の補い（WSL は対象外）・Ctrl+C の無効化の trap（ランチャーの中で聞き直す）。デバッグログの begin / leave は、同じプロセスの中で動かす（`src/core/log/log-session.ts`。6.3）。sf の確認は、シェル版の sf-refresh.sh と同じく、doctor が毎回確かめる |
| `phases/start/launcher.sh`（引数と force-* の確認・メニュー（番号のキーで即実行・範囲外とほかのキーは聞き直し・q と入力の終わりで 0）・見出しの 2 行（ブランチ・組織・変更の数・デバッグログの状態と WARNING・環境ブランチ・next-status.txt の段階の並び・表示する値の掃除）・裏の判定（先端ごとに 1 回）・状態が変わったら描き直す・結果の 1 行・VS Code では切り替えを出さない） | `src/ui/launcher.ts`（`sft` を引数なしで force-* の中で打つ）・`src/core/shared/launcher-status.ts`（見出し）・`src/commands/launcher.ts`（項目はサブコマンドの表の `menu` から） | `tests/ts/launcher.test.ts`。裏の判定は同じプロセスの中で `sft pr --status` を動かす。変えたもの: 対象のファイル（作業ツリー）の空・空でないが next-status.txt の SKIPPED= と合わなければ、先端が同じでも判定し直す。何も打たずに Enter で、描き直して判定し直す。Ctrl+C は、メニューの中では聞き直し。なくしたもの: 自分のファイルの書き換わりを見て読み込み直す動き（版の固定: 設計 2.4.2）。開く前の接続・doctor・デバッグログの取得は `src/core/daily/start.ts`。項目 Start（接続・VS Code・doctor のやり直し。VS Code のターミナルでは出さない）は `withStartItem`。「新しい版」の知らせは `src/core/shared/new-version.ts`（`tests/ts/new-version.test.ts`。npm への問い合わせは 24 時間に 1 回・失敗は黙る・Actions では動かさない。`sft` の起動時に 1 行出す）。「CLI の更新」の知らせ（`src/core/shared/cli-update-notice.ts`・`tests/ts/cli-update-notice.test.ts`。sf の版と npm の最新を比べ、24 時間に 1 回・失敗は黙る・Actions では動かさない。`sft` の起動時に 1 行。更新は人が `sft update-cli`）は作った |
| `sf-log.sh pull` の後半（目録からの選び方・しおり・件数の上限・要約の書き出し。`phases/log/pull.sh` 8 章） | `src/core/log/log-select.ts`・`src/core/log/log-summarize.ts`（`sft log summarize`。要約本体は `lib/apexlog.js`）。実体は `src/io/log-deps.ts` | `tests/ts/log-select.test.ts`・`tests/ts/log-summarize.test.ts`。組織からの取得・取得役への依頼・要約のロックとしおりの更新は `sft log pull`（下の行）。start・stop・collect・status・auto も、下の各行 |
| `sf-log.sh pull` の取得役がいないときの道（`phases/log/pull.sh` の 8 章・`phases/log/fetch.sh` の 7 章の `fetch_round`・`late_recheck`・`save_one`、`phases/log/common.sh` の `lock_take`・`lock_is_stale`・`state_set`・`other_runtime_active`、`lib/apexlog.js` の `list`・`time`） | `src/core/log/log-pull.ts`（`sft log pull`）・`src/core/log/log-summarize.ts` の `writeSummary`・`src/io/log-deps.ts`（印のフォルダのロック。環境の名前は node） | `tests/ts/log-pull.test.ts`。シェル版の取得役・別の環境（`.claim`・`.collector`）が動いていれば止める（シェル版からは node のロックは別の環境に見え、10 分で古いとみなされる）。生きている取得役（node）がいれば、依頼（`requests/pull.<ID>`）を置いて応答を最大 90 秒待つ。古い `.state`（`LAST_READ`・`LAST_READ_IDS`）は、要約が、新しいしおりに移す（`src/core/log/log-select.ts` の `migrateOldMark`）。sf の更新は待たない（シェル版の pull と同じ。待つのは取得役と自動の取り始め） |
| `sf-log.sh start`（手動の道: 予約名・本番の拒否・注意と確認・DebugLevel の上書きか作成・自分の TraceFlag の延長・ほかの USER_DEBUG の期限を縮めてから作る・組織を切り替えたら前の TraceFlag を消す・`.state` と `.status`・組織のログの量）・`sf-log.sh stop`（`do_cleanup`。TraceFlag を消す・すでにないは WARNING・消せなければ ID を残して 1・stopped） | `src/core/log/log-start.ts`（`sft log start`・`stop`。確認の名前は `log.start`・`log.replace`） | `tests/ts/log-start.test.ts`。シェル版の取得役・別の環境が扱っていれば止める（そのプロセスには触れない）。自動の取り始めは `src/core/log/log-session.ts`（下の行） |
| `sf-log.sh collect`（`phases/log/collect.sh` の 9c 章: 印と名乗り・生きている合図・停止の依頼・12 時間・間隔ごとの取得・pull の依頼への応答・失敗で間隔を倍に・自分の TraceFlag の確認（引き継がれたら止まる）と延長・古い依頼の掃除） | `src/core/log/log-collector.ts`（同じプロセスの中で動く: 設計 6.3。間隔は `SF_LOG_INTERVAL`）・`src/io/log-deps.ts` の `realCollectorDeps` | `tests/ts/log-collector.test.ts`。止まるときは自分の印と名乗りだけを消す（TraceFlag は消さない）。sf の更新（`~/.sf-tools-upgrade.lock` の PID が生きている）のあいだは取らずに次に回す（`src/io/update-cli-deps.ts` の `upgradeRunning`）。持ち主の一覧（`.owners`）の見張りはしない（取得役は sft と同じプロセスの中で動き、sft が終われば一緒に終わる。持ち主の出入りは `src/core/log/log-session.ts`） |
| `sf-log.sh begin`・`start --auto`・`leave`（`phases/log/status.sh` の 10b 章・`start.sh` の `consent_local`・`auto_consent`・`take_over_traceflag`・`register_owner`、`stop.sh` の 9b 章・`common.sh` の `do_cleanup`・`retry_prepare`）と、`sf-start.sh` の begin・leave の呼び出し | `src/core/log/log-session.ts`（`beginLog`。`sft` の起動から呼ぶ: `src/core/daily/start.ts`・`src/commands/start.ts`）・`src/core/log/log-start.ts` の `ensureTraceFlag` の `auto`・`recordStart` | `tests/ts/log-session.test.ts`・`tests/ts/start.test.ts`。裏の準備と取得役は、同じプロセスの中で動き、表示は `sf-tools/logs/sf-log.log` に書く。別の sft の取得役が動いていれば、入れ替わりを待つ。裏の準備の前に、sf の更新が終わるのを最大 10 分待つ（シェル版の `wait_sf_upgrade`）。ランチャーの中で組織を切り替えたら（`sft switch-org` の成功）、前の組織を leave して、新しい組織で取り始める（`src/core/daily/start.ts`。シェル版は sf-start.sh の動かし直し） |
| `sf-log.sh status`（手元の記録・持ち主の数・自動の答え・目録の本数・組織の TraceFlag とログの本数。`phases/log/status.sh` 10 章） | `src/core/log/log-status.ts`（`sft log status`。TraceFlag の分け方は `lib/apexlog.js` の tflist と同じ） | `tests/ts/log-status.test.ts`。取得役の行は、シェル版の `status_collector_line` と同じ判断（別の環境・この環境の PID の生死・古い形・形の誤り。`collectorLine`・`otherRuntime`） |
| `sf-log.sh auto on\|off`（`logs/apex/.consent` の AUTO・ORG・ORG_ID・VERSION・ANSWERED_AT。`phases/log/status.sh` 10 章） | `src/core/log/log-auto.ts`（`sft log auto on\|off`。文面の版 `CONSENT_VERSION` はシェル版と同じ値をテストで確かめる） | `tests/ts/log-auto.test.ts`。別の環境が扱っていれば止める（5.6）。`.consent` は、手元の状態のロックの中で書く |

- **段階 2 は、実機の確認まで済んだ（2026-12-05）。** 雛形の yml（sft 版）は、`templates-ts/.github/workflows/` の 4 本（wf-validate・wf-sequence・wf-release・wf-metasync。中のシェルを `sft ci <手順>`・`sft metasync` に替え、sf-tools は `npm ci --prefix sf-tools` で入れる。入口は環境変数 `SFT` の 1 か所）。`force-test-ts`（`1.4.0-dev.5`）で、版の更新の 3 段階（印だけ付ける）・順序違反の停止・metasync・`project status`・`add-tier`・`remove-tier` が動くことを確かめた。実機で見つかった欠陥は、すべて直した（対象ファイルなしの版の PR・公開物の不足・`templates-ts` を読まない `project`・段階の切り替えの判定）。静的な検査は `tests/ts/workflow-templates.test.ts`。**`templates-ts/` と `templates/` の入れ替えは、段階 6（シェルを消す）まで行わない**（シェル版の `sf-project.sh`・`sf-update-workflows.sh` とそのテストが `templates/` を読むため。TS 版のコマンドは `templates-ts/` を読む。設計 4.6）。**段階 2 の残り**: 軽いジョブ（対象ファイル確認）に sft を入れる時間を測る（公開後の実測。移すか、yml に短く残すか）・見送りの記録（5 章）のうち、公開後に決めるもの

### 3.3 リリースの前提の部品

| 今（シェル） | 今のテスト | 新しい部品 | 新しいテスト |
|---|---|---|---|
| `bin/sf-check.sh`（ターゲットファイルの構文・パス・可否・テストクラス不足） | `tests/test_sf-check.sh` | `src/core/daily/check-targets.ts` の `checkTargets`（`Files` に `isDir`・`walkFiles` を足した。**違い**: テストクラスの探索は `.git`・`node_modules` を見ない） | `tests/ts/check-targets.test.ts` |
| `lib/org.sh` の `org_parse_info`・`org_read_info`・`org_kind`・`org_local_release_check` | `tests/test_org.sh` | `src/core/shared/org.ts`（`parseOrgInfo`・`orgKind`・`readOrgInfo`・`orgLocalReleaseCheck`） | `tests/ts/org.test.ts` |
| `lib/project.sh` の `get_target_org`・`lib/platform.sh` の `is_real_github_actions` | `tests/test_common.sh` | `getTargetOrg`・`isRealGithubActions`（`Clock` に `sleep`、`Toolbox` に `env` を足した） | 同上 |
| `bin/sf-release.sh` の本体（引数・保護ガード・確認・マニフェスト・削除の整理・デプロイ） | `tests/test_sf-release.sh` | `src/core/daily/release.ts` の `runRelease`（`sft release`）。保護ガード（予約名・本番・種類を確認できない組織の拒否、リリースの確認）を、そのまま引き継いだ。**違い**: AI 操作（`SF_TOOLS_AI=1`）の確認は、答えを受け取る仕組み（5.4）ができるまで、聞かずに 20 で止まる。`sf` の確認のキャッシュ（24 時間）は、まだない | `tests/ts/release.test.ts`（偽物の `sf` で 16 本） |

### 3.4 雛形

| 今（シェル） | 新しい形 |
|---|---|
| `templates/.gitignore`（npm の公開物に入らない: 設計書 15 章の 11） | `templates/gitignore.template`。リポジトリ作成の Phase 3 が `.gitignore` に戻す（済み。force-* に置かれる結果は変わらない） |

### 3.5 確認の質問の名前（設計書 5.4）

名前は `<コマンド>.<質問>`。答えは `SF_TOOLS_ANSWERS`（`src/core/shared/ai-answers.ts`）。名前のない確認（管理者向けの `sft project`・`sft admin`・`sft metasync`・リリースの確認など）は、AI 操作では答えで進めず、確認待ち（20）で止まる（シェル版の名前のない `ask_yn` と同じ）。

| 名前 | 今（シェル） | 新しい形 | 備考 |
|---|---|---|---|
| `deploy.force` | `sf-deploy.sh` | `src/core/daily/deploy.ts` | 答えのあと `SF_DEPLOY_CONFIRMED=1` で、リリースの確認を省く（今と同じ） |
| `pr.create` | `sf-pr.sh` | `src/core/daily/pr.ts` | |
| `job.existing`・`job.create` | `sf-job.sh` | `src/core/daily/job.ts` | |
| `push.message` | `sf-push.sh` | `src/core/daily/push.ts` | 確認待ちの名前だけ（答えでは渡せない。`-m` で渡す） |
| `update.sftools` | `lib/project.sh`（sf-tools が古いとき） | なし（外した） | sft は版を固定し、自分を更新しない（設計 2.4.2）。答えに書いてあっても、使われない |
| `log.start`・`log.replace` | `sf-log.sh start`（名前なし。AI は動かさない: D） | `src/core/log/log-start.ts` | 新しい名前。手動の取り始めの確認と、ほかの TraceFlag の置き換え（`-y` で省く） |

### 3.6 環境変数（設計書 2.2。`SF_*` のもの）

| 分け | 名前 | 備考 |
|---|---|---|
| 同じ名前で引き継いだ | `SF_TARGET_ORG`・`SF_TOOLS_AI`・`SF_TOOLS_ANSWERS`・`SF_DEPLOY_CONFIRMED`・`SF_VERIFY_CONFIRMED`・`SF_CHECK_CAPABILITY_FILE`・`SF_CHECK_IGNORE_CAPABILITY`・`SF_TYPECHECK_CHANGESET_FILE`・`SF_LOG_INTERVAL` | 利用者・AI・ワークフローが渡すもの |
| 同 | `SF_INIT_SYNC_TIMEOUT`・`SF_INIT_VERIFY_ASK`・`SF_INIT_JWT_RETRIES`・`SF_INIT_JWT_INTERVAL`・`SF_INIT_PUSH_TOKEN` | `sft project`。`SF_INIT_PUSH_TOKEN` は、push のときに git の認証ヘルパーへ渡すだけ（外からは読まない） |
| 同 | `SF_METASYNC_NODE`・`SF_METASYNC_RETRY_WAIT`・`SF_METASYNC_VIS_RETRY_WAIT`・`SF_METASYNC_DETECT`・`SF_METASYNC_EXTRA`・`SF_METASYNC_FINGERPRINT`・`SF_METASYNC_SECRET_SCAN` | `sft metasync` |
| 同 | `SF_TOOLS_JAVA_CHECK_STAMP`・`SF_TOOLS_JAVA_MIN_MAJOR`・`SF_TOOLS_SKIP_JAVA_CHECK`・`SF_TOOLS_SKIP_VSCODE_CHECK`・`SF_TOOLS_SF_BROKEN_MARK`・`SF_TOOLS_UPGRADE_LOCK`・`SF_TOOLS_ORG_DISPLAY_TRIES`・`SF_TOOLS_ORG_DISPLAY_WAIT` | 手元の確認の場所・省略（テストで差し替える） |
| Actions の Variables | `SF_TOOLS_BRANCH` | 検証環境の印（`development`）。`sft project create`・`status`・`verify` が読み書きする |
| 新しく足した | `SF_APEXLOG_JS`・`SF_METASYNC_JS`・`SF_TYPECHECK_JS`・`SF_METASYNC_CONFIG_DIR`・`SF_TOOLS_RELEASE_TEMPLATE_DIR`・`SF_TOOLS_WORKFLOW_TEMPLATE_DIR` | 部品・雛形の場所（開発とテストのため。既定は sft の中） |
| 要らなくなった（プロセスの間の受け渡し） | `SF_INIT_ENV_FILE`・`SF_INIT_PROGRESS_FILE`・`SF_INIT_MODE`・`SF_INIT_OWNER`・`SF_INIT_PROJECT`・`SF_INIT_RESTARTED`・`SF_INIT_RUNNING`・`SF_INIT_TIER_RESUME`・`SF_INIT_TOOLS_CHECKED_BRANCH`・`SF_PROJECT_SELF`・`SF_SYNC_WF_RESTARTED`・`SF_LAUNCHER_ACTIVE`・`SF_LAUNCHER_BG_HEAD`・`SF_LAUNCHER_BG_PID`・`SF_LAUNCHER_BG_STATUS`・`SF_LOG_OWNER`・`SF_LOG_LEAVE`・`SF_LOG_SH`・`SF_TOOLS_ENV_LOGGED`・`SF_PROMOTE_CHECK_CMD` | 1 つのプロセスの中で、引数や値で渡す（6.3） |
| 要らなくなった（シェルの中の値） | `SF_ORG_JWT_OUT`・`SF_ORG_URL_LOGIN`・`SF_ORG_URL_TEST`・`SF_RESERVED_ORG_ALIASES`・`SF_HOOK_MARKER`・`SF_BROKEN_MARK` | 環境変数ではなく、シェルの変数・定数だったもの。TypeScript では定数・戻り値 |
| 外した | `SF_TOOLS_DIR`・`SF_TOOLS_SF_CHECK_STAMP` | sft は自分を更新しない（版の固定: 2.4.2）。sf の確認は、シェル版の sf-refresh.sh と同じく毎回（記録は使わない） |
| 外した（テスト用） | `SF_LOG_MAX_SECONDS`・`SF_LOG_TEST_FAST`・`SF_LOG_TEST_RUNTIME`・`SF_TOOLS_SKIP_ENV_VERSIONS` | テストは、偽の時計・偽の道具の箱で差し替える（環境は node に決まっている） |

## 4. 外した決まり

| 決まり | 理由 |
|---|---|
| `$( )` の中で入力の関数を呼ばない・`set_var` で変数に入れて返す | シェル特有。関数の戻り値で返せる |
| Bash 3.2 で動くこと・`run` ラッパー | シェル特有。外のコマンドは、`io/run`（道具の箱）だけから起動する（7.1・8 章の静的な検査） |

## 5. レビューで見つかり、残しているもの

第三者のレビューで見つかり、いまは直していないもの。どれも、段階 1 の締めか、シェル版を外すときに見直す。

| 内容 | 理由・予定 |
|---|---|
| `sft project create` の同時実行のロック（`takeLock`）が、確認と取得に分かれている（シェル版は `mkdir` の成否） | 同じ XXXX を、ほぼ同時に 2 つ動かす場合だけ。道具の箱に、既存なら失敗する `mkdir` を足して直す |
| `sft project verify` の `VerifyGh`（待ち・再実行・`finish()`）のテストが薄い | 実機の確認（e2e）で補っている。fake の箱でのテストを足す |
| `sft log stop -o <別の組織>` が、別の組織で TraceFlag の削除を試みる（NOT_FOUND の警告のあと、記録の ID を空にする） | 影響は小さい。シェル版と同じかの確認とあわせて直す |
| `folderLock` の古いロックの除去に競合がある | 影響は `.state` の更新の競合だけ。除去の前に pid を読み直す |
| `status`・`verify` の案内文が、シェル版のコマンド名（`sf-project.sh --reconnect` など）を指す | シェル版を外すときに、`sft project ...` へ直す |
| `VerifyGh` の `latest` は、gh が 3 回続けて失敗しても 0（実行なし）を返す | 再試行で、一時的な失敗は防げる。続けて失敗するときは、検証全体が止まる状況なので、基準の取得の失敗を呼び出し側へ返す形は、テストと一緒に直す |
| `ci-release-steps.ts` の `postSlack` が、Bot Token を curl の引数で渡す（`ps` で見える） | 移し元の wf-release.yml と同じ（退行ではない）。`metasync.ts` と同じく標準入力の設定（`-K -`）にそろえる |
| `run.ts` の `stopTree` が、終わった子の PID へ SIGKILL を送りうる | PID の再利用が重なる場合だけ。子の生存を確かめてから送る |
| `project add-tier` が、途中で失敗すると、元のブランチに戻らない | 冒頭コメントに、戻らないことを書く。シェル版の add_tier.sh と同じかを確かめて、直す |
| `project create` の完了済みメニューの `verify` が、`project-verify.log` でなく `project-create.log` に記録される | 意図した動き。project-verify.ts の冒頭に、注記する |
| `sft log pull` で、待っている間に取得役が死ぬと、「90 秒で終わりませんでした」の警告になり、取り直さずに古い分で要約する | 動きは、シェル版と同じ。`dead` の結果を足して、自分で取り直す形は、テストと一緒に直す |
| `VerifyGh.fileSha` は、gh が 3 回続けて失敗すると、「ファイルなし」と同じ扱い（404 と失敗を区別できない） | 再試行で一時的な失敗は防げる。区別するには、gh の終了コード・標準エラーを返す形にする |
| sft 版の yml で、一方通行の確認（R0〜R3）を動かす sft が、検査される PR 自身の版（PR の先端のコミットの `sf-tools/package.json` の固定）になる（シェル版は、PR と無関係の `~/sf-tools`（main か `SF_TOOLS_BRANCH`）で判定していた） | 設計 4.6 の「それぞれのブランチの版で動く」の結果。PR が、判定の弱い古い版に固定すると、守りが緩む。公開後の `force-test-ts` で、判定の sft を、ベース側（main）の固定版にするか、版の更新の PR を、必ず前の段階の印で止める（4.3 の R1。実装済み）ことで足りるかを決める |
| （直した。2026-12-07）sft 版の yml で、PR の先端の `npm ci` と、その sft が、組織へのログインのあとに動いていた | `--ignore-scripts` は、インストールのスクリプトを止めるだけ。取り込んだ `bin/sft.js` は、ログイン済みの環境で動く（ロックファイルの `resolved` を変えた PR は、実行コードを差し替えられる）。独立レビューの指摘を受け、wf-validate・wf-release（mark-only は、ログインしない）とも、PR の先端の取得・`npm ci`・確認（`validate-stack`・`promote-check`）を、`select-org`・`login` の前へ移した。順序は `workflow-templates.test.ts` が確かめる |
| sft 版の wf-release の check-branch は、`npm ci` が失敗しうる（シェル版は git だけ）。失敗すると、リリースのジョブがスキップされ、Slack の通知もない（赤い実行だけが残る） | 取りこぼしは、赤い実行と、次の段階の R1 の停止で気づける。公開後に、運用で足りるかを決める（足りなければ、check-branch の失敗の通知を足す） |
| wf-release の check-branch は、マージしていない閉じた PR でも動く（`merged == true` の条件がない）。判定は PR のマージ参照の木を読み、リリース本体は `merge_commit_sha` を使う | シェル版と同じ振る舞い。必須チェックの名前に関わるため、条件を足す前に Ruleset との関係を確かめる。公開後の `force-test-ts` で確かめる |
| `toolingChange` の 3000 件の上限は、ファイル数でなく出力の行数（移動は 2 行）で数える | 超えたときは `unknown`（印を付けない・順序チェックを素通りさせない）に倒れるだけで、通す方向の誤りはない |
| （直した）`sft project status`・`update-workflows --check` が、sft 版（`templates-ts/`）でなく、シェル版（`templates/`）の雛形と比べた（`force-test-ts` の実機。2026-12-05） | 読む先を `templates-ts/.github/workflows` に変え、`templates-ts/` を公開物に入れ、`project create` も、ワークフローを `templates-ts/` で上書きするようにした。入れ替えは、段階 6 まで行わない（設計 4.6） |
| （直した）`sft project create` が、force-* に sft の版を固定しなかった（`sf-tools/package.json` を書かず、`package-lock.json` を作らず、`.gitignore` がロックファイルを無視した）。`force-test-ts` は、手で足していた | create の Phase 4 が、自分の版で `sf-tools/package.json` と `package-lock.json` を作る（あれば触らない・開発中の版は警告のみ）。`gitignore.template` に `!sf-tools/package-lock.json` を足した（2026-12-05）。`sft project upgrade <版>` を作った（`src/core/project/project-upgrade.ts`・`tests/ts/project-upgrade.test.ts`）。package.json とロックの書き換えまで。古い版から新しい版への受け渡し（`--finish`）は作らず、続きは `npm ci` → `update-workflows` → `push` を案内する。コミットはしない（2026-12-05） |
| `project status` が、sft 版の force-* でも、「SF_TOOLS_BRANCH が…sf-metasync.sh を使います」の警告を出す。`create-connect` が、開発版のとき `SF_TOOLS_BRANCH=development` を登録する（sft 版の yml は、この Variable を読まない） | 無害。段階 5 で、`create` の登録と警告を、sft 版に合わせて外す |
| ランチャーの Start 項目の中身（`runStart` の再入。組織が変わったら、デバッグログを移す）のテストがない。ログインし直す途中で失敗すると、`sf org logout` 済みのままランチャーに戻る | 段階 4 の実機の確認（PC のスレッド）で見る。必要なら、ログアウトを、ログイン成功のあとにする |
| 新しい版の知らせは、試しの版では next の札とだけ比べる（latest が先に進んでも出ない）。dist-tags に next がないと、失敗扱いで 1 時間ごとに問い合わせる。記録は直書きで、同時の起動では壊れうる（確かめ直すだけ） | 実害は小さい。必要になったら、latest と next の新しいほうと比べる・札なしを 24 時間記録する（レビュー 2 回目、2026-12-05） |
| `connectedAlias` の `sf org display` にタイムアウトがない（シェル版も同じ）。`project status` の sft 版の判定は、`run: \|` の複数行や無効化（`\| true`）を見分けない（今の雛形は 1 行形式） | 退行ではない。実機で固まったら、30〜60 秒を付ける（レビュー 2 回目） |
| `project upgrade` の `--finish`（古い版から新しい版への受け渡し）・`project create` の最後の診断が `shellTemplateDir` を渡さない | 段階 5 の続き・create の最後の診断は、シェル版の yml を見分けるだけ（影響は表示のみ） |
| （直した）`sft` の案内文の旧名（`sf-project.sh`・`sf-update-workflows.sh`・`sf-update-secret.sh`・`sf-log.sh`・`sf-pr.sh`・`sf-push.sh`・`sf-release.sh`・`sf-update-cli.sh`）は、`sft ...` に直した（2026-12-05）。`project-status.ts` の「シェル版の wf-metasync.yml を見分ける `sf-metasync.sh`」は、判定のために残す | 旧名は、判定の対象の文字列以外には残っていない。`sft project upgrade` は、書き換えまで作った（`--finish` は見送り） |
| `project status`・`add-tier`・`remove-tier` の「段階の切り替えに対応しているか」の判定は、sft 版の yml（`ci check-branch`・`sft metasync`）も対応として扱う（2026-12-05。`force-test-ts` の実機） | 判定は、テストが `templates-ts/` の実物を読んで確かめる |
| （直した）`1.4.0-dev.2` の公開物に `lib/`・`config/`・`templates/` がなく、`sft metasync` が「`lib/metasync.js` が見つかりません」で失敗した（`force-test-ts` の実機。2026-12-05） | `1.4.0-dev.3` で `files` に足し、`pack.test.ts` に、`src/io` が `../../` で指す先がすべて公開物に入る検査を足した。`1.4.0-dev.2` は deprecate する |
| （直した）版・ワークフローだけの PR に、対象のファイルがないと、マージ後の「印だけ付ける」が R0 で失敗した（`force-test-ts` の実機。2026-12-05） | `promote-check` が、ファイルなしを、版・ワークフローの PR では「空」として扱うよう修正し、テストを足した（設計 one-way 3.2.1）。1.4.0-dev.2 の公開後に、PC のスレッドで再確認する |
| （直した）`templates/gitignore.template` が `sf-tools/package-lock.json` を無視していた | `!sf-tools/package-lock.json` を足した（`project create` が `templates/` を基にするため。2026-12-05） |
| `workflow-templates.test.ts` は、yml のステップの `env:` と `ci-*.ts` の `box.env` の突き合わせ・YAML 自体の構文の解析をしない | 手で突き合わせて合っていることは確かめた（3 回目のレビュー）。パーサ（追加パッケージ）が要るため、公開後の `force-test-ts` での実行で確かめる。必須の環境変数を足すときは、yml も同じ変更で直す |
