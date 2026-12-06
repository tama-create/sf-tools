#!/bin/bash
# ==============================================================================
# test_e2e.sh - tests/e2e/（実環境での sf-project 通し検証）の安全ガードと部品のテスト（1/2）
# ==============================================================================
# テストが多く、時間がかかる（Windows の CI で約 8 分）ため、2 つのファイル（test_e2e.sh・test_e2e2.sh）に分け、並列に動かす。
# 共通の部品（モックの作成・関数の呼び出し・cleanup / scenario の実行）は tests/e2e-test-lib.sh。
# このファイルは 1〜24（シナリオ方式の読み取りまで）と 32、test_e2e2.sh は 25〜31・33〜35（実行を伴うシナリオ）。
#
# 実際の GitHub / Salesforce には接続しない（gh / sf はモック）。
# e2e 本体（run.sh）は実環境を使うため、通常のテストには含めない。ここでは、
# 「消してはいけないものを消さない」ことを中心に確認する。
#
# 【テストケース】
#   1. 名前の判定（削除対象かどうか）
#   2. ガード（GitHub Actions 上は、専用ワークフロー e2e.yml だけ通る。gh ユーザー不一致では動かない）
#   3. 削除関数は、ガードを通らない・対象外の名前なら動かない
#   4. 鍵一式の読み込み（未設定・権限）
#   5. cleanup.sh の既定（一覧のみ。何も削除しない）
#   6. cleanup.sh --yes（対象だけを削除し、他は残す）
#   7. cleanup.sh の確認（N・delete 以外の入力で中止）
#   8. sf の差し替え（login web だけを置き換え、他はそのまま渡す）
#   9. sf のエイリアスの保存・復元
#  10. sf-project に流す入力の台本
#  11. run.sh のガード（GitHub Actions 上・鍵一式なしでは動かない）
#  15. 一覧の取得に失敗したとき（再試行・「対象なし」と取り違えない）
#  16. ローカルの削除の補強（想定外の中身・シンボリックリンクは消さない）
#  17. Hello World の Apex（名前の判定・一覧・件数・削除・後掃除）
#  18. GitHub の PR を使った流れ（ブランチ・ファイル・PR・マージ・Actions の待ち）
#  19. sf-tools のコマンドの実行（sf-job.sh / sf-push.sh など）と、code の差し替え
#  20. doctor.sh（e2e を動かせる環境かの確認。秘密の値を出さない）
#  21. 検証の記録（e2e の最後に表示する、表の 1 行）
#  22. ブラウザの差し替え（OS ごとの open_browser が使うコマンドを、すべて差し替える）
#  23. wf-sequence の確認の部品（PR を閉じる・コメントの確認・動き出した検証の取り消し）
#  24. シナリオ方式（scenario.sh。読み取りのみ・状態の確認・ガード）と、秘密情報の検査（e2e_scan_secrets）
#  25. シナリオ manual-delete（Secret・Variable の削除 → 検出 → 元に戻す。終了時に必ず戻す）
#  26. シナリオ validate-fail（壊れた Apex の PR → wf-validate が失敗 → 直すと成功。マージしない・必ず後始末する）
#  27. シナリオ dist-main（配布版 = SF_TOOLS_BRANCH 未設定で、sf-tools の main が使われる。rr の直後だけ）
#  28. シナリオ metasync-diff（組織側だけの Apex が、wf-metasync で main に反映される。組織と main を、必ず戻す）
#  29. 中断→再開（run.sh --interrupt）と、git の shim（main への push を 1 回だけ失敗させる）
#  30. シナリオ one-way（一方通行の決まり。前提の確認・開始の警告・途中で止まったときの後始末。流れ全体は e2e で確かめる）
#  31. シナリオ restart-org（sf-switch-org で接続先を staging の組織に切り替え → dry-run → 元に戻す）
#  33. シナリオ sync-wf（改変したワークフローを sf-update-workflows が見つけて直す・--remove は雛形にあるファイルを拒否・クローンの中だけ）
#  34. シナリオ update-secret（sf-update-secret で秘密鍵を同じ鍵で上書き・更新日時が進む・誤ったパスは拒否される）
#  35. シナリオ cross-os（別の OS が作ったリポジトリの確認: CRLF がない・フックが同じ内容で実行できる・sf-update-workflows --check が成功する。読み取りのみ）
#  36. needs-e2e.sh（rr の前に、e2e が必要かの判定。対象のパスの正本）
#  32. GitHub Actions で動かす準備（ci-fixture.sh が鍵一式を作る・e2e.yml とガードの整合。ガードは 2 で、Actions 上でも専用ワークフローだけ通る）
# ==============================================================================
source "$(dirname "${BASH_SOURCE[0]}")/e2e-test-lib.sh"
echo -e "${CLR_HEAD}=== tests/e2e（安全ガードと部品）===${CLR_RST}"




# ------------------------------------------------------------------------------
# 1. 名前の判定
# ------------------------------------------------------------------------------
test_e2e_names() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 名前の判定（削除対象かどうか）${CLR_RST}"
    local mb; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    _e2e_call '
        e2e_is_target_repo force-e2e-20261004-103000 || echo BAD1
        e2e_is_target_repo force-test-win            && echo BAD2
        e2e_is_target_repo force-e2e-abc             && echo BAD3
        e2e_is_target_repo force-e2e-20261004-1030   && echo BAD4
        e2e_is_target_repo xforce-e2e-20261004-103000 && echo BAD5
        e2e_is_target_repo "force-e2e-20261004-103000;rm" && echo BAD6
        e2e_is_target_eca SF_TOOLS_force_e2e_20261004_103000 || echo BAD7
        e2e_is_target_eca SF_TOOLS                    && echo BAD8
        e2e_is_target_eca SF_TOOLS_force_test_win     && echo BAD9
        e2e_is_target_eca SF_TOOLS_force_e2e_abc      && echo BAD10
        e2e_is_target_project e2e-20261004-103000 || echo BAD11
        e2e_is_target_project test-win               && echo BAD12
        e2e_is_target_jwt_dir force-e2e-20261004-103000 || echo BAD13
        e2e_is_target_jwt_dir force-test-win          && echo BAD14
        [[ "$(e2e_new_project_name)" =~ ^e2e-[0-9]{8}-[0-9]{6}$ ]] || echo BAD15
        e2e_is_target_tmp e2e-run.AbCdEf        || echo BAD21
        e2e_is_target_tmp e2e-sfdx-url.AbCdEf   || echo BAD22
        e2e_is_target_tmp e2e-eca-del.123456    || echo BAD23
        e2e_is_target_tmp e2e-run.AbC           && echo BAD24
        e2e_is_target_tmp e2e-run.AbCdEf1       && echo BAD25
        e2e_is_target_tmp other.AbCdEf          && echo BAD26
        e2e_is_target_tmp "e2e-run.AbCdEf;rm"   && echo BAD27
        OSTYPE=cygwin;    e2e_is_windows || echo BAD16
        OSTYPE=msys;      e2e_is_windows || echo BAD17
        OSTYPE=mingw64;   e2e_is_windows || echo BAD18
        OSTYPE=linux-gnu; e2e_is_windows && echo BAD19
        OSTYPE=darwin22;  e2e_is_windows && echo BAD20
        echo DONE'
    assert_file_contains     "$mb/out.log" "DONE"  "判定の関数が最後まで実行された"
    assert_file_not_contains "$mb/out.log" "BAD"   "対象は一致し、対象外（他のリポジトリ・アプリ・不正な名前）は一致しない"
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 2. ガード
# ------------------------------------------------------------------------------
test_e2e_guard() {
    echo ""; echo -e "${CLR_HEAD}[TEST] ガード（GitHub Actions 上・gh ユーザー不一致では動かない）${CLR_RST}"
    local mb; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; _mk_mocks "$mb"; _mk_fixture "$FX"

    _e2e_call 'e2e_load_fixture; e2e_guard_env; echo "GUARD=${E2E_GUARD_OK}"'
    assert_file_contains "$mb/out.log" "GUARD=1" "正常: ガードを通る（E2E_GUARD_OK=1）"

    GITHUB_ACTIONS=true _e2e_call 'e2e_load_fixture; e2e_guard_env; echo "GUARD=${E2E_GUARD_OK}"'
    assert_file_not_contains "$mb/out.log" "GUARD=1" "GitHub Actions 上では、ガードを通らない"
    assert_file_contains     "$mb/out.log" "GitHub Actions 上では" "その旨が表示される"

    # GitHub Actions 上でも、専用のワークフロー（e2e.yml）の条件が、すべてそろえば通る。1 つでも欠けると通らない
    local _wf="tama-create/sf-tools/.github/workflows/e2e.yml@refs/heads/development"
    local _body='e2e_load_fixture; e2e_guard_env; echo "GUARD=${E2E_GUARD_OK}"; echo "GA=${GITHUB_ACTIONS:-unset} CI=${CI:-unset}"'
    GITHUB_ACTIONS=true CI=true E2E_ALLOW_ACTIONS=1 GITHUB_WORKFLOW_REF="$_wf" GITHUB_EVENT_NAME=workflow_dispatch _e2e_call "$_body"
    assert_file_contains "$mb/out.log" "GUARD=1" "専用のワークフロー（e2e.yml・development・手動）なら、Actions 上でも、ガードを通る"
    assert_file_contains "$mb/out.log" "GA=unset CI=unset" "通ったあとは、GITHUB_ACTIONS・CI を外す（クライアント PC と同じ動きを確かめるため）"
    GITHUB_ACTIONS=true E2E_ALLOW_ACTIONS=1 GITHUB_WORKFLOW_REF="${_wf/development/main}" GITHUB_EVENT_NAME=workflow_dispatch _e2e_call "$_body"
    assert_file_contains "$mb/out.log" "GUARD=1" "main の上の手動実行（workflow_dispatch）も通る"
    GITHUB_ACTIONS=true E2E_ALLOW_ACTIONS=1 GITHUB_WORKFLOW_REF="$_wf" GITHUB_EVENT_NAME=schedule _e2e_call "$_body"
    assert_file_contains "$mb/out.log" "GUARD=1" "定期実行（schedule）も通る"
    GITHUB_ACTIONS=true GITHUB_WORKFLOW_REF="$_wf" GITHUB_EVENT_NAME=workflow_dispatch _e2e_call "$_body"
    assert_file_not_contains "$mb/out.log" "GUARD=1" "E2E_ALLOW_ACTIONS=1 の印がないと、通らない"
    GITHUB_ACTIONS=true E2E_ALLOW_ACTIONS=1 GITHUB_WORKFLOW_REF="tama-create/sf-tools/.github/workflows/test.yml@refs/heads/development" GITHUB_EVENT_NAME=workflow_dispatch _e2e_call "$_body"
    assert_file_not_contains "$mb/out.log" "GUARD=1" "ほかのワークフロー（test.yml）からは、通らない"
    GITHUB_ACTIONS=true E2E_ALLOW_ACTIONS=1 GITHUB_WORKFLOW_REF="someone/sf-tools/.github/workflows/e2e.yml@refs/heads/development" GITHUB_EVENT_NAME=workflow_dispatch _e2e_call "$_body"
    assert_file_not_contains "$mb/out.log" "GUARD=1" "ほかのリポジトリの e2e.yml（フォークなど）からは、通らない"
    GITHUB_ACTIONS=true E2E_ALLOW_ACTIONS=1 GITHUB_WORKFLOW_REF="${_wf/development/feature-x}" GITHUB_EVENT_NAME=workflow_dispatch _e2e_call "$_body"
    assert_file_not_contains "$mb/out.log" "GUARD=1" "development・main 以外のブランチの上では、通らない"
    GITHUB_ACTIONS=true E2E_ALLOW_ACTIONS=1 GITHUB_WORKFLOW_REF="$_wf" GITHUB_EVENT_NAME=push _e2e_call "$_body"
    assert_file_not_contains "$mb/out.log" "GUARD=1" "push のイベントでは、通らない（e2e.yml に push の起動はない。mm では動かさない）"
    GITHUB_ACTIONS=true E2E_ALLOW_ACTIONS=1 GITHUB_WORKFLOW_REF="$_wf" GITHUB_EVENT_NAME=pull_request _e2e_call "$_body"
    assert_file_not_contains "$mb/out.log" "GUARD=1" "pull_request のイベントでは、通らない"
    GITHUB_ACTIONS=true E2E_ALLOW_ACTIONS=1 GITHUB_WORKFLOW_REF="$_wf" GITHUB_EVENT_NAME=workflow_dispatch MOCK_GH_API_USER=someone-else _e2e_call "$_body"
    assert_file_not_contains "$mb/out.log" "GUARD=1" "Actions 上でも、gh のユーザーが E2E_GH_USER と違うと、通らない（既存のガードは、そのまま）"

    MOCK_GH_API_USER=someone-else _e2e_call 'e2e_load_fixture; e2e_guard_env; echo "GUARD=${E2E_GUARD_OK}"'
    assert_file_not_contains "$mb/out.log" "GUARD=1" "gh のユーザーが E2E_GH_USER と違うと、ガードを通らない"
    assert_file_contains     "$mb/out.log" "一致しません" "その旨が表示される"

    unset MOCK_CALL_LOG
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 3. 削除関数のガード
# ------------------------------------------------------------------------------
test_e2e_delete_guards() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 削除関数は、ガードを通らない・対象外の名前なら動かない${CLR_RST}"
    local mb; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; _mk_mocks "$mb"; _mk_fixture "$FX"
    : > "$MOCK_CALL_LOG"

    _e2e_call 'e2e_load_fixture; e2e_delete_repo force-e2e-20261004-103000'
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "ガードを通っていないと、リポジトリを削除しない"

    _e2e_call 'e2e_load_fixture; e2e_guard_env; e2e_delete_repo force-test-win'
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "対象外の名前（force-test-win）は削除しない"

    _e2e_call 'e2e_load_fixture; e2e_guard_env; e2e_delete_repo "force-e2e-20261004-103000 force-test-win"'
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "空白を含む名前（複数指定）は削除しない"

    _e2e_call 'e2e_load_fixture; e2e_guard_env; e2e_delete_eca SF_TOOLS'
    assert_file_not_contains "$MOCK_CALL_LOG" "project deploy" "対象外のアプリ（SF_TOOLS）は削除しない"

    _e2e_call 'e2e_load_fixture; e2e_guard_env; e2e_delete_local /tmp/some/test-win; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "対象外のフォルダ名は削除しない（異常終了する）"

    _e2e_call 'e2e_load_fixture; e2e_guard_env; e2e_delete_repo force-e2e-20261004-103000'
    assert_file_contains "$MOCK_CALL_LOG" "gh repo delete tamashimon-org/force-e2e-20261004-103000 --yes" "対象の名前は削除する（オーナーは鍵一式の E2E_OWNER）"

    unset MOCK_CALL_LOG
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 4. 鍵一式の読み込み
# ------------------------------------------------------------------------------
test_e2e_fixture() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 鍵一式の読み込み${CLR_RST}"
    local mb; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; _mk_mocks "$mb"

    FX="$mb/none.env" _e2e_call 'e2e_load_fixture; echo LOADED'
    assert_file_not_contains "$mb/out.log" "LOADED" "ファイルが無いと、読み込みに失敗する"

    _mk_fixture "$FX"; sedi '/E2E_PAT_TOKEN/d' "$FX"
    _e2e_call 'e2e_load_fixture; echo LOADED'
    assert_file_not_contains "$mb/out.log" "LOADED" "必須の項目が未設定だと、読み込みに失敗する"
    assert_file_contains     "$mb/out.log" "E2E_PAT_TOKEN が未設定" "未設定の項目名が表示される"

    if [[ "$OSTYPE" != "msys"* && "$OSTYPE" != "mingw"* && "$OSTYPE" != "cygwin"* ]]; then
        _mk_fixture "$FX"; chmod 644 "$FX"
        _e2e_call 'e2e_load_fixture; echo LOADED'
        assert_file_not_contains "$mb/out.log" "LOADED" "権限が 600 でないと、読み込みに失敗する"
        _mk_fixture "$FX"
        _e2e_call 'e2e_load_fixture; echo LOADED'
        assert_file_contains     "$mb/out.log" "LOADED" "権限が 600 なら、読み込める"
    fi

    unset MOCK_CALL_LOG
    teardown "$mb"
}



# ------------------------------------------------------------------------------
# 5. cleanup.sh の既定（一覧のみ）
# ------------------------------------------------------------------------------
test_e2e_cleanup_list() {
    echo ""; echo -e "${CLR_HEAD}[TEST] cleanup.sh の既定は、一覧のみ（何も削除しない）${CLR_RST}"
    _mk_cleanup_env
    _run_cleanup; local rc=$?
    assert_exit_ok "$rc" "一覧のみ → 終了コード 0"
    assert_file_contains     "$MB/out.log" "GitHub: tamashimon-org/force-e2e-20260101-000000" "対象のリポジトリが一覧に出る"
    assert_file_contains     "$MB/out.log" "GitHub: tamashimon-org/force-e2e-20260102-010101" "対象のリポジトリ（2 件目）が一覧に出る"
    assert_file_not_contains "$MB/out.log" "force-test-win"  "対象外のリポジトリは一覧に出ない"
    assert_file_not_contains "$MB/out.log" "force-e2e-abc"   "形式が違うリポジトリは一覧に出ない"
    assert_file_contains     "$MB/out.log" "Salesforce: SF_TOOLS_force_e2e_20260101_000000" "対象のアプリが一覧に出る"
    assert_file_not_contains "$MB/out.log" "Salesforce: SF_TOOLS_force_test_win" "対象外のアプリは一覧に出ない"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete"      "リポジトリを削除しない"
    assert_file_not_contains "$MOCK_CALL_LOG" "post-destructive"    "アプリを削除しない"
    assert_dir_exists "$CB/root/home/tamashimon-org/e2e-20260101-000000" "ローカルの作業フォルダが残っている"
    assert_dir_exists "$HM/.sf-jwt/force-e2e-20260101-000000"            "ローカルの証明書フォルダが残っている"
    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 6. cleanup.sh --yes（対象だけを削除する）
# ------------------------------------------------------------------------------
test_e2e_cleanup_delete() {
    echo ""; echo -e "${CLR_HEAD}[TEST] cleanup.sh --yes は、対象だけを削除し、他は残す${CLR_RST}"
    _mk_cleanup_env
    _run_cleanup --yes --no-confirm; local rc=$?
    assert_exit_ok "$rc" "削除 → 終了コード 0"
    assert_file_contains     "$MOCK_CALL_LOG" "gh repo delete tamashimon-org/force-e2e-20260101-000000 --yes" "対象のリポジトリを削除する"
    assert_file_contains     "$MOCK_CALL_LOG" "gh repo delete tamashimon-org/force-e2e-20260102-010101 --yes" "対象のリポジトリ（2 件目）を削除する"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete tamashimon-org/force-test-win" "対象外のリポジトリ（force-test-win）は削除しない"
    assert_file_not_contains "$MOCK_CALL_LOG" "force-e2e-abc"                              "形式が違うリポジトリは削除しない"
    assert_file_contains     "$MOCK_CALL_LOG" "post-destructive-changes destructiveChanges.xml" "アプリを削除用のデプロイで消す"
    assert_file_contains     "$MOCK_CALL_LOG" "<members>SF_TOOLS_force_e2e_20260101_000000</members><name>ExternalClientApplication</name>" "対象のアプリ本体を指定する"
    assert_file_contains     "$MOCK_CALL_LOG" "<members>SF_TOOLS_force_e2e_20260101_000000_glbloauth</members><name>ExtlClntAppGlobalOauthSettings</name>" "構成要素（グローバル OAuth 設定）も指定する"
    assert_file_contains     "$MOCK_CALL_LOG" "<name>ExtlClntAppOauthConfigurablePolicies</name>" "構成要素（OAuth ポリシー）も指定する"
    assert_file_contains     "$MOCK_CALL_LOG" "<name>ExtlClntAppConfigurablePolicies</name>"      "構成要素（ポリシー）も指定する"
    assert_file_not_contains "$MOCK_CALL_LOG" "<members>SF_TOOLS</members>"                 "元からあるアプリ（SF_TOOLS）は削除しない"
    assert_file_not_contains "$MOCK_CALL_LOG" "SF_TOOLS_force_test_win"                    "対象外のアプリ（SF_TOOLS_force_test_win）は削除しない"
    assert_dir_not_exists "$CB/root/home/tamashimon-org/e2e-20260101-000000" "対象のローカル作業フォルダを削除する"
    assert_dir_not_exists "$HM/.sf-jwt/force-e2e-20260101-000000"            "対象の証明書フォルダを削除する"
    assert_dir_exists     "$CB/root/home/tamashimon-org/test-win"            "対象外の作業フォルダ（test-win）は残る"
    assert_dir_exists     "$HM/.sf-jwt/force-test-win"                       "対象外の証明書フォルダ（force-test-win）は残る"
    assert_file_contains  "$MOCK_CALL_LOG" "sf alias unset sf-tools-e2e-admin" "終了時に、管理用の一時エイリアスを外す"
    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 7. cleanup.sh の確認
# ------------------------------------------------------------------------------
test_e2e_cleanup_confirm() {
    echo ""; echo -e "${CLR_HEAD}[TEST] cleanup.sh --yes の確認（N・delete 以外の入力で中止）${CLR_RST}"
    _mk_cleanup_env
    printf 'N' | _run_cleanup --yes; local rc=$?
    assert_exit_fail "$rc" "確認で N → 中止"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "確認で N → 削除しない"

    printf 'Ynodelete\n' | _run_cleanup --yes; rc=$?
    assert_exit_fail "$rc" "delete 以外の入力 → 中止"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "delete 以外の入力 → 削除しない"

    printf 'Ydelete\n' | _run_cleanup --yes; rc=$?
    assert_exit_ok "$rc" "delete と入力 → 削除を実行"
    assert_file_contains "$MOCK_CALL_LOG" "gh repo delete tamashimon-org/force-e2e-20260101-000000 --yes" "delete と入力 → リポジトリを削除する"
    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 8. sf の差し替え
# ------------------------------------------------------------------------------
test_e2e_sf_shim() {
    echo ""; echo -e "${CLR_HEAD}[TEST] sf の差し替え（login web だけを置き換え、他はそのまま渡す）${CLR_RST}"
    local b mb sd; b=$(mktemp -d "${TMPDIR:-/tmp}/test-e2e-shim-XXXX")
    mb="$b/real"; sd="$b/shim"; mkdir -p "$mb" "$sd"
    export MOCK_CALL_LOG="$b/calls.log"; : > "$MOCK_CALL_LOG"
    _mk_mocks "$mb"
    cp "$E2E_DIR/shims/sf" "$sd/sf"; chmod +x "$sd/sf"
    printf 'force://PlatformCLI::fakeurl@example.my.salesforce.com' > "$b/url.txt"

    ( export E2E_SHIM_DIR="$sd" E2E_SFDX_URL_FILE="$b/url.txt" PATH="$sd:$mb:$PATH"
      sf org login web --instance-url https://login.salesforce.com --alias sf-tools-PROD ) > /dev/null 2>&1
    assert_file_contains     "$MOCK_CALL_LOG" "sf org login sfdx-url --sfdx-url-file $b/url.txt --alias sf-tools-PROD" "login web は、認証 URL でのログインに置き換わる（エイリアスを引き継ぐ）"
    assert_file_not_contains "$MOCK_CALL_LOG" "org login web" "本物の login web（ブラウザ）は呼ばれない"

    : > "$MOCK_CALL_LOG"
    ( export E2E_SHIM_DIR="$sd" E2E_SFDX_URL_FILE="$b/url.txt" PATH="$sd:$mb:$PATH"
      sf project deploy start --source-dir force-app --target-org sf-tools-PROD ) > /dev/null 2>&1
    assert_file_contains "$MOCK_CALL_LOG" "sf project deploy start --source-dir force-app --target-org sf-tools-PROD" "login web 以外は、本物の sf にそのまま渡る"

    : > "$MOCK_CALL_LOG"
    ( export E2E_SHIM_DIR="$sd" E2E_SFDX_URL_FILE="$b/none.txt" PATH="$sd:$mb:$PATH"
      sf org login web --alias x ) > /dev/null 2>&1
    assert_exit_fail $? "認証 URL のファイルが無いと、失敗する"
    assert_file_not_contains "$MOCK_CALL_LOG" "org login" "認証 URL のファイルが無いと、ログインを呼ばない"

    # 段階ごとの組織: エイリアスの末尾（STG / DEV）で、認証 URL のファイルを選ぶ
    printf 'force://PlatformCLI::stgurl@stg.my.salesforce.com' > "$b/url-stg.txt"
    printf 'force://PlatformCLI::devurl@dev.my.salesforce.com' > "$b/url-dev.txt"
    : > "$MOCK_CALL_LOG"
    ( export E2E_SHIM_DIR="$sd" E2E_SFDX_URL_FILE="$b/url.txt" E2E_SFDX_URL_FILE_STG="$b/url-stg.txt" E2E_SFDX_URL_FILE_DEV="$b/url-dev.txt" PATH="$sd:$mb:$PATH"
      sf org login web --instance-url https://login.salesforce.com --alias sf-tools-STG
      sf org login web --instance-url https://login.salesforce.com --alias sf-tools-DEV
      sf org login web --instance-url https://login.salesforce.com --alias sf-tools-PROD ) > /dev/null 2>&1
    assert_file_contains "$MOCK_CALL_LOG" "--sfdx-url-file $b/url-stg.txt --alias sf-tools-STG" "末尾が STG のエイリアスは、staging の認証 URL を使う"
    assert_file_contains "$MOCK_CALL_LOG" "--sfdx-url-file $b/url-dev.txt --alias sf-tools-DEV" "末尾が DEV のエイリアスは、develop の認証 URL を使う"
    assert_file_contains "$MOCK_CALL_LOG" "--sfdx-url-file $b/url.txt --alias sf-tools-PROD"    "それ以外は、main の認証 URL を使う"

    # staging の認証 URL のファイルがないとき: main の組織に、ログインしない（別の組織に、つながらない）
    : > "$MOCK_CALL_LOG"
    ( export E2E_SHIM_DIR="$sd" E2E_SFDX_URL_FILE="$b/url.txt" PATH="$sd:$mb:$PATH"
      sf org login web --instance-url https://login.salesforce.com --alias sf-tools-STG ) > /dev/null 2>&1
    assert_exit_fail $? "STG の認証 URL のファイルが無いと、失敗する"
    assert_file_not_contains "$MOCK_CALL_LOG" "org login" "STG のファイルが無いとき、main の組織にログインしない"

    # 一時的なログインの失敗: 待って、やり直す（上限まで）
    : > "$MOCK_CALL_LOG"; rm -f "$b/login.cnt"
    ( export E2E_SHIM_DIR="$sd" E2E_SFDX_URL_FILE="$b/url.txt" E2E_SHIM_LOGIN_WAIT=0 MOCK_SF_ADMIN_FAIL_FIRST=2 PATH="$sd:$mb:$PATH"
      sf org login web --instance-url https://login.salesforce.com --alias sf-tools-PROD ) > /dev/null 2>&1
    assert_exit_ok $? "認証 URL でのログインが 2 回失敗しても、3 回目で成功する（一時的な失敗のやり直し）"
    assert_equals "$(grep -c 'org login sfdx-url' "$MOCK_CALL_LOG")" "3" "やり直しは、3 回まで"
    : > "$MOCK_CALL_LOG"; rm -f "$b/login.cnt"
    ( export E2E_SHIM_DIR="$sd" E2E_SFDX_URL_FILE="$b/url.txt" E2E_SHIM_LOGIN_WAIT=0 MOCK_SF_ADMIN_FAIL_FIRST=9 PATH="$sd:$mb:$PATH"
      sf org login web --instance-url https://login.salesforce.com --alias sf-tools-PROD ) > /dev/null 2>&1
    assert_exit_fail $? "ログインが上限まで失敗し続けたら、失敗する"
    assert_equals "$(grep -c 'org login sfdx-url' "$MOCK_CALL_LOG")" "3" "失敗し続けても、試行は 3 回で止まる"

    unset MOCK_CALL_LOG
    teardown "$b"
}

# ------------------------------------------------------------------------------
# 9. sf のエイリアスの保存・復元
# ------------------------------------------------------------------------------
test_e2e_alias_restore() {
    echo ""; echo -e "${CLR_HEAD}[TEST] sf のエイリアスの保存・復元${CLR_RST}"
    local mb; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; _mk_mocks "$mb"

    MOCK_SF_ALIASES="DevHub=hub@example.com develop=dev@example.com" _e2e_call 'e2e_alias_snapshot "'"$mb"'/snap.txt"'
    assert_file_contains "$mb/snap.txt" "DevHub=hub@example.com" "エイリアスを保存できる（1 件目）"
    assert_file_contains "$mb/snap.txt" "develop=dev@example.com" "エイリアスを保存できる（2 件目）"

    # テスト中に、prod が増え、develop の指す先が変わった状態
    : > "$MOCK_CALL_LOG"
    MOCK_SF_ALIASES="DevHub=hub@example.com develop=CHANGED@example.com prod=p@example.com" \
        _e2e_call 'e2e_alias_restore "'"$mb"'/snap.txt"'
    assert_file_contains     "$MOCK_CALL_LOG" "sf alias unset prod"                    "増えたエイリアス（prod）は外す"
    assert_file_contains     "$MOCK_CALL_LOG" "sf alias set develop=dev@example.com"   "指す先が変わったエイリアス（develop）は元に戻す"
    assert_file_not_contains "$MOCK_CALL_LOG" "sf alias set DevHub"                    "変わっていないエイリアスは触らない"
    assert_file_not_contains "$MOCK_CALL_LOG" "sf alias unset develop"                 "元からあったエイリアスは外さない"

    # テスト中に、develop が消えた状態
    : > "$MOCK_CALL_LOG"
    MOCK_SF_ALIASES="DevHub=hub@example.com" _e2e_call 'e2e_alias_restore "'"$mb"'/snap.txt"'
    assert_file_contains "$MOCK_CALL_LOG" "sf alias set develop=dev@example.com" "消えたエイリアスは付け直す"

    unset MOCK_CALL_LOG
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 10. sf-project に流す入力の台本
# ------------------------------------------------------------------------------
test_e2e_input() {
    echo ""; echo -e "${CLR_HEAD}[TEST] sf-project に流す入力の台本${CLR_RST}"
    local mb out; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; _mk_mocks "$mb"; _mk_fixture "$FX"
    _e2e_call 'e2e_load_fixture; e2e_make_input'
    out=$(cat "$mb/out.log")
    local expected
    expected=$'Y\nY\n2\nY\n3\nghp_fakepat\n\nxoxb-fakeslack\nC01ABCDEFGH\n\n1'
    assert_equals "$out" "$expected" "台本が、質問の順番どおりである（Y→Y→2→Y→3→PAT→空→Slack→ID→空→ログイン先 1）"
    unset MOCK_CALL_LOG
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 11. run.sh のガード
# ------------------------------------------------------------------------------
test_e2e_run_guard() {
    echo ""; echo -e "${CLR_HEAD}[TEST] run.sh のガード（GitHub Actions 上・鍵一式なしでは動かない）${CLR_RST}"
    _mk_cleanup_env
    local rc

    ( cd "$HM" && export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$FX" GITHUB_ACTIONS=true
      printf 'Y' | bash "$E2E_DIR/run.sh" ) > "$MB/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "GitHub Actions 上では、run.sh は中止する"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "GitHub Actions 上では、何も削除しない"

    ( cd "$HM" && export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$CB/none.env"
      printf 'Y' | bash "$E2E_DIR/run.sh" ) > "$MB/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "鍵一式が無いと、run.sh は中止する"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "鍵一式が無いと、何も削除しない"

    ( cd "$HM" && export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$FX"
      printf 'N' | bash "$E2E_DIR/run.sh" ) > "$MB/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "確認で N → run.sh は中止する"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "確認で N → 何も削除しない"

    local f
    for f in run.sh cleanup.sh bootstrap.sh; do
        bash "$E2E_DIR/$f" --help 2>&1 | grep -q "オプション\|処理の流れ" \
            && pass "${f} --help が表示できる" || fail "${f} --help が表示できる"
    done

    # --layout の指定の検証（何も実行せずに、中止する）
    : > "$MOCK_CALL_LOG"
    ( cd "$HM" && export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$FX"
      printf 'Y' | bash "$E2E_DIR/run.sh" --layout 4 ) > "$MB/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "--layout 4（範囲外）→ 中止する"
    assert_file_contains "$MB/out.log" "--layout は、1・2・3 のいずれかです" "--layout: 理由が表示される"
    ( cd "$HM" && export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$FX"
      printf 'Y' | bash "$E2E_DIR/run.sh" --layout 2 --resume ) > "$MB/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "--layout と --resume の同時指定 → 中止する"
    assert_file_contains "$MB/out.log" "新しくリポジトリを作るときだけ" "--layout + --resume: 理由が表示される"
    ( cd "$HM" && export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$FX"
      printf 'Y' | bash "$E2E_DIR/run.sh" --layout ) > "$MB/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "--layout に値がない → 中止する"
    # 2 層・3 層に必要な組織が、鍵一式にない（main だけ）→ 何もせずに、中止する
    ( cd "$HM" && export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$FX"
      printf 'Y' | bash "$E2E_DIR/run.sh" --layout 3 ) > "$MB/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "--layout 3 で、鍵一式に develop の組織がない → 中止する"
    assert_file_contains "$MB/out.log" "bootstrap.sh --add-orgs" "鍵一式にない組織: 追加の方法が表示される"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "オプションの検証で中止したとき: 何も削除しない"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo create" "オプションの検証で中止したとき: 何も作らない"
    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 12. 認証 URL の検証と取得
# ------------------------------------------------------------------------------
test_e2e_sfdx_url() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 認証 URL の検証と取得（新しい sf は --verbose で隠すため）${CLR_RST}"
    local mb out; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; _mk_mocks "$mb"; _mk_fixture "$FX"

    # 形式の判定
    _e2e_call '
        e2e_valid_sfdx_url "force://PlatformCLI::abc123.def@host.my.salesforce.com"            || echo BAD1
        e2e_valid_sfdx_url "force://clientid:clientsecret:abc123@host.my.salesforce.com"       || echo BAD2
        e2e_valid_sfdx_url "[REDACTED] Use '"'"'sf org auth show-sfdx-auth-url'"'"' to view"      && echo BAD3
        e2e_valid_sfdx_url ""                                                                  && echo BAD4
        e2e_valid_sfdx_url "force://x@y"                                                       && echo BAD5
        e2e_valid_sfdx_url "https://PlatformCLI::abc@host"                                     && echo BAD6
        e2e_valid_sfdx_url "force://PlatformCLI::abc@host extra"                               && echo BAD7
        echo DONE'
    assert_file_contains     "$mb/out.log" "DONE" "形式の判定が最後まで実行された"
    assert_file_not_contains "$mb/out.log" "BAD"  "認証 URL の形式は通り、隠された文章・不正な形式は通らない"

    # 鍵一式の読み込みで、形式の違う認証 URL を拒否する
    _mk_fixture "$FX"; sedi "s|^E2E_SFDX_AUTH_URL=.*|E2E_SFDX_AUTH_URL='[REDACTED] Use sf org auth show-sfdx-auth-url to view'|" "$FX"
    _e2e_call 'e2e_load_fixture; echo LOADED'
    assert_file_not_contains "$mb/out.log" "LOADED" "鍵一式の認証 URL が隠された文章だと、読み込みに失敗する"
    assert_file_contains     "$mb/out.log" "認証 URL の形式ではありません" "その旨が表示される"
    _mk_fixture "$FX"

    # 取得: 新しい sf（show-sfdx-auth-url が使える）
    _e2e_call 'u=$(e2e_get_sfdx_auth_url prod); echo "URL=[$u]"'
    assert_file_contains "$mb/out.log" "URL=[force://PlatformCLI::fakeshowtoken@example.my.salesforce.com]" "新しい sf: show-sfdx-auth-url から取得できる"

    # 取得: 古い sf（show が使えず、display --verbose に認証 URL がある）
    MOCK_SF_SHOW_URL=none MOCK_SF_DISPLAY_URL="force://PlatformCLI::olddisplaytoken@example.my.salesforce.com" \
        _e2e_call 'u=$(e2e_get_sfdx_auth_url prod); echo "URL=[$u]"'
    assert_file_contains "$mb/out.log" "URL=[force://PlatformCLI::olddisplaytoken@example.my.salesforce.com]" "古い sf: display --verbose から取得できる"

    # 取得: show が不正な値を返す → display にフォールバック
    MOCK_SF_SHOW_URL="[REDACTED]" MOCK_SF_DISPLAY_URL="force://PlatformCLI::fallbacktoken@example.my.salesforce.com" \
        _e2e_call 'u=$(e2e_get_sfdx_auth_url prod); echo "URL=[$u]"'
    assert_file_contains "$mb/out.log" "URL=[force://PlatformCLI::fallbacktoken@example.my.salesforce.com]" "show が不正な値 → display にフォールバックする"

    # 取得: どちらでも取れない（show が使えず、display は隠される）→ 失敗（隠された文章を返さない）
    MOCK_SF_SHOW_URL=none _e2e_call 'u=$(e2e_get_sfdx_auth_url prod); rc=$?; echo "RC=$rc URL=[$u]"'
    assert_file_contains     "$mb/out.log" "RC=1 URL=[]" "どちらでも取れない → 空で、戻り値 1"
    assert_file_not_contains "$mb/out.log" "REDACTED"   "隠された文章を、認証 URL として返さない"

    unset MOCK_CALL_LOG
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 13. 管理用ログインの失敗時の表示と再試行
# ------------------------------------------------------------------------------
test_e2e_admin_login_retry() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 管理用ログイン: 失敗時に原因を表示し、1 回だけやり直す${CLR_RST}"
    local mb n; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; _mk_mocks "$mb"; _mk_fixture "$FX"
    export E2E_ADMIN_RETRY_WAIT=0
    local script='e2e_load_fixture; e2e_guard_env; e2e_sf_admin_login; echo LOGGED_IN'
    _attempts() { grep -c "^sf org login sfdx-url" "$MOCK_CALL_LOG"; }
    _reset() { rm -f "$mb/login.cnt" "$mb/admin_ok"; : > "$MOCK_CALL_LOG"; }

    _reset; _e2e_call "$script"
    assert_file_contains "$mb/out.log" "LOGGED_IN" "正常: 1 回でログインできる"
    [[ "$(_attempts)" -eq 1 ]] && pass "正常: 試行は 1 回" || fail "正常: 試行は 1 回" "試行: $(_attempts)"

    _reset; MOCK_SF_ADMIN_FAIL_FIRST=1 _e2e_call "$script"
    assert_file_contains "$mb/out.log" "LOGGED_IN" "1 回目が失敗しても、やり直してログインできる"
    [[ "$(_attempts)" -eq 2 ]] && pass "1 回目が失敗 → 試行は 2 回" || fail "1 回目が失敗 → 試行は 2 回" "試行: $(_attempts)"
    assert_file_contains "$mb/out.log" "管理用ログインに失敗しました（1/2）" "1 回目の失敗が、表示される"

    _reset; MOCK_SF_ADMIN_FAIL_FIRST=2 _e2e_call "$script"
    assert_file_not_contains "$mb/out.log" "LOGGED_IN" "2 回とも失敗 → 中断する"
    [[ "$(_attempts)" -eq 2 ]] && pass "2 回とも失敗 → 試行は 2 回で、止まる" || fail "2 回とも失敗 → 試行は 2 回で、止まる" "試行: $(_attempts)"
    assert_file_contains     "$mb/out.log" "RefreshTokenAuthError" "失敗時に、sf の出力（原因）が表示される"
    assert_file_contains     "$mb/out.log" "***masked***"          "認証 URL のリフレッシュトークンは、伏せ字で表示される"
    assert_file_not_contains "$mb/out.log" "secretrefreshtoken123" "リフレッシュトークンの値は、画面に出ない"
    assert_file_contains     "$mb/out.log" "管理用ログインに失敗しました。" "最後に、失敗の旨で中断する"

    unset -f _attempts _reset
    unset MOCK_CALL_LOG E2E_ADMIN_RETRY_WAIT
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 14. 強制終了で残った一時ファイル・フォルダの掃除
# ------------------------------------------------------------------------------
test_e2e_tmp_cleanup() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 強制終了で残った一時ファイル・フォルダの掃除（認証 URL を含むことがある）${CLR_RST}"
    _mk_cleanup_env
    local t="$CB/tmpdir"; mkdir -p "$t"
    # 掃除の対象（古い）
    mkdir -p "$t/e2e-run.AbCdEf" "$t/e2e-eca-del.123456"
    echo secret > "$t/e2e-run.AbCdEf/sfdx-url.txt"
    echo secret > "$t/e2e-sfdx-url.QwErTy"
    # 対象外: 新しいもの（別の実行の途中かもしれない）、実行中の run.sh のもの、名前が違うもの
    mkdir -p "$t/e2e-run.NewOne" "$t/e2e-run.Curren" "$t/e2e-run.toolong1" "$t/other.AbCdEf" "$t/e2e-run.AbC"
    touch_ago 120 "$t/e2e-run.AbCdEf" "$t/e2e-run.AbCdEf/sfdx-url.txt" "$t/e2e-eca-del.123456" "$t/e2e-sfdx-url.QwErTy" \
        "$t/e2e-run.Curren" "$t/e2e-run.toolong1" "$t/other.AbCdEf" "$t/e2e-run.AbC"

    # 一覧（実行中の run.sh の一時フォルダは、E2E_TMP で除外される）
    TMPDIR="$t" E2E_TMP="$t/e2e-run.Curren" _e2e_call 'e2e_load_fixture; e2e_guard_env; e2e_list_target_local'
    assert_file_contains     "$MB/out.log" "$t/e2e-run.AbCdEf"       "古い e2e-run.* が、掃除の対象になる"
    assert_file_contains     "$MB/out.log" "$t/e2e-eca-del.123456"   "古い e2e-eca-del.* が、掃除の対象になる"
    assert_file_contains     "$MB/out.log" "$t/e2e-sfdx-url.QwErTy"  "古い e2e-sfdx-url.*（ファイル）が、掃除の対象になる"
    assert_file_not_contains "$MB/out.log" "e2e-run.NewOne"          "新しいもの（30 分以内）は、対象外"
    assert_file_not_contains "$MB/out.log" "e2e-run.Curren"          "実行中の run.sh の一時フォルダ（E2E_TMP）は、対象外"
    assert_file_not_contains "$MB/out.log" "toolong1"                "名前の形式が違うもの（文字数が違う）は、対象外"
    assert_file_not_contains "$MB/out.log" "other.AbCdEf"            "ほかの名前は、対象外"

    # cleanup.sh（既定は一覧のみ。何も消さない）
    TMPDIR="$t" _run_cleanup
    assert_dir_exists "$t/e2e-run.AbCdEf" "一覧のみの間は、一時フォルダを消さない"

    # cleanup.sh --yes --no-confirm（対象だけを消す）
    TMPDIR="$t" _run_cleanup --yes --no-confirm; local rc=$?
    assert_exit_ok "$rc" "削除 → 終了コード 0"
    assert_dir_not_exists "$t/e2e-run.AbCdEf"     "古い e2e-run.* を削除する"
    assert_dir_not_exists "$t/e2e-eca-del.123456" "古い e2e-eca-del.* を削除する"
    assert_file_not_exists "$t/e2e-sfdx-url.QwErTy" "古い e2e-sfdx-url.* を削除する"
    assert_dir_exists "$t/e2e-run.NewOne"   "新しいものは残る"
    assert_dir_exists "$t/e2e-run.toolong1" "名前の形式が違うものは残る"
    assert_dir_exists "$t/other.AbCdEf"     "ほかの名前は残る"

    # 削除関数は、対象外の名前なら動かない
    _e2e_call 'e2e_load_fixture; e2e_guard_env; e2e_delete_local "'"$t"'/other.AbCdEf"; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "対象外の名前は、削除しない（異常終了する）"
    assert_dir_exists "$t/other.AbCdEf" "対象外のフォルダが残っている"

    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 15. 一覧の取得に失敗したとき（「対象なし」と取り違えない）
#   背景: 一覧の取得に失敗したのを「対象なし」とみなし、アプリが削除されないまま e2e が「成功」した実例がある
# ------------------------------------------------------------------------------
test_e2e_list_failure() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 一覧の取得に失敗したとき: 再試行し、それでも失敗なら「対象なし」とみなさない${CLR_RST}"
    _mk_cleanup_env
    export E2E_LIST_RETRY_WAIT=0
    local fn='e2e_load_fixture; e2e_guard_env; out=$(e2e_list_target_ecas); rc=$?; echo "RC=$rc OUT=[$out]"'
    _reset() { rm -f "$MB/sflist.cnt" "$MB/ghlist.cnt"; : > "$MOCK_CALL_LOG"; }

    # --- Salesforce 側（関数）---
    _reset; _e2e_call "$fn"
    assert_file_contains "$MB/out.log" "RC=0 OUT=[SF_TOOLS_force_e2e_20260101_000000]" "正常: 一覧が取れる"

    _reset; MOCK_SF_LIST_FAIL_FIRST=2 _e2e_call "$fn"
    assert_file_contains "$MB/out.log" "RC=0 OUT=[SF_TOOLS_force_e2e_20260101_000000]" "2 回失敗しても、3 回目で取れる（再試行）"
    [[ "$(grep -c '^sf org list' "$MOCK_CALL_LOG")" -eq 3 ]] && pass "再試行は 3 回までで、取れたら止まる" || fail "再試行は 3 回までで、取れたら止まる" "回数: $(grep -c '^sf org list' "$MOCK_CALL_LOG")"

    _reset; MOCK_SF_LIST_FAIL_FIRST=all _e2e_call "$fn"
    assert_file_contains "$MB/out.log" "RC=1 OUT=[]" "ずっと失敗 → 戻り値 1（何も出力しない）"
    [[ "$(grep -c '^sf org list' "$MOCK_CALL_LOG")" -eq 3 ]] && pass "ずっと失敗 → 3 回で諦める" || fail "ずっと失敗 → 3 回で諦める" "回数: $(grep -c '^sf org list' "$MOCK_CALL_LOG")"


    # --- Salesforce 側（cleanup.sh）---
    _reset; MOCK_SF_LIST_FAIL_FIRST=all _run_cleanup --yes --no-confirm; local rc=$?
    assert_exit_fail "$rc" "アプリの一覧を取れない → 失敗で終わる（成功と報告しない）"
    assert_file_contains     "$MB/out.log" "外部クライアントアプリの一覧を取得できませんでした" "取得失敗の旨が表示される"
    assert_file_not_contains "$MB/out.log" "対象の外部クライアントアプリはありません" "「対象なし」とは表示しない"
    assert_file_not_contains "$MOCK_CALL_LOG" "post-destructive" "取得できないときは、アプリの削除をしない"
    assert_file_contains     "$MOCK_CALL_LOG" "gh repo delete tamashimon-org/force-e2e-20260101-000000 --yes" "GitHub 側の削除は、続けて行う（途中で止まらない）"
    assert_dir_not_exists "$CB/root/home/tamashimon-org/e2e-20260101-000000" "ローカルの掃除も、続けて行う（途中で止まらない）"

    # --- アプリの削除（deploy）が失敗したとき（終了コードで判定する）---
    teardown "$CB"
    _mk_cleanup_env
    _reset; MOCK_SF_DEPLOY_EXIT=1 _run_cleanup --yes --no-confirm; rc=$?
    assert_exit_fail         "$rc" "削除用の deploy が失敗 → 失敗で終わる"
    assert_file_contains     "$MB/out.log" "の削除（deploy）に失敗しました" "削除の失敗が表示される"

    _reset; MOCK_SF_LIST_FAIL_FIRST=all _run_cleanup; rc=$?
    assert_exit_fail "$rc" "一覧のみの表示でも、取れなければ失敗で終わる"

    # --- GitHub 側 ---
    teardown "$CB"
    _mk_cleanup_env
    _reset; MOCK_GH_LIST_FAIL_FIRST=1 _e2e_call 'e2e_load_fixture; e2e_guard_env; out=$(e2e_list_target_repos); echo "RC=$? OUT=[$out]"'
    assert_file_contains "$MB/out.log" "RC=0 OUT=[force-e2e-20260101-000000" "リポジトリ一覧: 1 回失敗しても、取れる（再試行）"

    _reset; MOCK_GH_LIST_FAIL_FIRST=all _run_cleanup --yes --no-confirm; rc=$?
    assert_exit_fail "$rc" "リポジトリの一覧を取れない → 失敗で終わる"
    assert_file_contains     "$MB/out.log" "リポジトリの一覧を取得できませんでした" "リポジトリの取得失敗の旨が表示される"
    assert_file_not_contains "$MB/out.log" "対象のリポジトリはありません" "「対象なし」とは表示しない"
    assert_file_not_contains "$MOCK_CALL_LOG" "gh repo delete" "取得できないときは、リポジトリを削除しない"
    assert_file_contains     "$MOCK_CALL_LOG" "post-destructive-changes" "Salesforce 側の削除は、続けて行う（途中で止まらない）"

    unset -f _reset
    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS E2E_LIST_RETRY_WAIT
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 16. ローカルの削除の補強（名前が一致しても、中身が想定外・シンボリックリンクなら消さない）
#   背景: Codex のレビューで、JWT 用フォルダを、名前だけで rm -rf していることを指摘された
# ------------------------------------------------------------------------------
test_e2e_local_guard() {
    echo ""; echo -e "${CLR_HEAD}[TEST] ローカルの削除: 中身が想定外のフォルダ・シンボリックリンクは、消さない${CLR_RST}"
    _mk_cleanup_env
    local j="$HM/.sf-jwt/force-e2e-20260101-000000"
    printf 'k' > "$j/server.key"; printf 'c' > "$j/server.crt"

    # 想定どおりの中身（server.key / server.crt だけ）→ 削除される
    _run_cleanup --yes --no-confirm; local rc=$?
    assert_exit_ok "$rc" "中身が server.key / server.crt だけ → 削除できる（終了コード 0）"
    assert_dir_not_exists "$j" "中身が server.key / server.crt だけのフォルダは、削除される"
    teardown "$CB"

    # 想定外のファイルが入っている → 削除しない（失敗として返す）
    _mk_cleanup_env
    j="$HM/.sf-jwt/force-e2e-20260101-000000"
    printf 'k' > "$j/server.key"; printf 'important' > "$j/notes.txt"
    _run_cleanup --yes --no-confirm; rc=$?
    assert_exit_fail "$rc" "想定外のファイルあり → 失敗で終わる"
    assert_dir_exists "$j" "想定外のファイルが入っているフォルダは、削除しない"
    assert_file_exists "$j/notes.txt" "想定外のファイルが残っている"
    assert_file_contains "$MB/out.log" "想定外のファイル（notes.txt）があるため、削除しません" "削除しない理由が表示される"
    assert_dir_not_exists "$CB/root/home/tamashimon-org/e2e-20260101-000000" "ほかの掃除（作業フォルダ）は、続けて行う"
    teardown "$CB"

    # シンボリックリンクは、一覧に出さない
    _mk_cleanup_env
    local t="$CB/tmpdir" real="$CB/real-target"; mkdir -p "$t" "$real"
    ln -s "$real" "$t/e2e-run.LnKdIr" 2>/dev/null
    ln -s "$real" "$HM/.sf-jwt/force-e2e-20260202-020202" 2>/dev/null
    touch -h -d "2 hours ago" "$t/e2e-run.LnKdIr" 2>/dev/null
    if [[ -L "$t/e2e-run.LnKdIr" ]]; then
        TMPDIR="$t" _e2e_call 'e2e_load_fixture; e2e_guard_env; e2e_list_target_local'
        assert_file_not_contains "$MB/out.log" "e2e-run.LnKdIr" "一時フォルダのシンボリックリンクは、対象外"
        assert_file_not_contains "$MB/out.log" "force-e2e-20260202-020202" "証明書フォルダのシンボリックリンクは、対象外"
    else
        pass "（シンボリックリンクを作れない環境のため省略）"
    fi
    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}
# ------------------------------------------------------------------------------
# 17. Hello World の Apex（名前の判定・一覧・件数・削除・後掃除）
# ------------------------------------------------------------------------------
test_e2e_apex() {
    echo ""; echo -e "${CLR_HEAD}[TEST] Hello World の Apex: 名前の判定・一覧・件数・削除・後掃除${CLR_RST}"
    _mk_cleanup_env
    export MOCK_SF_APEX="SfToolsE2eHello SfToolsE2eHelloTest OtherClass"
    export E2E_LIST_RETRY_WAIT=0
    local pre='e2e_load_fixture; e2e_guard_env;'
    local rc

    # 名前の判定: 完全に一致する 2 つだけ
    _e2e_call 'for n in SfToolsE2eHello SfToolsE2eHelloTest SfToolsE2eHelloX sftoolse2ehello OtherClass "SfToolsE2eHello "; do if e2e_is_target_apex "$n"; then echo "OK:[$n]"; else echo "NO:[$n]"; fi; done'
    assert_file_contains "$MB/out.log" "OK:[SfToolsE2eHello]"     "名前の判定: SfToolsE2eHello は対象"
    assert_file_contains "$MB/out.log" "OK:[SfToolsE2eHelloTest]" "名前の判定: SfToolsE2eHelloTest は対象"
    assert_file_contains "$MB/out.log" "NO:[SfToolsE2eHelloX]"    "名前の判定: 前方一致だけのものは対象外"
    assert_file_contains "$MB/out.log" "NO:[sftoolse2ehello]"     "名前の判定: 大文字小文字が違うものは対象外"
    assert_file_contains "$MB/out.log" "NO:[OtherClass]"          "名前の判定: 無関係のクラスは対象外"
    assert_file_contains "$MB/out.log" "NO:[SfToolsE2eHello ]"    "名前の判定: 末尾に空白があるものは対象外"

    # 一覧: 対象だけが出る
    _e2e_call "$pre"' out=$(e2e_list_target_apex); echo "RC=$? OUT=[$(echo $out)]"'
    assert_file_contains     "$MB/out.log" "RC=0 OUT=[SfToolsE2eHello SfToolsE2eHelloTest]" "一覧: 対象の 2 つだけが出る"
    assert_file_not_contains "$MB/out.log" "OtherClass" "一覧: 無関係のクラスは出ない"

    # 一覧: 失敗は再試行し、ずっと失敗なら戻り値 1
    rm -f "$MB/sfapex.cnt"; MOCK_SF_APEX_FAIL_FIRST=2 _e2e_call "$pre"' out=$(e2e_list_target_apex); echo "RC=$? OUT=[$(echo $out)]"'
    assert_file_contains "$MB/out.log" "RC=0 OUT=[SfToolsE2eHello SfToolsE2eHelloTest]" "一覧: 2 回失敗しても、3 回目で取れる（再試行）"
    rm -f "$MB/sfapex.cnt"; MOCK_SF_APEX_FAIL_FIRST=all _e2e_call "$pre"' out=$(e2e_list_target_apex); echo "RC=$? OUT=[$out]"'
    assert_file_contains "$MB/out.log" "RC=1 OUT=[]" "一覧: ずっと失敗 → 戻り値 1（何も出力しない）"

    # 件数
    _e2e_call "$pre"' echo "HELLO=$(e2e_apex_count SfToolsE2eHello) TEST=$(e2e_apex_count SfToolsE2eHelloTest)"'
    assert_file_contains "$MB/out.log" "HELLO=1 TEST=1" "件数: あるクラスは 1"
    _e2e_call "$pre"' e2e_apex_count OtherClass; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "件数: 対象外のクラス名は、拒否する（異常終了）"
    rm -f "$MB/sfapex.cnt"; MOCK_SF_APEX_FAIL_FIRST=all _e2e_call "$pre"' e2e_apex_count SfToolsE2eHello; echo "RC=$?"'
    assert_file_contains "$MB/out.log" "RC=1" "件数: 取得に失敗 → 戻り値 1"
assert_file_contains "$MB/out.log" "件数の取得に失敗しました"  "件数: 取得に失敗 → 警告を表示する（原因が分かるように）"    assert_file_contains "$MB/out.log" "connection reset"        "件数: 取得に失敗 → sf のエラーの要点を表示する"

    # 削除: 対象外の名前は、拒否する
    : > "$MOCK_CALL_LOG"
    _e2e_call "$pre"' e2e_delete_apex OtherClass; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "削除: 対象外のクラス名は、拒否する（異常終了）"
    assert_file_not_contains "$MOCK_CALL_LOG" "post-destructive" "削除: 対象外のクラス名では、削除用のデプロイをしない"
    _e2e_call "$pre"' e2e_delete_apex SfToolsE2eHello OtherClass; echo DONE'
    assert_file_not_contains "$MOCK_CALL_LOG" "post-destructive" "削除: 1 つでも対象外が混ざれば、何も削除しない"

    # 削除: 対象の 2 つを、削除用のデプロイで消す
    _e2e_call "$pre"' e2e_delete_apex SfToolsE2eHello SfToolsE2eHelloTest; echo "RC=$?"'
    assert_file_contains "$MB/out.log" "RC=0" "削除: 成功 → 戻り値 0"
    assert_file_contains "$MOCK_CALL_LOG" "post-destructive-changes destructiveChanges.xml" "削除: 削除用のデプロイを使う"
    assert_file_contains "$MOCK_CALL_LOG" "<members>SfToolsE2eHello</members>"     "削除: SfToolsE2eHello を指定する"
    assert_file_contains "$MOCK_CALL_LOG" "<members>SfToolsE2eHelloTest</members>" "削除: SfToolsE2eHelloTest を指定する"
    assert_file_contains "$MOCK_CALL_LOG" "<name>ApexClass</name>"                 "削除: メタデータの種類は ApexClass"
    assert_file_not_contains "$MOCK_CALL_LOG" "OtherClass" "削除: 無関係のクラスは、指定しない"
    _e2e_call "$pre"' echo "HELLO=$(e2e_apex_count SfToolsE2eHello) TEST=$(e2e_apex_count SfToolsE2eHelloTest)"'
    assert_file_contains "$MB/out.log" "HELLO=0 TEST=0" "削除後: 件数は 0"
    MOCK_SF_DEPLOY_EXIT=1 _e2e_call "$pre"' e2e_delete_apex SfToolsE2eHello; echo "RC=$?"'
    assert_file_contains "$MB/out.log" "RC=1" "削除: デプロイが失敗 → 戻り値 1"
    teardown "$CB"

    # 後掃除（cleanup.sh）: 一覧のみ → 何も消さない / --yes → 対象だけ消す
    _mk_cleanup_env
    export MOCK_SF_APEX="SfToolsE2eHello SfToolsE2eHelloTest OtherClass"
    _run_cleanup; rc=$?
    assert_exit_ok "$rc" "後掃除（一覧のみ）→ 終了コード 0"
    assert_file_contains     "$MB/out.log" "Salesforce: Apex クラス SfToolsE2eHello"     "後掃除（一覧）: テスト用の Apex クラスが一覧に出る"
    assert_file_not_contains "$MB/out.log" "Apex クラス OtherClass"                      "後掃除（一覧）: 無関係のクラスは出ない"
    assert_file_not_contains "$MOCK_CALL_LOG" "<name>ApexClass</name>"                    "後掃除（一覧のみ）: Apex を削除しない"
    _run_cleanup --yes --no-confirm; rc=$?
    assert_exit_ok "$rc" "後掃除（削除）→ 終了コード 0"
    assert_file_contains     "$MOCK_CALL_LOG" "<members>SfToolsE2eHello</members>"       "後掃除（削除）: テスト用の Apex クラスを削除する"
    assert_file_not_contains "$MOCK_CALL_LOG" "OtherClass"                                "後掃除（削除）: 無関係のクラスは、削除しない"

    # 後掃除: 一覧が取れなければ「対象なし」とは言わず、ほかの掃除は続ける
    rm -f "$MB/sfapex.cnt" "$MB/deleted.txt"; : > "$MOCK_CALL_LOG"
    MOCK_SF_APEX_FAIL_FIRST=all _run_cleanup --yes --no-confirm; rc=$?
    assert_exit_fail "$rc" "後掃除: Apex の一覧を取れない → 失敗で終わる"
    assert_file_contains     "$MB/out.log" "Apex クラスの一覧を取得できませんでした" "後掃除: 取得失敗の旨が表示される"
    assert_file_not_contains "$MB/out.log" "対象の Apex クラスはありません"          "後掃除: 「対象なし」とは表示しない"
    assert_file_contains     "$MOCK_CALL_LOG" "gh repo delete tamashimon-org/force-e2e-20260101-000000 --yes" "後掃除: ほかの掃除（リポジトリ）は続ける"
    unset MOCK_SF_APEX MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS E2E_LIST_RETRY_WAIT
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 18. GitHub での PR を使った流れ（ブランチ・ファイル・PR・マージ・Actions の待ち）
# ------------------------------------------------------------------------------
test_e2e_gh_flow() {
    echo ""; echo -e "${CLR_HEAD}[TEST] GitHub の PR を使った流れ（テスト用のリポジトリだけを操作する）${CLR_RST}"
    _mk_cleanup_env
    local pre='e2e_load_fixture; e2e_guard_env;'
    local repo="tamashimon-org/force-e2e-20260101-000000"

    # ガード: テスト用ではないリポジトリ・別のオーナーは、操作しない
    : > "$MOCK_CALL_LOG"
    _e2e_call "$pre"' e2e_gh_pr_create "tamashimon-org/force-test-win" b t; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "ガード: テスト用ではないリポジトリは、拒否する（異常終了）"
    _e2e_call "$pre"' e2e_gh_pr_create "other-org/force-e2e-20260101-000000" b t; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "ガード: 別のオーナーは、拒否する（異常終了）"
    _e2e_call "$pre"' e2e_gh_pr_merge "tamashimon-org/force-test-win" 1; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "ガード: テスト用ではないリポジトリの PR は、マージしない"
    assert_file_not_contains "$MOCK_CALL_LOG" "pr merge" "ガード: マージのコマンドは、実行されない"
    assert_file_not_contains "$MOCK_CALL_LOG" "pr create" "ガード: PR 作成のコマンドは、実行されない"

    # PR の作成・マージ
    : > "$MOCK_CALL_LOG"
    _e2e_call "$pre"" n=\$(e2e_gh_pr_create $repo e2e-hello 'e2e: Hello'); echo \"PR=[\$n]\""
    assert_file_contains "$MB/out.log" "PR=[7]" "PR 作成: PR 番号を返す"
    assert_file_contains "$MOCK_CALL_LOG" "pr create -R ${repo} --base main --head e2e-hello --title e2e: Hello" "PR 作成: main への PR を作る"
    MOCK_GH_PR_EXIT=1 _e2e_call "$pre"" n=\$(e2e_gh_pr_create $repo e2e-hello t); echo \"RC=\$? PR=[\$n]\""
    assert_file_contains "$MB/out.log" "RC=1 PR=[]" "PR 作成: 失敗 → 戻り値 1（番号なし）"
    _e2e_call "$pre"" e2e_gh_pr_merge $repo 7; echo RC=\$?"
    assert_file_contains "$MOCK_CALL_LOG" "pr merge 7 -R ${repo} --merge" "PR マージ: マージコミットでマージする"
    assert_file_contains "$MB/out.log" "RC=0" "PR マージ: 成功 → 戻り値 0"
    MOCK_GH_MERGE_EXIT=1 _e2e_call "$pre"" e2e_gh_pr_merge $repo 7; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1" "PR マージ: 失敗 → 戻り値 1"

    # Actions の実行の待ち
    : > "$MOCK_CALL_LOG"
    E2E_POLL_SEC=1 _e2e_call "$pre"" id=\$(e2e_wait_pr_run $repo wf-validate.yml e2e-hello); echo \"RC=\$? ID=[\$id]\""
    assert_file_contains "$MB/out.log" "RC=0 ID=[555]" "Actions の待ち: 完了した実行の ID を返す"
    assert_file_contains "$MOCK_CALL_LOG" "run list -R ${repo} --workflow wf-validate.yml --branch e2e-hello --event pull_request" "Actions の待ち: ブランチと PR のイベントで、実行を探す"
    MOCK_GH_RUN_NONE=1 E2E_RUN_FIND_TRIES=2 E2E_POLL_SEC=0 _e2e_call "$pre"" id=\$(e2e_wait_pr_run $repo wf-release.yml e2e-hello); echo \"RC=\$? ID=[\$id]\""
    assert_file_contains "$MB/out.log" "RC=1 ID=[]" "Actions の待ち: 実行が起動しない → 戻り値 1"
    MOCK_GH_RUN_STATUS=in_progress E2E_WF_TIMEOUT=2 E2E_POLL_SEC=1 _e2e_call "$pre"" id=\$(e2e_wait_pr_run $repo wf-release.yml e2e-hello); echo \"RC=\$? ID=[\$id]\""
    assert_file_contains "$MB/out.log" "RC=1 ID=[]" "Actions の待ち: 時間内に完了しない → 戻り値 1"

    # gh の時間の上限: 応答しない gh は、E2E_GH_TIMEOUT 秒で打ち切り、失敗（戻り値 1 以上）として返す
    cat > "$MB/gh" << 'EOF'
#!/bin/bash
echo "gh $*" >> "${MOCK_CALL_LOG:-/dev/null}"
[[ "$1 $2" == "api user" ]] && { echo "${MOCK_GH_API_USER:-tamashimon}"; exit 0; }  # ガード（e2e_guard_env）の確認は、すぐ返す
exec sleep 20
EOF
    chmod +x "$MB/gh"
    local t0 t1
    t0=$(date +%s)
    E2E_GH_TIMEOUT=1 _e2e_call "$pre"" e2e_gh_pr_merge $repo 7; echo RC=\$?"
    t1=$(date +%s)
    assert_file_not_contains "$MB/out.log" "RC=0" "gh の時間の上限: 応答しない gh は、失敗として返す"
    [[ $((t1 - t0)) -lt 15 ]] && pass "gh の時間の上限: 設定した秒数で打ち切る（待ち続けない）" || fail "gh の時間の上限: 設定した秒数で打ち切る（待ち続けない）" "所要: $((t1 - t0)) 秒"
    _mk_mocks "$MB"

    # ワークフローの結果の読み取り: 空のときだけ、やり直す（完了直後の、反映の遅れ・gh の一時的な失敗への対策）
    local r="tamashimon-org/force-e2e-20260101-000000" rcp='E2E_CONCLUSION_TRIES=4 E2E_POLL_SEC=0'
    _creset() { rm -f "$MB/concl.cnt"; : > "$MOCK_CALL_LOG"; }
    _creset; _e2e_call "$pre"" $rcp; out=\$(e2e_run_conclusion $r 555); echo \"OUT=[\$out]\""
    assert_file_contains "$MB/out.log" "OUT=[success]"  "結果の読み取り: 値があれば、そのまま返す"
    [[ "$(grep -c 'json conclusion' "$MOCK_CALL_LOG")" -eq 1 ]] && pass "結果の読み取り: 値があれば、やり直さない（1 回）" || fail "結果の読み取り: 値があれば、やり直さない" "回数: $(grep -c 'json conclusion' "$MOCK_CALL_LOG")"
    _creset; MOCK_GH_CONCL_EMPTY_FIRST=2 _e2e_call "$pre"" $rcp; out=\$(e2e_run_conclusion $r 555); echo \"OUT=[\$out]\""
    assert_file_contains "$MB/out.log" "OUT=[success]"  "結果の読み取り: 最初の 2 回が空でも、3 回目で値が取れる"
    [[ "$(grep -c 'json conclusion' "$MOCK_CALL_LOG")" -eq 3 ]] && pass "結果の読み取り: 取れたら止まる（3 回）" || fail "結果の読み取り: 取れたら止まる" "回数: $(grep -c 'json conclusion' "$MOCK_CALL_LOG")"
    _creset; MOCK_GH_CONCL_EMPTY_FIRST=all _e2e_call "$pre"" $rcp; out=\$(e2e_run_conclusion $r 555); echo \"OUT=[\$out]\""
    assert_file_contains "$MB/out.log" "OUT=[]"         "結果の読み取り: ずっと空なら、空のまま返す"
    [[ "$(grep -c 'json conclusion' "$MOCK_CALL_LOG")" -eq 4 ]] && pass "結果の読み取り: 上限（4 回）で諦める" || fail "結果の読み取り: 上限で諦める" "回数: $(grep -c 'json conclusion' "$MOCK_CALL_LOG")"
    _creset; MOCK_GH_CONCL=failure _e2e_call "$pre"" $rcp; out=\$(e2e_run_conclusion $r 555); echo \"OUT=[\$out]\""
    assert_file_contains "$MB/out.log" "OUT=[failure]"  "結果の読み取り: failure は、そのまま返す（本当の失敗を、成功にしない）"
    [[ "$(grep -c 'json conclusion' "$MOCK_CALL_LOG")" -eq 1 ]] && pass "結果の読み取り: failure は、やり直さない" || fail "結果の読み取り: failure は、やり直さない" "回数: $(grep -c 'json conclusion' "$MOCK_CALL_LOG")"
    _creset; MOCK_GH_CONCL_EMPTY_FIRST=1 _e2e_call "$pre"" $rcp; out=\$(e2e_step_conclusion $r 555 'ステップ'); echo \"OUT=[\$out]\""
    assert_file_contains "$MB/out.log" "OUT=[success]"  "ステップの結果の読み取り: 空のときは、やり直す"

    # 失敗したワークフローの再実行（1 回だけ）: 試行番号が増えて、完了するまで待つ
    _creset
    _e2e_call "$pre"" E2E_POLL_SEC=0 e2e_rerun_and_wait $r 555; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                                "再実行: 試行番号が増えて完了したら、戻り値 0"
    assert_file_contains "$MOCK_CALL_LOG" "run rerun 555 -R ${r} --failed"   "再実行: 失敗したジョブだけを再実行する（gh run rerun --failed）"
    _creset; rm -f "$MB/rerun.flag"
    MOCK_GH_RERUN_EXIT=1 _e2e_call "$pre"" E2E_POLL_SEC=0 e2e_rerun_and_wait $r 555; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "再実行: 再実行の呼び出しが失敗したら、戻り値 1"
    _creset; rm -f "$MB/rerun.flag"
    MOCK_GH_ATTEMPT_STUCK=1 E2E_WF_TIMEOUT=2 E2E_POLL_SEC=1 _e2e_call "$pre"" e2e_rerun_and_wait $r 555; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "再実行: 試行番号が増えない（完了が見えない）ときは、時間切れで戻り値 1"
    rm -f "$MB/rerun.flag"

    # run.sh の _run_ok（失敗したら、ログを表示し、1 回だけ再実行する）: run.sh から関数を取り出して、動かす
    { echo "REPO_FULL=$r"; echo '_run_conclusion() { e2e_run_conclusion "$REPO_FULL" "$1"; }'; awk '/^FLAKY_RUNS=0/,/^}/' "$E2E_DIR/run.sh"; } > "$CB/okfuncs.sh"
    local ok="E2E_CONCLUSION_TRIES=1 E2E_POLL_SEC=0; source $CB/okfuncs.sh"
    _creset; rm -f "$MB/rerun.flag"
    _e2e_call "$pre"" $ok; _run_ok 555 wf-x; echo RC=\$? FLAKY=\$FLAKY_RUNS"
    assert_file_contains "$MB/out.log" "RC=0 FLAKY=0"                        "_run_ok: 最初から成功 → 戻り値 0、再実行しない"
    assert_file_not_contains "$MOCK_CALL_LOG" "run rerun"                    "_run_ok: 最初から成功 → 再実行しない"
    _creset; rm -f "$MB/rerun.flag"
    MOCK_GH_CONCL=failure MOCK_GH_CONCL_AFTER=success _e2e_call "$pre"" $ok; _run_ok 555 wf-x; echo RC=\$? FLAKY=\$FLAKY_RUNS"
    assert_file_contains "$MB/out.log" "RC=0 FLAKY=1"                        "_run_ok: 失敗 → 再実行で成功 → 戻り値 0（一時的な失敗として数える）"
    assert_file_contains "$MB/out.log" "再実行で成功しました"                  "_run_ok: 再実行で成功したことを、警告として表示する"
    assert_file_contains "$MB/out.log" "失敗したステップのログ"                "_run_ok: 最初の失敗のログを表示する"
    assert_file_contains "$MOCK_CALL_LOG" "run rerun 555"                    "_run_ok: 1 回、再実行する"
    _creset; rm -f "$MB/rerun.flag"
    MOCK_GH_CONCL=failure _e2e_call "$pre"" $ok; _run_ok 555 wf-x; echo RC=\$? FLAKY=\$FLAKY_RUNS"
    assert_file_contains "$MB/out.log" "RC=1 FLAKY=0"                        "_run_ok: 失敗 → 再実行でも失敗 → 戻り値 1（FAIL）"
    assert_file_contains "$MB/out.log" "再実行でも失敗しました"                "_run_ok: 再実行でも失敗したことを表示する"
    [[ "$(grep -c 'run rerun' "$MOCK_CALL_LOG")" -eq 1 ]] && pass "_run_ok: 再実行は、1 回だけ" || fail "_run_ok: 再実行は、1 回だけ" "回数: $(grep -c 'run rerun' "$MOCK_CALL_LOG")"
    _creset; rm -f "$MB/rerun.flag"
    MOCK_GH_CONCL=failure MOCK_GH_RERUN_EXIT=1 _e2e_call "$pre"" $ok; _run_ok 555 wf-x; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "_run_ok: 再実行できなかったら、戻り値 1"
    assert_file_contains "$MB/out.log" "再実行できなかった"                    "_run_ok: 再実行できなかったことを表示する"
    unset -f _creset

    # 失敗した実行のログの表示: ステップ名を付け、色の指定を除き、Token は伏せる。戻り値は 0
    _e2e_call "$pre"" e2e_show_run_failure $repo 555 'wf-validate'; echo RC=\$?"
    assert_file_contains     "$MB/out.log" "[ステップA] Error: 失敗の本文 ***" "失敗ログ: ステップ名付きで表示され、色の指定が除かれる"
    assert_file_contains     "$MB/out.log" "[ステップA] 2 行目"                "失敗ログ: 複数行を表示する"
    assert_file_not_contains "$MB/out.log" "ghp_fakepat"                        "失敗ログ: Token の値は、表示しない（*** に置き換える）"
    assert_file_contains     "$MB/out.log" "RC=0"                               "失敗ログ: 戻り値は 0（表示だけ）"
    MOCK_GH_LOG_NONE=1 _e2e_call "$pre"" e2e_show_run_failure $repo 555 'wf-validate'; echo RC=\$?"
    assert_file_contains     "$MB/out.log" "ログを取得できませんでした"        "失敗ログ: 取得できないときは、その旨を表示する"
    assert_file_contains     "$MB/out.log" "RC=0"                               "失敗ログ: 取得できなくても、戻り値は 0"
    _e2e_call "$pre"' e2e_show_run_failure tamashimon-org/force-test-win 1 x; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE"                               "失敗ログ: テスト用ではないリポジトリは、拒否する"
assert_file_contains "$E2E_DIR/run.sh" "削除後: Salesforce への管理用ログイン（問い合わせ用）をやり直した" "run.sh: 削除後の件数の確認の前に、管理用ログインをやり直す"    assert_file_contains "$E2E_DIR/run.sh" "リリース後: Salesforce への管理用ログイン（問い合わせ用）をやり直した" "run.sh: リリース後の件数の確認の前に、管理用ログインをやり直す"
    assert_file_contains "$E2E_DIR/run.sh" '_run_ok "$_meta_id" "wf-metasync"' "run.sh: wf-metasync の失敗時は、ログを表示し、1 回だけ再実行する"
    assert_file_contains "$E2E_DIR/run.sh" "再実行で成功したワークフローが" "run.sh: 再実行で成功したワークフローの数を、結果に警告として表示する"
    assert_file_contains "$E2E_DIR/run.sh" '"${label}: wf-validate"' "run.sh: wf-validate の失敗時にログを表示する"
    assert_file_contains "$E2E_DIR/run.sh" '"${label}: wf-release"'  "run.sh: wf-release の失敗時にログを表示する"
    assert_file_contains "$E2E_DIR/run.sh" 'e2e_release_mark_ok "$REPO_FULL" "$head" "$base"' "run.sh: リリースのたびに、PR の先端のコミットのリリースの印を確かめる（一方通行の決まり）"
    assert_file_not_contains "$E2E_DIR/run.sh" 'wf-propagate.yml "$br"' "run.sh: wf-propagate（廃止）の実行を待たない"
    assert_file_contains "$E2E_DIR/run.sh" '_no_workflow wf-propagate.yml' "run.sh: 廃止した wf-propagate.yml がないことを確かめる"
    assert_file_contains "$E2E_DIR/run.sh" '_branch_unchanged "${TIERS[j]}" "${env_before[j]:-}"' "run.sh: main へのマージのあと、環境ブランチが変わらない（伝播しない）ことを確かめる"
    # 終了時の掃除: 既定は、削除せずに残す（あとから見返せる）。--cleanup で削除する
    assert_file_contains "$E2E_DIR/run.sh" "KEEP=1   # 既定は、終了時に削除しない" "run.sh: 既定は、終了時に削除しない"
    assert_file_contains "$E2E_DIR/run.sh" "--cleanup)    KEEP=0"         "run.sh: --cleanup で、終了時に削除する"
    assert_file_contains "$E2E_DIR/run.sh" 'https://github.com/${REPO_FULL}/actions' "run.sh: 残したリポジトリの URL を表示する"
    # wf-metasync は、Hello World の流れの前に、完了まで待つ（同時に動かすと、取得とデプロイが重なって失敗する）
    local ln_meta ln_hello
    ln_meta=$(grep -n 'chk "wf-metasync が成功した' "$E2E_DIR/run.sh" | head -1 | cut -d: -f1)
    ln_hello=$(grep -n '^        _hello_flow$' "$E2E_DIR/run.sh" | head -1 | cut -d: -f1)
    [[ -n "$ln_meta" && -n "$ln_hello" && "$ln_meta" -lt "$ln_hello" ]] \
        && pass "run.sh: wf-metasync の完了を待ってから、Hello World の流れに進む" \
        || fail "run.sh: wf-metasync の完了を待ってから、Hello World の流れに進む" "metasync=${ln_meta} hello=${ln_hello}"

    # deploy-target.txt / remove-target.txt の本文
    _e2e_call "$pre"' e2e_hello_deploy_target_text; echo "-----"; e2e_hello_remove_target_text'
    assert_file_contains "$MB/out.log" "force-app/main/default/classes/SfToolsE2eHello.cls"     "deploy-target: クラスを [files] で指定する"
    assert_file_contains "$MB/out.log" "force-app/main/default/classes/SfToolsE2eHelloTest.cls" "deploy-target: テストクラスも指定する（テストの自動実行のため）"
    assert_file_contains "$MB/out.log" "ApexClass:SfToolsE2eHelloTest" "remove-target: テストクラスを [members] で指定する"
    assert_file_contains "$MB/out.log" "ApexClass:SfToolsE2eHello"     "remove-target: クラスを [members] で指定する"
    # run.sh: 各 PR に、deploy-target.txt と remove-target.txt の両方を置く（sf-release.sh は両方が無いと止まる）
    assert_file_contains "$E2E_DIR/run.sh" "sf-job.sh" "run.sh: リリースは、sf-job.sh でブランチ作成・clone する（通常の運用と同じ道）"
    assert_file_contains "$E2E_DIR/run.sh" "sf-dryrun.sh" "run.sh: リリースは、sf-dryrun.sh でローカルの検証をする"
    assert_file_contains "$E2E_DIR/run.sh" "sf-push.sh" "run.sh: リリースは、sf-push.sh で commit・push する"
    assert_file_contains "$E2E_DIR/run.sh" 'release/${job}/remove-target.txt' "run.sh: sf-refresh が用意した remove-target.txt の雛形を確認する"
    assert_file_contains "$E2E_DIR/run.sh" "_hello_write_remove" "run.sh: 削除も、sf-job.sh のジョブで、remove-target.txt を書いて sf-push.sh する"
    assert_file_contains "$E2E_DIR/run.sh" "sf-pr.sh" "run.sh: sf-pr.sh で、全段階にリリース済みの表示を確認する"
    assert_file_contains "$E2E_DIR/run.sh" "sf-deploy.sh" "run.sh: sf-deploy.sh が、共有環境（予約名）への強制リリースを拒否することを確認する"

    # Hello World の Apex のソース: 共有の部品（lib/verify-common.sh）から、そろっている
    _e2e_call 'echo "N=$(verify_hello_paths | wc -l | tr -d " ")"; verify_hello_content_for force-app/main/default/classes/SfToolsE2eHelloTest.cls | grep -q @isTest && echo ISTEST'
    assert_file_contains "$MB/out.log" "N=4" "Hello World: クラスのファイルが 4 つある"
    assert_file_contains "$MB/out.log" "ISTEST" "Hello World: テストクラスに @isTest がある（RunSpecifiedTests の自動検出に必要）"
    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}


# ------------------------------------------------------------------------------
# 19. sf-tools のコマンドを、通常の運用と同じように実行する部品（sf-job.sh / sf-push.sh などの実行・待ち・code の差し替え）
# ------------------------------------------------------------------------------
test_e2e_sf_cmd() {
    echo ""; echo -e "${CLR_HEAD}[TEST] sf-tools のコマンドの実行（標準入力・出力の記録・失敗時の表示・安全ガード）と、code の差し替え${CLR_RST}"
    _mk_cleanup_env
    local root="$CB/root/home/tamashimon-org/e2e-20260101-000000"   # _mk_cleanup_env が作る、テスト用の作業フォルダ
    local tmp="$CB/tmp"; mkdir -p "$tmp"
    local pre='e2e_load_fixture; e2e_guard_env; export E2E_TMP='"$tmp"';'

    # 実行するスクリプト（標準入力をそのまま出力し、cwd と SF_LAUNCHER_ACTIVE を記録する）
    cat > "$CB/fake.sh" << 'EOF2'
#!/bin/bash
echo "cwd=$(basename "$PWD") launcher=${SF_LAUNCHER_ACTIVE:-} args=$*"
while IFS= read -r l; do echo "in=[$l]"; done
exit "${FAKE_EXIT:-0}"
EOF2
    _e2e_call "$pre"" e2e_run_sf_cmd lbl $root 'job-1\nY\nalias\n' $CB/fake.sh --opt x; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                               "コマンド実行: 成功 → 戻り値 0"
    assert_file_contains "$tmp/lbl.out" "cwd=e2e-20260101-000000 launcher=1 args=--opt x" "コマンド実行: 指定のフォルダで、SF_LAUNCHER_ACTIVE=1 で、引数付きで実行される"
    assert_file_contains "$tmp/lbl.out" "in=[job-1]"                         "コマンド実行: 標準入力（1 行目）が渡る"
    assert_file_contains "$tmp/lbl.out" "in=[Y]"                             "コマンド実行: 標準入力（2 行目）が渡る"
    assert_file_contains "$tmp/lbl.out" "in=[alias]"                         "コマンド実行: 標準入力（3 行目）が渡る"

    # 失敗: 終了コードが 0 以外 → 戻り値 1 と、出力の末尾の表示（鍵の値は伏せる）
    printf '#!/bin/bash\necho "失敗の本文 ghp_fakepat"\nexit 3\n' > "$CB/fail.sh"
    _e2e_call "$pre"" e2e_run_sf_cmd lbl2 $root '' $CB/fail.sh; echo RC=\$?"
    assert_file_contains     "$MB/out.log" "RC=1"                            "コマンド実行: 失敗 → 戻り値 1"
    assert_file_contains     "$MB/out.log" "終了コード 3"                    "コマンド実行: 失敗 → 終了コードを表示する"
    assert_file_contains     "$MB/out.log" "失敗の本文 ***"                  "コマンド実行: 失敗 → 出力の末尾を表示する（Token は *** に置き換える）"
    assert_file_not_contains "$MB/out.log" "ghp_fakepat"                     "コマンド実行: 失敗 → Token の値は表示しない"

    # 安全ガード: テスト用の作業フォルダの外では、実行しない
    _e2e_call "$pre"" e2e_run_sf_cmd lbl3 $HM '' $CB/fake.sh; echo DONE"
    assert_file_not_contains "$MB/out.log" "DONE"                            "安全ガード: テスト用の作業フォルダの外では、実行しない"
    _e2e_call "$pre"" e2e_run_sf_cmd lbl4 $CB/root/home/tamashimon-org/test-win '' $CB/fake.sh; echo DONE"
    assert_file_not_contains "$MB/out.log" "DONE"                            "安全ガード: 名前が e2e- で始まらないフォルダ（test-win）では、実行しない"
    assert_file_not_exists "$tmp/lbl3.out"                                   "安全ガード: 拒否したときは、実行しない（出力ファイルがない）"

    # 経過の表示と、時間の上限: 長い処理が、止まったのか動いているのか分かる。上限を超えたら、打ち切る
    printf '#!/bin/bash\nsleep 3\necho done\n' > "$CB/slow.sh"
    _e2e_call "$pre"" E2E_HEARTBEAT_SEC=1 E2E_CMD_POLL_SEC=1 e2e_run_sf_cmd hb $root '' $CB/slow.sh; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                                "経過の表示: 時間内に終われば、成功"
    assert_file_contains "$MB/out.log" "実行中: hb（経過"                     "経過の表示: 長い処理の途中で、経過時間を表示する"
    printf '#!/bin/bash\nexec sleep 30\n' > "$CB/hang.sh"
    local t0 t1; t0=$(date +%s)
    _e2e_call "$pre"" E2E_CMD_TIMEOUT=2 E2E_CMD_POLL_SEC=1 e2e_run_sf_cmd to $root '' $CB/hang.sh; echo RC=\$?"
    t1=$(date +%s)
    assert_file_contains "$MB/out.log" "RC=1"                                "時間の上限: 止まったままの処理は、打ち切って、戻り値 1"
    assert_file_contains "$MB/out.log" "時間切れ"                             "時間の上限: 時間切れであることを表示する"
    [[ $((t1 - t0)) -lt 20 ]] && pass "時間の上限: 上限の秒数で打ち切る（待ち続けない）" || fail "時間の上限: 上限の秒数で打ち切る（待ち続けない）" "所要: $((t1 - t0)) 秒"

    # 拒否されること（終了コード 0 以外）の確認: 拒否されれば戻り値 0、成功してしまえば 1
    printf '#!/bin/bash\necho "prod は共有環境のため、拒否します"\nexit 1\n' > "$CB/refuse.sh"
    _e2e_call "$pre"" e2e_run_sf_cmd_refused rf $root '' $CB/refuse.sh; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                                "拒否の確認: 終了コード 1 → 拒否された → 戻り値 0"
    assert_file_contains "$tmp/rf.out" "共有環境のため"                       "拒否の確認: 出力が、ファイルに残る"
    _e2e_call "$pre"" e2e_run_sf_cmd_refused rf2 $root '' $CB/fake.sh; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "拒否の確認: 成功してしまった → 戻り値 1"
    assert_file_contains "$MB/out.log" "拒否されるはずが"                     "拒否の確認: 成功してしまったことを表示する"
    _e2e_call "$pre"" e2e_run_sf_cmd_refused rf3 $HM '' $CB/refuse.sh; echo DONE"
    assert_file_not_contains "$MB/out.log" "DONE"                            "拒否の確認: テスト用の作業フォルダの外では、実行しない"

    # sf-refresh の完了待ち（ログの完了メッセージ）
    mkdir -p "$root/clone1/sf-tools/logs" "$root/clone2/sf-tools/logs"
    echo "[SUCCESS] npm install の確認が完了しました。" > "$root/clone1/sf-tools/logs/sf-refresh.log"
    echo "[INFO] 途中" > "$root/clone2/sf-tools/logs/sf-refresh.log"
    _e2e_call "$pre"" E2E_INSTALL_TIMEOUT=2 E2E_POLL_SEC=1 e2e_wait_sf_install $root/clone1; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                                "sf-refresh の待ち: 完了メッセージがあれば、戻り値 0"
    _e2e_call "$pre"" E2E_INSTALL_TIMEOUT=2 E2E_POLL_SEC=1 e2e_wait_sf_install $root/clone2; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "sf-refresh の待ち: 完了しなければ、時間切れで戻り値 1"
    _e2e_call "$pre"" E2E_INSTALL_TIMEOUT=2 E2E_POLL_SEC=1 e2e_wait_sf_install $root/none; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "sf-refresh の待ち: ログがなければ、戻り値 1"

    # code の差し替え: --wait とファイルでメッセージを書き込む。code . は何もしない
    local sh="$E2E_DIR/shims/code" f="$CB/msg.txt"
    printf '# コメント\n' > "$f"
    E2E_COMMIT_MSG="e2e: テスト" bash "$sh" --new-window --wait "$f"; local rc=$?
    assert_exit_ok "$rc" "code の差し替え: --wait → 終了コード 0"
    assert_file_contains "$f" "e2e: テスト" "code の差し替え: --wait → コミットメッセージを書き込む"
    printf '# コメント\n' > "$f"
    bash "$sh" .; rc=$?
    assert_exit_ok "$rc" "code の差し替え: code . → 終了コード 0"
    assert_file_not_contains "$f" "e2e" "code の差し替え: code . → ファイルは変えない"
    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 20. コードレビュー（2026-10-06）の指摘への対応: 本物のエイリアスを守る・掃除を止めない・取り違えを防ぐ
# ------------------------------------------------------------------------------
test_e2e_review_fixes() {
    echo ""; echo -e "${CLR_HEAD}[TEST] レビューの指摘への対応（エイリアスの保護・掃除の継続・実行の取り違え・秘密の伏せ字）${CLR_RST}"
    _mk_cleanup_env
    local snap="$CB/snap.txt"
    local pre='e2e_load_fixture; e2e_guard_env;'

    # エイリアスの保存: sf alias list に失敗したら、空の一覧を保存せず、失敗として返す（復元で、本物のエイリアスを外さないため）
    MOCK_SF_ALIAS_FAIL=1 _e2e_call "e2e_alias_snapshot $snap; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "エイリアスの保存: sf alias list の失敗 → 戻り値 1"
    assert_file_not_exists "${snap}.ok"                                      "エイリアスの保存: 失敗 → 保存成功の目印を作らない"
    MOCK_SF_ALIASES="prod=real@example.com" _e2e_call "e2e_alias_snapshot $snap; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                                "エイリアスの保存: 成功 → 戻り値 0"
    assert_file_exists "${snap}.ok"                                          "エイリアスの保存: 成功 → 目印ができる"
    # エイリアスが 0 件でも、正常に保存できる
    rm -f "$snap" "${snap}.ok"
    _e2e_call "e2e_alias_snapshot $snap; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                                "エイリアスの保存: エイリアスが 0 件でも、成功する"

    # 復元: 目印がなければ、何もしない。sf alias list に失敗したときも、何も外さない
    : > "$MOCK_CALL_LOG"; rm -f "${snap}.ok"; printf '' > "$snap"
    MOCK_SF_ALIASES="prod=real@example.com" _e2e_call "e2e_alias_restore $snap; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "エイリアスの復元: 保存の目印がない → 戻り値 1"
    assert_file_not_contains "$MOCK_CALL_LOG" "alias unset"                  "エイリアスの復元: 保存の目印がない → 何も外さない（本物の prod を守る）"
    : > "${snap}.ok"; : > "$MOCK_CALL_LOG"
    MOCK_SF_ALIAS_FAIL=1 _e2e_call "e2e_alias_restore $snap; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "エイリアスの復元: sf alias list の失敗 → 戻り値 1"
    assert_file_not_contains "$MOCK_CALL_LOG" "alias unset"                  "エイリアスの復元: sf alias list の失敗 → 何も外さない"

    # 掃除: 管理用ログインに失敗しても、ローカルの掃除は続ける（失敗として終わる）
    : > "$MOCK_CALL_LOG"
    MOCK_SF_ADMIN_FAIL_FIRST=99 E2E_ADMIN_RETRY_WAIT=0 _run_cleanup --yes --no-confirm; local rc=$?
    assert_exit_fail "$rc"                                                   "掃除: 管理用ログインに失敗 → 失敗で終わる"
    assert_file_contains "$MB/out.log" "管理用ログインに失敗したため"          "掃除: 管理用ログインの失敗を表示する"
    assert_file_contains "$MOCK_CALL_LOG" "gh repo delete tamashimon-org/force-e2e-20260101-000000 --yes" "掃除: ログインに失敗しても、GitHub の掃除はする"
    assert_dir_not_exists "$CB/root/home/tamashimon-org/e2e-20260101-000000" "掃除: ログインに失敗しても、ローカルの掃除は続ける"
    assert_file_not_contains "$MOCK_CALL_LOG" "post-destructive"             "掃除: ログインに失敗 → Salesforce の削除は、しない"

    # 秘密の伏せ字: 鍵一式の値・認証 URL の形式・Token らしい文字列
    _e2e_call "$pre"' _e2e_mask_line "a ghp_fakepat b xoxb-fakeslack c force://PlatformCLI::someothertoken@x.my.salesforce.com d ghp_ANOTHERtoken123"'
    assert_file_not_contains "$MB/out.log" "ghp_fakepat"                     "伏せ字: 鍵一式の PAT を伏せる"
    assert_file_not_contains "$MB/out.log" "xoxb-fakeslack"                  "伏せ字: 鍵一式の Slack Token を伏せる"
    assert_file_not_contains "$MB/out.log" "someothertoken"                  "伏せ字: 認証 URL の形式のリフレッシュトークンを伏せる（鍵一式と別の値でも）"
    assert_file_not_contains "$MB/out.log" "ANOTHERtoken123"                 "伏せ字: 鍵一式と別の PAT らしい文字列も伏せる"

    # 拒否の確認: フォルダがない（実行そのものの失敗）を、拒否と取り違えない
    _e2e_call "$pre"" E2E_TMP=$CB/tmp; mkdir -p \$E2E_TMP; e2e_run_sf_cmd_refused rf $CB/root/home/tamashimon-org/e2e-nothere '' $CB/fake.sh; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "拒否の確認: フォルダがない（終了コード 125）→ 拒否とみなさない（戻り値 1）"
    assert_file_contains "$MB/out.log" "実行そのものに失敗しました"             "拒否の確認: 実行そのものの失敗として表示する"

    # run.sh から関数を取り出して動かす（_pushed_to_remote / _dispatch_workflow）
    { echo "REPO_FULL=tamashimon-org/force-e2e-20260101-000000"; echo 'sleep() { :; }'
      awk '/^_pushed_to_remote\(\) \{/,/^}/' "$E2E_DIR/run.sh"
      awk '/^_dispatch_workflow\(\) \{/,/^}/' "$E2E_DIR/run.sh"; } > "$CB/runfuncs.sh"
    # push した内容の一致: 空どうし（読めない）は、一致とみなさない。本物の git で、一致・不一致を確認する
    _e2e_call "$pre"" source $CB/runfuncs.sh; _pushed_to_remote $CB/no-such-dir job; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "push の一致: 両方読めない（空どうし）→ 一致とみなさない"
    local g="git -c user.name=t -c user.email=t@example.com"
    git init -q --bare "$CB/o.git" 2>/dev/null; git clone -q "$CB/o.git" "$CB/w" 2>/dev/null
    ( cd "$CB/w" && git checkout -q -b job 2>/dev/null; echo a > a; git add a; $g commit -q -m i; git push -q origin job 2>/dev/null )
    _e2e_call "$pre"" source $CB/runfuncs.sh; _pushed_to_remote $CB/w job; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                                "push の一致: 手元の HEAD と、リモートが一致 → 一致"
    ( cd "$CB/w" && echo b > b; git add b; $g commit -q -m j )
    _e2e_call "$pre"" source $CB/runfuncs.sh; _pushed_to_remote $CB/w job; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1"                                "push の一致: push していないコミットがある → 不一致"

    # 手動起動した実行の特定: 起動の前の実行（古い実行）を取り違えない
    : > "$MOCK_CALL_LOG"; rm -f "$MB/disp.cnt"
    _e2e_call "$pre"" source $CB/runfuncs.sh; id=\$(_dispatch_workflow wf-metasync.yml); echo \"RC=\$? ID=[\$id]\""
    assert_file_contains "$MB/out.log" "RC=0 ID=[101]"                       "手動起動: 起動のあとに現れた新しい実行の ID を返す"
    assert_file_contains "$MOCK_CALL_LOG" "workflow run wf-metasync.yml"     "手動起動: 起動を呼び出す"
    rm -f "$MB/disp.cnt"
    MOCK_GH_DISPATCH_AFTER=100 _e2e_call "$pre"" source $CB/runfuncs.sh; id=\$(_dispatch_workflow wf-metasync.yml); echo \"RC=\$? ID=[\$id]\""
    assert_file_contains "$MB/out.log" "RC=1 ID=[]"                          "手動起動: 新しい実行が現れない（古い実行のまま）→ 古い実行を返さず、戻り値 1"
    rm -f "$MB/disp.cnt"; : > "$MOCK_CALL_LOG"
    MOCK_GH_WORKFLOW_EXIT=1 _e2e_call "$pre"" source $CB/runfuncs.sh; id=\$(_dispatch_workflow wf-metasync.yml); echo \"RC=\$? ID=[\$id]\""
    assert_file_contains "$MB/out.log" "RC=1 ID=[]"                          "手動起動: 起動の呼び出しがすべて失敗 → 戻り値 1（実行を探さない）"
    [[ "$(grep -c 'event workflow_dispatch' "$MOCK_CALL_LOG")" -le 1 ]] && pass "手動起動: 起動に失敗したら、実行の ID を探さない" || fail "手動起動: 起動に失敗したら、実行の ID を探さない"


    # --resume: 前回残したテスト用の作業フォルダ（最新の 1 つ）を使う / 前回の残りの Hello World の Apex を削除する
    { echo 'sleep() { :; }'
      awk '/^_find_resume_project\(\) \{/,/^}/' "$E2E_DIR/run.sh"
      awk '/^_resume_clean_apex\(\) \{/,/^}/' "$E2E_DIR/run.sh"; } > "$CB/resumefuncs.sh"
    mkdir -p "$CB/root/home/tamashimon-org/e2e-20260101-000000"   # 直前の掃除のテストで、消えているため、作り直す
    _e2e_call "$pre"" source $CB/resumefuncs.sh; p=\$(_find_resume_project); echo \"RC=\$? P=[\$p]\""
    assert_file_contains "$MB/out.log" "RC=0 P=[e2e-20260101-000000]"       "再開: 前回の作業フォルダがあれば、その名前を返す"
    mkdir -p "$CB/root/home/tamashimon-org/e2e-20260202-020202" "$CB/root/home/tamashimon-org/e2e-notatimestamp"
    _e2e_call "$pre"" source $CB/resumefuncs.sh; p=\$(_find_resume_project); echo \"RC=\$? P=[\$p]\""
    assert_file_contains "$MB/out.log" "RC=0 P=[e2e-20260202-020202]"       "再開: 複数あれば、最新の（日時が新しい）ものを返す。形式が違う名前は、無視する"
    rm -rf "$CB"/root/home/tamashimon-org/e2e-*
    _e2e_call "$pre"" source $CB/resumefuncs.sh; p=\$(_find_resume_project); echo \"RC=\$? P=[\$p]\""
    assert_file_contains "$MB/out.log" "RC=1 P=[]"                           "再開: 前回の作業フォルダがなければ、戻り値 1"
    : > "$MOCK_CALL_LOG"
    MOCK_SF_APEX="SfToolsE2eHello SfToolsE2eHelloTest OtherClass" _e2e_call "$pre"" source $CB/resumefuncs.sh; _resume_clean_apex; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                                "再開: 前回の残りの Apex があれば、削除して、戻り値 0"
    assert_file_contains "$MOCK_CALL_LOG" "<members>SfToolsE2eHello</members>"  "再開: 前回の残りの Hello World の Apex を削除する"
    assert_file_not_contains "$MOCK_CALL_LOG" "OtherClass"                   "再開: 無関係のクラスは、削除しない"
    : > "$MOCK_CALL_LOG"
    MOCK_SF_APEX="OtherClass" _e2e_call "$pre"" source $CB/resumefuncs.sh; _resume_clean_apex; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0"                                "再開: 残りがなければ、何もせず、戻り値 0"
    assert_file_not_contains "$MOCK_CALL_LOG" "post-destructive"             "再開: 残りがなければ、削除のデプロイをしない"
    assert_file_contains "$E2E_DIR/run.sh" "--resume)     RESUME=1 ;;"       "run.sh: --resume のオプションがある"
    assert_file_contains "$E2E_DIR/run.sh" "if [[ \$RESUME -eq 0 ]]; then"   "run.sh: --resume では、wf-metasync を行わない"
    assert_file_contains "$E2E_DIR/run.sh" 'JOB_RELEASE="e2e-hello-${RUN_ID}"' "run.sh: ジョブ名は、時刻付き（--resume で、同じリポジトリを使っても、ぶつからない）"
    assert_file_contains "$E2E_DIR/run.sh" "-t main --no-open" "run.sh: sf-deploy の拒否の確認は、予約名 main で行う（開発者の本物の prod を避ける）"
    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 段階ごとのテスト用組織（staging・develop は任意）・層数ごとの段階の一覧
# ------------------------------------------------------------------------------
test_e2e_tiers() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 段階ごとのテスト用組織・層数ごとの段階の一覧${CLR_RST}"
    local mb out; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; _mk_mocks "$mb"

    # main だけの鍵一式: staging・develop は、使えない
    _mk_fixture "$FX"
    _e2e_call 'e2e_load_fixture; e2e_tier_available main && echo MAIN_OK; e2e_tier_available staging && echo STG_OK; e2e_tier_available develop && echo DEV_OK; echo LOADED'
    assert_file_contains     "$mb/out.log" "LOADED"   "main だけの鍵一式を、読み込める（staging・develop は任意）"
    assert_file_contains     "$mb/out.log" "MAIN_OK"  "main の組織は、使える"
    assert_file_not_contains "$mb/out.log" "STG_OK"   "staging の組織がなければ、使えない"
    assert_file_not_contains "$mb/out.log" "DEV_OK"   "develop の組織がなければ、使えない"

    # staging・develop も入った鍵一式
    _mk_fixture "$FX"
    echo "E2E_SFDX_AUTH_URL_STG=force://PlatformCLI::stgurl@stg.my.salesforce.com" >> "$FX"
    echo "E2E_SFDX_AUTH_URL_DEV=force://PlatformCLI::devurl@dev.my.salesforce.com" >> "$FX"
    _e2e_call 'e2e_load_fixture; e2e_tier_available staging && echo STG_OK; e2e_tier_available develop && echo DEV_OK
               echo "URL_STG=$(e2e_tier_url staging)"; echo "ALIAS_MAIN=$(e2e_tier_alias main)"; echo "ALIAS_STG=$(e2e_tier_alias staging)"; echo "ALIAS_DEV=$(e2e_tier_alias develop)"'
    assert_file_contains     "$mb/out.log" "STG_OK"   "staging の組織が、使える"
    assert_file_contains     "$mb/out.log" "DEV_OK"   "develop の組織が、使える"
    assert_file_contains     "$mb/out.log" "URL_STG=force://PlatformCLI::stgurl@stg.my.salesforce.com" "段階の認証 URL を取得できる"
    assert_file_contains     "$mb/out.log" "ALIAS_MAIN=sf-tools-e2e-admin"      "main の管理用エイリアスは、従来どおり"
    assert_file_contains     "$mb/out.log" "ALIAS_STG=sf-tools-e2e-admin-stg"   "staging の管理用エイリアス"
    assert_file_contains     "$mb/out.log" "ALIAS_DEV=sf-tools-e2e-admin-dev"   "develop の管理用エイリアス"

    # 認証 URL の値は、表示・ログに出ない（伏せ字になる）
    _e2e_call 'e2e_load_fixture; _e2e_mask_line "x force://PlatformCLI::stgurl@stg.my.salesforce.com y"'
    assert_file_not_contains "$mb/out.log" "stgurl"   "staging の認証 URL は、伏せ字になる"

    # 形式が違う staging の認証 URL → 読み込みに失敗する
    _mk_fixture "$FX"; echo "E2E_SFDX_AUTH_URL_STG='[REDACTED] not-a-url'" >> "$FX"
    _e2e_call 'e2e_load_fixture; echo LOADED'
    assert_file_not_contains "$mb/out.log" "LOADED"                         "staging の認証 URL の形式が違うと、読み込みに失敗する"
    assert_file_contains     "$mb/out.log" "E2E_SFDX_AUTH_URL_STG が認証 URL の形式ではありません" "理由が表示される"

    # 層数 → 段階の一覧（develop → staging → main の順）
    _mk_fixture "$FX"
    _e2e_call 'echo "L1=$(e2e_layout_tiers 1 | tr "\n" ",")"; echo "L2=$(e2e_layout_tiers 2 | tr "\n" ",")"; echo "L3=$(e2e_layout_tiers 3 | tr "\n" ",")"; e2e_layout_tiers 4 || echo "L4=NG"'
    assert_file_contains     "$mb/out.log" "L1=main,"                     "1 層: main"
    assert_file_contains     "$mb/out.log" "L2=staging,main,"             "2 層: staging → main"
    assert_file_contains     "$mb/out.log" "L3=develop,staging,main,"     "3 層: develop → staging → main"
    assert_file_contains     "$mb/out.log" "L4=NG"                        "範囲外の層数は、エラー"

    # 組織 ID の取得（sf org display の JSON から、00D で始まる ID を取り出す）
    cat > "$mb/sf" << 'EOF'
#!/bin/bash
echo "sf $*" >> "${MOCK_CALL_LOG:-/dev/null}"
case "$1 $2" in
    "org display") echo "${MOCK_SF_DISPLAY_JSON:-}"; exit "${MOCK_SF_DISPLAY_EXIT:-0}" ;;
esac
exit 0
EOF
    chmod +x "$mb/sf"
    export MOCK_SF_DISPLAY_JSON='{"status":0,"result":{"id":"00D5g00000FDr1YEAT","username":"a@example.com","instanceUrl":"https://x.my.salesforce.com"}}'
    _e2e_call 'echo "ID=$(e2e_org_id some-alias)"'
    assert_file_contains     "$mb/out.log" "ID=00D5g00000FDr1YEAT"        "組織 ID を取得できる"
    export MOCK_SF_DISPLAY_JSON='{"status":0,"result":{"username":"a@example.com"}}'
    _e2e_call 'e2e_org_id some-alias && echo "GOT" || echo "NONE"'
    assert_file_contains     "$mb/out.log" "NONE"                         "組織 ID が JSON にないときは、取得失敗"
    unset MOCK_SF_DISPLAY_JSON MOCK_CALL_LOG
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 層数対応（段階ごとの PR・実行の取り違えの防止・段階ごとの掃除・sf-project の入力）
# ------------------------------------------------------------------------------
test_e2e_layout() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 層数対応（段階ごとの PR・実行の基準・段階ごとの掃除・入力の台本）${CLR_RST}"
    _mk_cleanup_env
    local pre='e2e_load_fixture; e2e_guard_env;'
    local repo="tamashimon-org/force-e2e-20260101-000000"

    # PR の作成: base（段階）を指定できる。省略は main
    : > "$MOCK_CALL_LOG"
    _e2e_call "$pre"" n=\$(e2e_gh_pr_create $repo e2e-hello 'e2e: Hello' staging); echo \"PR=[\$n]\""
    assert_file_contains "$MOCK_CALL_LOG" "pr create -R ${repo} --base staging --head e2e-hello" "PR 作成: 指定した段階（staging）への PR を作る"

    # 実行の基準: 最新の実行 ID（なければ 0）
    _e2e_call "$pre"" id=\$(e2e_latest_run_id $repo wf-validate.yml e2e-hello); echo \"ID=[\$id]\""
    assert_file_contains "$MB/out.log" "ID=[555]" "最新の実行 ID を返す"
    MOCK_GH_RUN_NONE=1 _e2e_call "$pre"" id=\$(e2e_latest_run_id $repo wf-validate.yml e2e-hello); echo \"ID=[\$id]\""
    assert_file_contains "$MB/out.log" "ID=[0]" "実行がなければ 0"

    # 実行の待ち: 「この ID より新しい実行」だけを対象にする（前の PR の実行を、取り違えない）
    MOCK_GH_RUN_ID=555 E2E_RUN_FIND_TRIES=2 E2E_POLL_SEC=0 _e2e_call "$pre"" id=\$(e2e_wait_pr_run $repo wf-release.yml e2e-hello 555); echo \"RC=\$? ID=[\$id]\""
    assert_file_contains "$MB/out.log" "RC=1 ID=[]" "実行の待ち: 基準と同じ ID（前の PR の実行）は、対象にしない"
    MOCK_GH_RUN_ID=556 E2E_RUN_FIND_TRIES=2 E2E_POLL_SEC=0 _e2e_call "$pre"" id=\$(e2e_wait_pr_run $repo wf-release.yml e2e-hello 555); echo \"RC=\$? ID=[\$id]\""
    assert_file_contains "$MB/out.log" "RC=0 ID=[556]" "実行の待ち: 基準より新しい実行を、対象にする"

    # 段階ごとの掃除: 鍵一式にある staging・develop の組織にも、ログインして掃除する
    echo "E2E_SFDX_AUTH_URL_STG=force://PlatformCLI::stgurl@stg.my.salesforce.com" >> "$FX"
    echo "E2E_SFDX_AUTH_URL_DEV=force://PlatformCLI::devurl@dev.my.salesforce.com" >> "$FX"
    : > "$MOCK_CALL_LOG"
    _e2e_call "$pre"" e2e_cleanup_all list; echo RC=\$?"
    assert_file_contains "$MOCK_CALL_LOG" "--alias sf-tools-e2e-admin-stg" "掃除: staging の組織にログインする（段階のエイリアス）"
    assert_file_contains "$MOCK_CALL_LOG" "--alias sf-tools-e2e-admin-dev" "掃除: develop の組織にログインする（段階のエイリアス）"
    assert_file_contains "$MOCK_CALL_LOG" "--alias sf-tools-e2e-admin" "掃除: main の組織にも、ログインする"

    # 段階を指定した管理用ログイン: 鍵一式にない段階は、中断する
    _mk_fixture "$FX"
    _e2e_call "$pre"" ( E2E_TIER=develop; e2e_sf_admin_login; echo LOGGED_IN ); echo RC=\$?"
    assert_file_not_contains "$MB/out.log" "LOGGED_IN" "鍵一式にない段階の組織へは、ログインしない（中断する）"
    assert_file_contains     "$MB/out.log" "RC=1" "中断する（終了コード 1）"
    assert_file_contains     "$MB/out.log" "bootstrap.sh --add-orgs" "追加の方法が表示される"

    # sf-project に流す入力の台本（層数ごと）: Phase 5 の番号と、ログイン先の答えの数
    _e2e_call 'e2e_load_fixture; e2e_make_input 2 | tr "\n" ","'
    assert_file_contains "$MB/out.log" "Y,Y,2,Y,2,ghp_fakepat,,xoxb-fakeslack,C01ABCDEFGH,,1,1," "台本（2 層）: Phase 5 は 2・ログイン先は 2 つ"
    _e2e_call 'e2e_load_fixture; e2e_make_input 3 | tr "\n" ","'
    assert_file_contains "$MB/out.log" "Y,Y,2,Y,1,ghp_fakepat,,xoxb-fakeslack,C01ABCDEFGH,,1,1,1," "台本（3 層）: Phase 5 は 1・ログイン先は 3 つ"
    _e2e_call 'e2e_load_fixture; e2e_make_input | tr "\n" ","'
    assert_file_contains "$MB/out.log" "Y,Y,2,Y,3,ghp_fakepat,,xoxb-fakeslack,C01ABCDEFGH,,1," "台本（既定 = 1 層）: Phase 5 は 3・ログイン先は 1 つ"
    _e2e_call 'e2e_load_fixture; e2e_make_input 4; echo "RC=$?"'
    assert_file_contains "$MB/out.log" "RC=1" "範囲外の層数は、エラー"

    # 配布版（E2E_TOOLS_BRANCH=main）の台本: 環境種別は 1。確認の質問は出ない。手元の sf-tools が main 以外のときだけ、ブランチ違いの確認に Y を足す
    git init -q "$CB/lb_main" 2>/dev/null; git -C "$CB/lb_main" symbolic-ref HEAD refs/heads/main
    git init -q "$CB/lb_dev" 2>/dev/null;  git -C "$CB/lb_dev" symbolic-ref HEAD refs/heads/development
    _e2e_call "e2e_load_fixture; E2E_TOOLS_BRANCH=main SF_TOOLS_ROOT='$CB/lb_main' e2e_make_input | tr '\n' ','"
    assert_file_contains "$MB/out.log" "Y,Y,1,3,ghp_fakepat,,xoxb-fakeslack,C01ABCDEFGH,,1," "台本（配布版・手元が main）: 環境種別 1・開発版の確認なし・ブランチ違いの確認なし"
    _e2e_call "e2e_load_fixture; E2E_TOOLS_BRANCH=main SF_TOOLS_ROOT='$CB/lb_dev' e2e_make_input | tr '\n' ','"
    assert_file_contains "$MB/out.log" "Y,Y,1,Y,3,ghp_fakepat,,xoxb-fakeslack,C01ABCDEFGH,,1," "台本（配布版・手元が development）: ブランチ違いの確認に Y を足す"
    _e2e_call "e2e_load_fixture; E2E_TOOLS_BRANCH=development SF_TOOLS_ROOT='$CB/lb_main' e2e_make_input | tr '\n' ','"
    assert_file_contains "$MB/out.log" "Y,Y,2,Y,3,ghp_fakepat,,xoxb-fakeslack,C01ABCDEFGH,,1," "台本（開発版）: 手元のブランチに関係なく、今までと同じ"
    _e2e_call 'e2e_load_fixture; E2E_TOOLS_BRANCH=staging e2e_make_input; echo "RC=$?"'
    assert_file_contains "$MB/out.log" "RC=1" "E2E_TOOLS_BRANCH が development / main 以外なら、エラー"
    _e2e_call '{ E2E_TOOLS_BRANCH=main e2e_tools_branch; E2E_TOOLS_BRANCH= e2e_tools_branch; unset E2E_TOOLS_BRANCH; e2e_tools_branch; } | tr "\n" ","'
    assert_file_contains "$MB/out.log" "main,development,development," "e2e_tools_branch: main は main・空と未設定は development"

    unset MOCK_CALL_LOG MOCK_GH_REPOS MOCK_SF_ECAS
    teardown "$CB"
}

# ------------------------------------------------------------------------------
# 対話（引数なし）の sf-project に流す、先頭の入力（オーナーの選択 → XXXX → 確認）
# ------------------------------------------------------------------------------
test_e2e_identity_input() {
    echo ""; echo -e "${CLR_HEAD}[TEST] e2e_make_identity_input: 対話の入力の台本（オーナーの選択・XXXX・確認）${CLR_RST}"
    local mb; mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    create_mock_gh "$mb"; _mk_fixture "$FX"

    # 候補が複数（org-a・tamashimon-org・自分の tama）→ tamashimon-org は 2 番目
    export MOCK_GH_ORGS_ADMIN=$'org-a\ntamashimon-org' MOCK_GH_API_USER=tama
    _e2e_call 'e2e_make_identity_input tamashimon-org e2e-1 | tr "\n" ","; echo "RC=${PIPESTATUS[0]}"'
    assert_file_contains "$MB/out.log" "2,e2e-1,Y,RC=0" "候補が複数 → 番号（位置）で選び、XXXX と確認 Y を続ける"

    # 候補が 1 つ（自分のアカウントだけ）で、それがオーナー → 番号は聞かれない
    export MOCK_GH_ORGS_ADMIN="" MOCK_GH_API_USER=tamashimon-org
    _e2e_call 'e2e_make_identity_input tamashimon-org e2e-1 | tr "\n" ","; echo "RC=${PIPESTATUS[0]}"'
    assert_file_contains "$MB/out.log" "e2e-1,Y,RC=0" "候補が 1 つ → 番号なしで、XXXX と確認 Y だけ"

    # オーナーが候補にない → 戻り値 1（誤った組織を選ばない）
    export MOCK_GH_ORGS_ADMIN=$'org-a\norg-b' MOCK_GH_API_USER=tama
    _e2e_call 'e2e_make_identity_input tamashimon-org e2e-1 > /dev/null; echo "RC=$?"'
    assert_file_contains "$MB/out.log" "RC=1" "オーナーが候補にない → 戻り値 1"

    # gh が使えない（候補なし）→ オーナーを入力する
    printf '#!/bin/bash\nexit 1\n' > "$mb/gh"; chmod +x "$mb/gh"
    _e2e_call 'e2e_make_identity_input tamashimon-org e2e-1 | tr "\n" ","; echo "RC=${PIPESTATUS[0]}"'
    assert_file_contains "$MB/out.log" "tamashimon-org,e2e-1,Y,RC=0" "候補がない → オーナーを入力してから、XXXX と確認 Y"

    unset MOCK_GH_ORGS_ADMIN MOCK_GH_API_USER
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# bootstrap.sh --add-orgs: staging・develop の組織の追加（別々の組織であることの確認）
#   sf のモック: 組織の ID は、認証 URL から決まる（同じ URL = 同じ組織）。login web は、MOCK_SF_WEB_URLS（改行区切り）を、順に使う
# ------------------------------------------------------------------------------
test_e2e_bootstrap_add_orgs() {
    echo ""; echo -e "${CLR_HEAD}[TEST] bootstrap.sh --add-orgs（別々の組織であることの確認）${CLR_RST}"
    local mb d fx rc
    mb=$(setup_mock_bin); MB="$mb"; HM="$mb"; d="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; : > "$MOCK_CALL_LOG"
    _mk_mocks "$mb"
    cat > "$mb/sf" << 'EOF'
#!/bin/bash
echo "sf $*" >> "${MOCK_CALL_LOG:-/dev/null}"
_d="${MOCK_CALL_LOG%/*}"
_id_of() { printf '00D%012d' "$(printf '%s' "$1" | cksum | awk '{print $1}')"; }
_arg() { local k="$1"; shift; while [[ $# -gt 0 ]]; do [[ "$1" == "$k" ]] && { echo "$2"; return; }; shift; done; }
case "$1 $2 $3" in
    "org login sfdx-url")
        f=$(_arg --sfdx-url-file "$@"); a=$(_arg --alias "$@")
        cat "$f" > "$_d/alias_$a.url"; exit 0 ;;
    "org login web")
        a=$(_arg --alias "$@")
        u=$(head -1 "$_d/web_urls"); tail -n +2 "$_d/web_urls" > "$_d/web_urls.t"; mv "$_d/web_urls.t" "$_d/web_urls"
        printf '%s' "$u" > "$_d/alias_$a.url"; exit 0 ;;
    "org display "*)
        a=$(_arg --target-org "$@"); u=$(cat "$_d/alias_$a.url" 2>/dev/null)
        [[ -n "$u" ]] || exit 1
        printf '{"status":0,"result":{"id":"%s"}}\n' "$(_id_of "$u")"; exit 0 ;;
    "org auth show-sfdx-auth-url")
        a=$(_arg --target-org "$@"); u=$(cat "$_d/alias_$a.url" 2>/dev/null)
        printf '{"status":0,"result":{"sfdxAuthUrl":"%s"}}\n' "$u"; exit 0 ;;
esac
exit 0
EOF
    chmod +x "$mb/sf"
    fx="$mb/fx.env"
    local U_MAIN="force://PlatformCLI::fakeurl@example.my.salesforce.com"
    local U_STG="force://PlatformCLI::stgurl@stg.my.salesforce.com"
    local U_DEV="force://PlatformCLI::devurl@dev.my.salesforce.com"
    _run_boot() {   # 引数: 標準入力 / web ログインの URL（改行区切り）
        printf '%s' "$2" > "$mb/web_urls"
        printf '%b' "$1" | ( cd "$mb" && HOME="$mb" PATH="$mb:$PATH" SF_INIT_MODE=1 E2E_FIXTURE="$fx" \
            bash "$E2E_DIR/bootstrap.sh" --add-orgs ) > "$mb/out.log" 2>&1
        rc=$?
    }

    # 1. 正常: staging・develop が、別々の組織 → 両方、保存される
    _mk_fixture "$fx"
    _run_boot 'Y\nY\n' "${U_STG}"$'\n'"${U_DEV}"$'\n'
    assert_exit_ok "$rc" "別々の組織なら、追加できる"
    assert_file_contains "$fx" "E2E_SFDX_AUTH_URL_STG=" "staging の認証 URL が、保存される"
    assert_file_contains "$fx" "E2E_SFDX_AUTH_URL_DEV=" "develop の認証 URL が、保存される"

    # 2. staging が、main と同じ組織 → 中断（保存しない）
    _mk_fixture "$fx"
    _run_boot 'Y\nN\n' "${U_MAIN}"$'\n'
    assert_exit_fail "$rc" "staging が main と同じ組織なら、中断する"
    assert_file_contains "$mb/out.log" "ほかの段階（main・develop）と同じ組織です" "理由が表示される"
    assert_file_not_contains "$fx" "E2E_SFDX_AUTH_URL_STG" "中断したときは、鍵一式に、保存しない"

    # 3. すでに登録済みの staging と、同じ組織を、develop に登録しようとする（2 回目の実行）→ 中断
    _mk_fixture "$fx"
    echo "E2E_SFDX_AUTH_URL_STG=${U_STG}" >> "$fx"
    _run_boot 'N\nY\n' "${U_STG}"$'\n'
    assert_exit_fail "$rc" "登録済みの staging と同じ組織を、develop に登録しようとすると、中断する"
    assert_file_contains "$mb/out.log" "ほかの段階（main・staging）と同じ組織です" "理由が表示される"
    assert_file_not_contains "$fx" "E2E_SFDX_AUTH_URL_DEV" "中断したときは、develop を、保存しない"

    # 4. 同じ実行の中で、staging と develop が、同じ組織 → develop で中断（先に確認した staging も、保存しない）
    _mk_fixture "$fx"
    cp "$fx" "$mb/before4.env"
    _run_boot 'Y\nY\n' "${U_STG}"$'\n'"${U_STG}"$'\n'
    assert_exit_fail "$rc" "staging と develop が同じ組織なら、中断する"
    assert_file_not_contains "$fx" "E2E_SFDX_AUTH_URL_DEV" "develop は、保存しない"
    assert_file_not_contains "$fx" "E2E_SFDX_AUTH_URL_STG" "先に確認した staging も、保存しない（一部だけの保存にしない）"
    assert_equals "$(cat "$fx")" "$(cat "$mb/before4.env")" "中断したときは、鍵一式が、実行の前と同じ"

    # 5. 登録済みの staging と develop が、すでに同じ組織（鍵一式が、壊れている）→ 中断
    _mk_fixture "$fx"
    echo "E2E_SFDX_AUTH_URL_STG=${U_STG}" >> "$fx"
    echo "E2E_SFDX_AUTH_URL_DEV=${U_STG}" >> "$fx"
    _run_boot 'N\nN\n' ""
    assert_exit_fail "$rc" "登録済みの staging と develop が同じ組織なら、中断する"
    assert_file_contains "$mb/out.log" "登録済みの develop が、ほかの段階と同じ組織です" "理由が表示される"

    unset MOCK_CALL_LOG
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# bootstrap.sh --refresh-orgs: 登録済みの認証 URL の有効性を確認し、無効なものだけを取り直す
#   sf のモック: URL に EXPIRED を含む認証 URL は、sfdx-url でのログインに失敗する（リフレッシュトークンの失効の再現）。
#   組織の ID は、認証 URL から決まる。login web は、web_urls（改行区切り）を、順に使う
# ------------------------------------------------------------------------------
test_e2e_bootstrap_refresh_orgs() {
    echo ""; echo -e "${CLR_HEAD}[TEST] bootstrap.sh --refresh-orgs（無効な認証 URL だけを、取り直す）${CLR_RST}"
    local mb fx rc
    mb=$(setup_mock_bin)
    export MOCK_CALL_LOG="$mb/calls.log"; : > "$MOCK_CALL_LOG"
    _mk_mocks "$mb"
    cat > "$mb/sf" << 'EOF'
#!/bin/bash
echo "sf $*" >> "${MOCK_CALL_LOG:-/dev/null}"
_d="${MOCK_CALL_LOG%/*}"
_id_of() { printf '00D%012d' "$(printf '%s' "$1" | sed 's/EXPIRED//g' | cksum | awk '{print $1}')"; }
_arg() { local k="$1"; shift; while [[ $# -gt 0 ]]; do [[ "$1" == "$k" ]] && { echo "$2"; return; }; shift; done; }
case "$1 $2 $3" in
    "org login sfdx-url")
        f=$(_arg --sfdx-url-file "$@"); a=$(_arg --alias "$@")
        if grep -q EXPIRED "$f"; then
            echo "Error (RefreshTokenAuthError): Error authenticating with the refresh token" >&2
            exit 1
        fi
        echo " »   Warning: @salesforce/cli update available from 2.1 to 2.2."
        echo "Successfully authorized user@example.com with org ID 00D000000000099"
        cat "$f" > "$_d/alias_$a.url"; exit 0 ;;
    "org login web")
        a=$(_arg --alias "$@")
        u=$(head -1 "$_d/web_urls"); tail -n +2 "$_d/web_urls" > "$_d/web_urls.t"; mv "$_d/web_urls.t" "$_d/web_urls"
        printf '%s' "$u" > "$_d/alias_$a.url"; exit 0 ;;
    "org display "*)
        a=$(_arg --target-org "$@"); u=$(cat "$_d/alias_$a.url" 2>/dev/null)
        [[ -n "$u" ]] || exit 1
        printf '{"status":0,"result":{"id":"%s"}}\n' "$(_id_of "$u")"; exit 0 ;;
    "org auth show-sfdx-auth-url")
        a=$(_arg --target-org "$@"); u=$(cat "$_d/alias_$a.url" 2>/dev/null)
        printf '{"status":0,"result":{"sfdxAuthUrl":"%s"}}\n' "$u"; exit 0 ;;
esac
exit 0
EOF
    chmod +x "$mb/sf"
    fx="$mb/fx.env"
    local U_MAIN="force://PlatformCLI::fakeurl@example.my.salesforce.com"
    local U_STG="force://PlatformCLI::stgurl@stg.my.salesforce.com"
    local U_DEV="force://PlatformCLI::devurl@dev.my.salesforce.com"
    local U_MAIN_X="force://PlatformCLI::EXPIREDfakeurl@example.my.salesforce.com"
    local U_STG_X="force://PlatformCLI::EXPIREDstgurl@stg.my.salesforce.com"
    _run_ref() {   # 引数: 標準入力 / web ログインの URL（改行区切り）
        printf '%s' "$2" > "$mb/web_urls"
        printf '%b' "$1" | ( cd "$mb" && HOME="$mb" PATH="$mb:$PATH" SF_INIT_MODE=1 E2E_FIXTURE="$fx" \
            bash "$E2E_DIR/bootstrap.sh" --refresh-orgs ) > "$mb/out.log" 2>&1
        rc=$?
    }

    # 1. すべて有効 → 何も聞かず、何も変更しない（ブラウザでのログインもしない）
    _mk_fixture "$fx"
    echo "E2E_SFDX_AUTH_URL_STG=${U_STG}" >> "$fx"
    cp "$fx" "$mb/before1.env"
    _run_ref "" ""
    assert_exit_ok "$rc" "すべて有効なら、正常終了する"
    assert_file_contains "$mb/out.log" "すべて有効です" "有効である旨が表示される"
    assert_equals "$(grep -cE '有効です（組織 ID: 00D[0-9]+）' "$mb/out.log")" "2" "組織 ID は、ID だけが表示される（sf の警告・出力を、混ぜない）"
    assert_equals "$(cat "$fx")" "$(cat "$mb/before1.env")" "鍵一式は、変更されない"
    assert_file_not_contains "$MOCK_CALL_LOG" "org login web" "有効なときは、ブラウザでログインしない"

    # 2. main だけが無効 → 確認のうえ、ブラウザで取り直す。staging（有効）は、そのまま
    : > "$MOCK_CALL_LOG"
    _mk_fixture "$fx"
    sedi "s|^E2E_SFDX_AUTH_URL=.*|E2E_SFDX_AUTH_URL=${U_MAIN_X}|" "$fx"
    echo "E2E_SFDX_AUTH_URL_STG=${U_STG}" >> "$fx"
    _run_ref 'Y\n' "${U_MAIN}"$'\n'
    assert_exit_ok "$rc" "main だけが無効: 取り直して、正常終了する"
    assert_file_contains "$mb/out.log" "main: 無効です" "無効な段階が表示される"
    assert_file_contains "$mb/out.log" "staging: 有効です" "有効な段階も表示される"
    assert_file_contains "$fx" "fakeurl@example.my.salesforce.com" "main の認証 URL が、新しいものに置き換わる"
    assert_file_not_contains "$fx" "EXPIRED" "古い（無効な）認証 URL は、残らない"
    assert_file_contains "$fx" "E2E_SFDX_AUTH_URL_STG=" "staging は、そのまま残る"
    assert_file_contains "$fx" "E2E_PAT_TOKEN=" "Token などの、ほかの値は、そのまま残る"
    assert_equals "$(grep -c '^E2E_SFDX_AUTH_URL=' "$fx")" "1" "main の行は、1 つだけ"
    assert_equals "$(grep -c 'org login web' "$MOCK_CALL_LOG")" "1" "ブラウザでのログインは、無効な段階の分だけ（1 回）"

    # 3. 無効なものを、取り直さない（N）→ 変更せず、非ゼロで終了（無効なまま残る旨を、表示する）
    _mk_fixture "$fx"
    sedi "s|^E2E_SFDX_AUTH_URL=.*|E2E_SFDX_AUTH_URL=${U_MAIN_X}|" "$fx"
    cp "$fx" "$mb/before3.env"
    _run_ref 'N\n' ""
    assert_exit_fail "$rc" "取り直さなければ、非ゼロで終了する"
    assert_file_contains "$mb/out.log" "無効なまま残っている組織があります" "無効なまま残る旨が表示される"
    assert_equals "$(cat "$fx")" "$(cat "$mb/before3.env")" "取り直さなかったときは、鍵一式は、変更されない"

    # 4. 取り直した組織が、有効な staging と同じ組織 → 中断（鍵一式を更新しない）
    _mk_fixture "$fx"
    sedi "s|^E2E_SFDX_AUTH_URL=.*|E2E_SFDX_AUTH_URL=${U_MAIN_X}|" "$fx"
    echo "E2E_SFDX_AUTH_URL_STG=${U_STG}" >> "$fx"
    cp "$fx" "$mb/before4.env"
    _run_ref 'Y\n' "${U_STG}"$'\n'
    assert_exit_fail "$rc" "ほかの段階と同じ組織でログインしたら、中断する"
    assert_file_contains "$mb/out.log" "同じ組織です" "理由が表示される"
    assert_equals "$(cat "$fx")" "$(cat "$mb/before4.env")" "中断したときは、鍵一式は、変更されない"

    # 5. main と staging の両方が無効 → 両方を取り直す。どちらも、保存される（まとめて保存）
    : > "$MOCK_CALL_LOG"
    _mk_fixture "$fx"
    sedi "s|^E2E_SFDX_AUTH_URL=.*|E2E_SFDX_AUTH_URL=${U_MAIN_X}|" "$fx"
    echo "E2E_SFDX_AUTH_URL_STG=${U_STG_X}" >> "$fx"
    _run_ref 'Y\nY\n' "${U_MAIN}"$'\n'"${U_STG}"$'\n'
    assert_exit_ok "$rc" "両方が無効: 両方を取り直して、正常終了する"
    assert_file_not_contains "$fx" "EXPIRED" "無効な認証 URL は、残らない"
    assert_equals "$(grep -c 'org login web' "$MOCK_CALL_LOG")" "2" "ブラウザでのログインは、2 回"

    # 6. 未登録の段階（staging・develop なし）は、無視する
    _mk_fixture "$fx"
    _run_ref "" ""
    assert_exit_ok "$rc" "main だけの登録: 正常終了する"
    assert_file_contains "$mb/out.log" "staging: 未登録です" "未登録の段階は、その旨が表示される"

    # 7. --add-orgs と同時には、指定できない
    _mk_fixture "$fx"
    ( cd "$mb" && HOME="$mb" PATH="$mb:$PATH" SF_INIT_MODE=1 E2E_FIXTURE="$fx" \
        bash "$E2E_DIR/bootstrap.sh" --add-orgs --refresh-orgs ) > "$mb/out.log" 2>&1 < /dev/null
    assert_exit_fail "$?" "--add-orgs と --refresh-orgs の同時指定は、拒否される"
    assert_file_contains "$mb/out.log" "同時に指定できません" "理由が表示される"

    unset MOCK_CALL_LOG
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 20. doctor.sh（e2e を動かせる環境かの確認。読み取りのみ。秘密の値を出さない）
# ------------------------------------------------------------------------------
test_e2e_doctor() {
    echo ""; echo -e "${CLR_HEAD}[TEST] doctor.sh（e2e の環境チェック。秘密の値を出さない）${CLR_RST}"
    local mb rc
    mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    export MOCK_CALL_LOG="$mb/calls.log"; _mk_mocks "$mb"
    mkdir -p "$mb/root/home"
    _run_doctor() {  # 引数: doctor.sh のオプション。結果は $MB/out.log。戻り値は doctor.sh の終了コード
        (
            cd "$HM" || exit 1
            export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$FX" TMPDIR="$MB"
            bash "$E2E_DIR/doctor.sh" "$@"
        ) > "$MB/out.log" 2>&1
    }

    _run_doctor --help; rc=$?
    assert_exit_ok "$rc" "--help: 正常終了する"
    assert_file_contains     "$mb/out.log" "e2e を動かす前に実行する" "--help: 説明が表示される"
    assert_file_not_contains "$mb/out.log" "[OK]" "--help: 確認は、実行しない"

    FX="$mb/none.env"; _run_doctor; rc=$?
    assert_exit_fail "$rc" "鍵一式がない: 要対応として、非ゼロで終わる"
    assert_file_contains "$mb/out.log" "鍵一式のファイルがありません" "鍵一式がない: その旨と対処を表示する"

    FX="$mb/fx.env"; _mk_fixture "$FX" tamashimon "$mb/root/home"
    _run_doctor
    assert_file_contains "$mb/out.log" "必須の項目が、すべて設定されている" "鍵一式あり: 必須の項目の確認が通る"
    assert_file_contains "$mb/out.log" "gh: ログイン済み（tamashimon）" "gh のログインユーザーを表示する"
    assert_file_contains "$mb/out.log" "E2E_GH_USER（tamashimon）と一致している" "gh のユーザーと E2E_GH_USER の一致を確認する"
    assert_file_contains "$mb/out.log" "作業フォルダ（E2E_HOME_ROOT）がある" "作業フォルダがあれば、OK"
    assert_file_not_contains "$mb/out.log" "ghp_fakepat"    "画面に、PAT の値を出さない"
    assert_file_not_contains "$mb/out.log" "xoxb-fakeslack" "画面に、Slack の Token の値を出さない"
    assert_file_not_contains "$mb/out.log" "fakeurl"        "画面に、認証 URL の値を出さない"
    assert_file_not_contains "$mb/sf-tools/logs/e2e-doctor.log" "ghp_fakepat" "ログにも、PAT の値を出さない"

    # git のコミットの作者: 環境変数で、決まる・決まらないを作り分ける（名前が空だと、git は「empty ident name」で拒否する）
    GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME= GIT_AUTHOR_EMAIL=a@example.com GIT_COMMITTER_NAME= GIT_COMMITTER_EMAIL=a@example.com _run_doctor; rc=$?
    assert_exit_fail "$rc" "コミットの作者が決まらない: 非ゼロで終わる"
    assert_file_contains "$mb/out.log" "ユーザー名・メールアドレスが決まりません" "コミットの作者が決まらない: その旨と対処を表示する"
    GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=Tester GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=Tester GIT_COMMITTER_EMAIL=t@example.com _run_doctor
    assert_file_contains "$mb/out.log" "コミットの作者（ユーザー名・メールアドレス）が決まる" "コミットの作者が決まれば、OK"

    # git の認証の仕組み（credential helper）: システム・ユーザーの設定を読まず（HOME は、モックの場所）、環境変数で、有無を作り分ける
    GIT_CONFIG_NOSYSTEM=1 _run_doctor; rc=$?
    assert_exit_fail "$rc" "credential helper がない: 非ゼロで終わる"
    assert_file_contains "$mb/out.log" "GitHub の認証の仕組み（credential helper）がありません" "credential helper がない: その旨と対処を表示する"
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=store _run_doctor
    assert_file_contains "$mb/out.log" "credential helper）が設定されている" "credential helper があれば、OK"

    sedi '/E2E_PAT_TOKEN/d' "$FX"; _run_doctor; rc=$?
    assert_exit_fail "$rc" "項目が未設定: 非ゼロで終わる"
    assert_file_contains "$mb/out.log" "未設定の項目があります: E2E_PAT_TOKEN" "項目が未設定: 項目名を表示する"

    _mk_fixture "$FX" tamashimon "$mb/none/root"; _run_doctor; rc=$?
    assert_exit_fail "$rc" "作業フォルダがない: 非ゼロで終わる"
    assert_file_contains "$mb/out.log" "作業フォルダ（E2E_HOME_ROOT）がない" "作業フォルダがない: その旨と対処を表示する"

    _mk_fixture "$FX" tamashimon "$mb/root/home"; MOCK_GH_API_USER=someone-else _run_doctor; rc=$?
    assert_exit_fail "$rc" "gh のユーザーが違う: 非ゼロで終わる"
    assert_file_contains "$mb/out.log" "と一致しません" "gh のユーザーが違う: その旨を表示する"

    if [[ "$OSTYPE" != "msys"* && "$OSTYPE" != "mingw"* && "$OSTYPE" != "cygwin"* ]]; then
        _mk_fixture "$FX" tamashimon "$mb/root/home"; chmod 644 "$FX"; _run_doctor; rc=$?
        assert_exit_fail "$rc" "権限が 600 でない: 非ゼロで終わる"
        assert_file_contains "$mb/out.log" "権限が 600 ではありません" "権限が 600 でない: その旨と対処を表示する"
    fi

    unset MOCK_CALL_LOG
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 21. 検証の記録（e2e の最後に表示する、表の 1 行）
# ------------------------------------------------------------------------------
test_e2e_record_line() {
    echo ""; echo -e "${CLR_HEAD}[TEST] 検証の記録（e2e_record_line / e2e_os_label）${CLR_RST}"
    local mb line today
    mb=$(setup_mock_bin); MB="$mb"; FX="$mb/fx.env"; HM="$mb"
    _mk_mocks "$mb"
    _e2e_call 'e2e_record_line "e2e 3 件成功 / 0 件失敗（1 層）"; echo "OS=$(e2e_os_label)"'
    line=$(grep '^| ' "$mb/out.log" | head -1)
    today=$(date +%Y-%m-%d)
    assert_equals "$([[ "$line" == "| "* && "$line" == *" |" ]] && echo yes || echo no)" "yes" "表の 1 行の形（| ... |）になっている"
    assert_equals "$(printf '%s' "$line" | tr -cd '|' | wc -c | tr -d ' ')" "7" "6 列（OS・Bash・openssl・コミット・日付・結果）ある"
    assert_equals "$([[ "$line" == *"Bash "* ]] && echo yes || echo no)" "yes" "Bash のバージョンが入っている"
    assert_equals "$([[ "$line" == *"| ${today} |"* ]] && echo yes || echo no)" "yes" "日付が入っている"
    assert_equals "$([[ "$line" == *"| e2e 3 件成功 / 0 件失敗（1 層） |" ]] && echo yes || echo no)" "yes" "結果が、そのまま入っている"
    assert_equals "$(grep -c '^OS=.\+' "$mb/out.log")" "1" "OS の表示名が、空でない"
    assert_file_contains "$E2E_DIR/run.sh" 'e2e_record_line' "run.sh は、終わりに、検証の記録を表示する"
    teardown "$mb"
}

# ------------------------------------------------------------------------------
# 22. ブラウザの差し替え（OS ごとの open_browser が使うコマンドを、すべて差し替える）
# ------------------------------------------------------------------------------
test_e2e_browser_shims() {
    echo ""; echo -e "${CLR_HEAD}[TEST] e2e のブラウザの差し替え（Git Bash: start / macOS: open / Linux: xdg-open / WSL: powershell.exe）${CLR_RST}"
    local n
    for n in start open xdg-open powershell.exe wslview; do
        assert_file_contains "$E2E_DIR/run.sh" "$n" "run.sh は、${n} を差し替える（実際のブラウザを開かない）"
    done
    assert_file_contains "$E2E_DIR/run.sh" 'for _n in start xdg-open open powershell.exe wslview' "差し替えのコマンドを、1 つの一覧で、コピーしている"
    bash "$E2E_DIR/shims/browser"; assert_exit_ok $? "差し替え用のブラウザは、何もせず、正常終了する"
}

# ------------------------------------------------------------------------------
# 23. wf-sequence の確認の部品（PR を閉じる・コメントの確認・動き出した検証の取り消し）
# ------------------------------------------------------------------------------
test_e2e_sequence_parts() {
    echo ""; echo -e "${CLR_HEAD}[TEST] wf-sequence の確認の部品（マージしない PR・コメント・取り消し）${CLR_RST}"
    _mk_cleanup_env
    local pre='e2e_load_fixture; e2e_guard_env;'
    local repo="tamashimon-org/force-e2e-20260101-000000"

    # PR を、マージせずに閉じる
    : > "$MOCK_CALL_LOG"
    _e2e_call "$pre"" e2e_gh_pr_close $repo 9; echo RC=\$?"
    assert_file_contains "$MOCK_CALL_LOG" "pr close 9 -R ${repo}" "PR を閉じる: 閉じるコマンドを実行する"
    assert_file_not_contains "$MOCK_CALL_LOG" "pr merge" "PR を閉じる: マージは、しない"
    assert_file_contains "$MB/out.log" "RC=0" "PR を閉じる: 成功 → 戻り値 0"
    MOCK_GH_PR_CLOSE_EXIT=1 _e2e_call "$pre"" e2e_gh_pr_close $repo 9; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1" "PR を閉じる: 失敗 → 戻り値 1"
    : > "$MOCK_CALL_LOG"
    _e2e_call "$pre"' e2e_gh_pr_close "tamashimon-org/force-test-win" 9; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "PR を閉じる: テスト用ではないリポジトリは、拒否する（異常終了）"
    assert_file_not_contains "$MOCK_CALL_LOG" "pr close" "PR を閉じる: テスト用ではないリポジトリでは、閉じるコマンドを実行しない"

    # コメントに文字列があるか
    MOCK_GH_PR_COMMENTS=$'<!-- sf-tools:sequence -->\n## ⚠️ マージ順序の確認が必要です\nブランチ x は staging, develop にまだマージされていません。' \
        E2E_POLL_SEC=0 _e2e_call "$pre"" e2e_pr_comment_has $repo 9 'sf-tools:sequence'; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0" "コメントの確認（ある）: 目印があれば、戻り値 0"
    MOCK_GH_PR_COMMENTS=$'<!-- sf-tools:sequence -->\n## ⚠️ マージ順序の確認が必要です\nブランチ x は staging, develop にまだマージされていません。' \
        E2E_POLL_SEC=0 _e2e_call "$pre"" e2e_pr_comment_has $repo 9 'にまだマージされていません'; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0" "コメントの確認（ある）: 文言があれば、戻り値 0"
    : > "$MOCK_CALL_LOG"
    MOCK_GH_PR_COMMENTS='関係のないコメント' E2E_COMMENT_TRIES=3 E2E_POLL_SEC=0 _e2e_call "$pre"" e2e_pr_comment_has $repo 9 'sf-tools:sequence'; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1" "コメントの確認（ある）: 見つからなければ、戻り値 1"
    [[ "$(grep -c 'pr view' "$MOCK_CALL_LOG")" -eq 3 ]] && pass "コメントの確認（ある）: 上限（3 回）まで、やり直す" || fail "コメントの確認（ある）: 上限まで、やり直す" "回数: $(grep -c 'pr view' "$MOCK_CALL_LOG")"
    _e2e_call "$pre"' e2e_pr_comment_has "tamashimon-org/force-test-win" 9 x; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "コメントの確認（ある）: テスト用ではないリポジトリは、拒否する（異常終了）"

    # コメントに文字列がないこと（取得の失敗を、「ない」と取り違えない）
    MOCK_GH_PR_COMMENTS='関係のないコメント' _e2e_call "$pre"" e2e_pr_comment_absent $repo 9 'sf-tools:sequence'; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0" "コメントの確認（ない）: 含まれていなければ、戻り値 0"
    MOCK_GH_PR_COMMENTS='<!-- sf-tools:sequence -->' _e2e_call "$pre"" e2e_pr_comment_absent $repo 9 'sf-tools:sequence'; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1" "コメントの確認（ない）: 含まれていれば、戻り値 1"
    MOCK_GH_PR_VIEW_EXIT=1 _e2e_call "$pre"" e2e_pr_comment_absent $repo 9 'sf-tools:sequence'; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=1" "コメントの確認（ない）: 取得に失敗したら、「ない」とせず、戻り値 1"

    # 動き出した検証の取り消し
    : > "$MOCK_CALL_LOG"
    MOCK_GH_ACTIVE_RUNS="701 702" _e2e_call "$pre"" e2e_cancel_pr_runs $repo develop; echo RC=\$?"
    assert_file_contains "$MOCK_CALL_LOG" "run cancel 701 -R ${repo}" "取り消し: 動いている実行（1 つ目）を取り消す"
    assert_file_contains "$MOCK_CALL_LOG" "run cancel 702 -R ${repo}" "取り消し: 動いている実行（2 つ目）を取り消す"
    assert_file_contains "$MOCK_CALL_LOG" "--branch develop --event pull_request --status queued" "取り消し: 待ちの実行を、ブランチと PR のイベントで探す"
    assert_file_contains "$MOCK_CALL_LOG" "--branch develop --event pull_request --status in_progress" "取り消し: 実行中の実行を、ブランチと PR のイベントで探す"
    assert_file_contains "$MB/out.log" "RC=0" "取り消し: 戻り値は、0"
    : > "$MOCK_CALL_LOG"
    MOCK_GH_ACTIVE_RUNS="701" MOCK_GH_CANCEL_EXIT=1 _e2e_call "$pre"" e2e_cancel_pr_runs $repo develop; echo RC=\$?"
    assert_file_contains "$MB/out.log" "RC=0" "取り消し: 取り消せなくても、失敗にしない（戻り値 0）"
    : > "$MOCK_CALL_LOG"
    MOCK_GH_ACTIVE_RUNS="" _e2e_call "$pre"" e2e_cancel_pr_runs $repo develop; echo RC=\$?"
    assert_file_not_contains "$MOCK_CALL_LOG" "run cancel" "取り消し: 動いている実行がなければ、取り消さない"
    : > "$MOCK_CALL_LOG"
    MOCK_GH_ACTIVE_RUNS="701" _e2e_call "$pre"' e2e_cancel_pr_runs "tamashimon-org/force-test-win" develop; echo DONE'
    assert_file_not_contains "$MB/out.log" "DONE" "取り消し: テスト用ではないリポジトリは、拒否する（異常終了）"
    assert_file_not_contains "$MOCK_CALL_LOG" "run cancel" "取り消し: テスト用ではないリポジトリでは、取り消さない"

    # run.sh の流れ（実環境でしか動かせないため、骨組みを確認する）
    assert_file_contains "$E2E_DIR/run.sh" "_sequence_pr_check" "run.sh: wf-sequence の、順序を守らない PR の確認がある"
    assert_file_contains "$E2E_DIR/run.sh" 'main "e2e: wf-sequence の順序外の確認（マージしない）" failure "一方通行の決まりにより"' "run.sh: 順序外の PR は、失敗し、⛔（一方通行の決まり）のコメントが付くことを確認する（警告だけにしない）"
    assert_file_contains "$E2E_DIR/run.sh" '環境ブランチからの PR は、許可されていません' "run.sh: 環境ブランチからの PR のコメントの文言を確認する"
    assert_file_not_contains "$E2E_DIR/run.sh" 'label" == リリース*' "run.sh: 削除の PR も、順序どおりの確認をする（削除も、段階の順に出す）"
    assert_file_not_contains "$E2E_DIR/run.sh" '_delete_apex_tier' "run.sh: 段階の組織の削除は、管理者の削除デプロイではなく、段階ごとの PR で行う"
    assert_file_contains "$E2E_DIR/run.sh" 'SEQ_CHECK=1' "run.sh: wf-sequence の確認は、2 層以上のときだけ"

    unset MOCK_CALL_LOG MOCK_GH_ACTIVE_RUNS
    teardown "$CB"
}


test_e2e_scenario() {
    echo ""; echo -e "${CLR_HEAD}[TEST] scenario.sh（シナリオ方式。読み取りのみ・状態の確認・ガード）と e2e_scan_secrets${CLR_RST}"
    _mk_cleanup_env
    local rc pre='e2e_load_fixture;'

    # --- e2e_scan_secrets: 見つけた「種類」だけを返し、値は出さない ---
    _e2e_call "$pre"' printf "%s" "ふつうの ログ ***" | e2e_scan_secrets; echo RC=$?'
    assert_file_contains "$MB/out.log" "RC=0" "秘密の検査: 何も含まれなければ、戻り値 0"
    _e2e_call "$pre"' printf "%s" "token=ghp_fakepat done" | e2e_scan_secrets; echo RC=$?'
    assert_file_contains "$MB/out.log" "E2E_PAT_TOKEN の値" "秘密の検査: PAT の値が含まれていれば、種類を返す"
    assert_file_contains "$MB/out.log" "RC=1" "秘密の検査: 含まれていれば、戻り値 1"
    assert_file_not_contains "$MB/out.log" "ghp_fakepat" "秘密の検査: 値そのものは、出力しない"
    _e2e_call "$pre"' printf "%s" "x xoxb-fakeslack y" | e2e_scan_secrets; echo RC=$?'
    assert_file_contains "$MB/out.log" "E2E_SLACK_BOT_TOKEN の値" "秘密の検査: Slack の Token の値を検出する"
    _e2e_call "$pre"' printf "%s\n" "-----BEGIN RSA PRIVATE KEY-----" "MIIE" | e2e_scan_secrets; echo RC=$?'
    assert_file_contains "$MB/out.log" "秘密鍵の本文" "秘密の検査: 秘密鍵の開始行を検出する（形式）"
    _e2e_call "$pre"' printf "%s" "url=force://PlatformCLI::abcdefghijklmnopqrstuvwxyz1234@a.my.salesforce.com" | e2e_scan_secrets; echo RC=$?'
    assert_file_contains "$MB/out.log" "伏せられていない認証 URL" "秘密の検査: 伏せられていない認証 URL を検出する（形式）"
    _e2e_call "$pre"' printf "%s" "url=force://PlatformCLI::***@a.my.salesforce.com" | e2e_scan_secrets; echo RC=$?'
    assert_file_contains "$MB/out.log" "RC=0" "秘密の検査: 伏せられた認証 URL（***）は、漏れとして数えない"

    # --- 一覧・名前なし・不明な名前・ヘルプ: 実環境に接続しない ---
    : > "$MOCK_CALL_LOG"
    _run_scenario --list; rc=$?
    assert_exit_ok "$rc" "scenario.sh --list は成功する"
    assert_file_contains "$MB/out.log" "log-secrets" "--list: シナリオの名前が表示される"
    _run_scenario; rc=$?
    assert_exit_ok "$rc" "シナリオ名なしは、何も実行せずに成功で終わる"
    assert_file_contains "$MB/out.log" "何も実行していません" "名前なし: 何も実行していないと表示される"
    _run_scenario nope; rc=$?
    assert_exit_fail "$rc" "不明なシナリオ名は、中止する"
    bash "$E2E_DIR/scenario.sh" --help 2>&1 | grep -q "処理の流れ" && pass "scenario.sh --help が表示できる" || fail "scenario.sh --help が表示できる"
    assert_equals "$(grep -c '^gh ' "$MOCK_CALL_LOG")" "0" "一覧・名前なし・不明な名前・ヘルプでは、gh を呼ばない"

    # --- ガード ---
    : > "$MOCK_CALL_LOG"
    ( cd "$HM" && export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$FX" GITHUB_ACTIONS=true
      bash "$E2E_DIR/scenario.sh" -y log-secrets ) > "$MB/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "GitHub Actions 上では、シナリオを実行しない"
    assert_equals "$(grep -c 'run list' "$MOCK_CALL_LOG")" "0" "GitHub Actions 上: 何も読まない"
    MOCK_GH_API_USER=someone-else _run_scenario -y log-secrets; rc=$?
    assert_exit_fail "$rc" "gh のログインユーザーが E2E_GH_USER と違うと、中止する"
    assert_equals "$(grep -c 'run list' "$MOCK_CALL_LOG")" "0" "ユーザー不一致: 何も読まない"
    ( cd "$HM" && export HOME="$HM" PATH="$MB:$PATH" E2E_FIXTURE="$CB/none.env"
      bash "$E2E_DIR/scenario.sh" -y log-secrets ) > "$MB/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "鍵一式がないと、中止する"
    MOCK_GH_REPO_VIEW_EXIT=1 _run_scenario -y log-secrets; rc=$?
    assert_exit_fail "$rc" "テスト用リポジトリが GitHub にないと、中止する"
    assert_file_contains "$MB/out.log" "run.sh" "リポジトリがない: run.sh で作るよう案内する"
    rm -rf "$CB/root/home/tamashimon-org/e2e-20260101-000000"
    _run_scenario -y log-secrets; rc=$?
    assert_exit_fail "$rc" "前回残したテスト用の作業フォルダがないと、中止する（黙って、作らない）"
    assert_file_contains "$MB/out.log" "run.sh" "作業フォルダがない: run.sh で作るよう案内する"
    mkdir -p "$CB/root/home/tamashimon-org/e2e-20260101-000000"
    : > "$MOCK_CALL_LOG"
    _run_scenario log-secrets < <(printf 'N\n'); rc=$?
    assert_exit_fail "$rc" "開始の確認で N → 中止する"
    assert_equals "$(grep -c 'run list' "$MOCK_CALL_LOG")" "0" "確認で N: 何も読まない"

    # --- log-secrets: 成功 ---
    : > "$MOCK_CALL_LOG"
    MOCK_GH_RUN_IDS="101 102" MOCK_GH_PR_NUMBERS="1 2" MOCK_GH_RUN_LOG="ふつうのログ ***" MOCK_GH_PR_BODY="ふつうの本文" \
        _run_scenario -y log-secrets; rc=$?
    assert_exit_ok "$rc" "log-secrets: 秘密が出ていなければ、成功する"
    assert_file_contains "$MB/out.log" "成功（4 件）" "log-secrets: 実行 2 件・PR 2 件で、4 件の確認"
    assert_file_contains "$MB/out.log" "検証の記録" "log-secrets: 成功したら、検証の記録の行を表示する"
    assert_file_not_contains "$MOCK_CALL_LOG" "repo delete" "log-secrets: 何も削除しない"
    assert_file_not_contains "$MOCK_CALL_LOG" "pr merge" "log-secrets: マージしない"
    assert_file_not_contains "$MOCK_CALL_LOG" "workflow run" "log-secrets: ワークフローを起動しない"
    assert_file_not_contains "$MOCK_CALL_LOG" "pr create" "log-secrets: PR を作らない"
    assert_file_not_contains "$MOCK_CALL_LOG" "--method POST" "log-secrets: 書き込みの API を呼ばない"

    # --- log-secrets: 漏れを見つけたら、失敗（種類だけを表示）---
    MOCK_GH_RUN_IDS="101" MOCK_GH_PR_NUMBERS="1" MOCK_GH_RUN_LOG="leak ghp_fakepat" MOCK_GH_PR_BODY="ok" \
        _run_scenario -y log-secrets; rc=$?
    assert_exit_fail "$rc" "log-secrets: ログに PAT が出ていたら、失敗する"
    assert_file_contains "$MB/out.log" "E2E_PAT_TOKEN の値" "log-secrets: 見つけた種類が表示される"
    MOCK_GH_RUN_IDS="101" MOCK_GH_PR_NUMBERS="1" MOCK_GH_RUN_LOG="ok" MOCK_GH_PR_BODY="leak xoxb-fakeslack" \
        _run_scenario -y log-secrets; rc=$?
    assert_exit_fail "$rc" "log-secrets: PR の本文・コメントに Token が出ていたら、失敗する"

    # --- log-secrets: 検査できないときは、成功にしない ---
    MOCK_GH_RUN_IDS="" MOCK_GH_PR_NUMBERS="1" MOCK_GH_PR_BODY="ok" _run_scenario -y log-secrets; rc=$?
    assert_exit_fail "$rc" "log-secrets: 実行が 0 件なら、成功にしない"
    assert_file_contains "$MB/out.log" "実行できない" "log-secrets: 「実行できない」と報告する"
    MOCK_GH_RUN_IDS="101" MOCK_GH_RUN_LOG="" MOCK_GH_PR_NUMBERS="" _run_scenario -y log-secrets; rc=$?
    assert_exit_fail "$rc" "log-secrets: ログが空なら、成功にしない（検査していない）"
    MOCK_GH_RUN_LIST_EXIT=1 _run_scenario -y log-secrets; rc=$?
    assert_exit_fail "$rc" "log-secrets: 一覧を取得できなければ、成功にしない"

    # --- 状態の確認: シナリオの前後で main の SHA が変わったら、失敗（後続は実行しない）---
    rm -f "$MB/mainsha.cnt"
    MOCK_GH_MAIN_SHA_CHANGE=1 MOCK_GH_RUN_IDS="101" MOCK_GH_PR_NUMBERS="1" MOCK_GH_RUN_LOG="ok" MOCK_GH_PR_BODY="ok" \
        _run_scenario -y log-secrets log-secrets; rc=$?
    assert_exit_fail "$rc" "状態の確認: main の SHA が変わったら、失敗する"
    assert_file_contains "$MB/out.log" "状態" "状態の確認: 変わったことが表示される"
    assert_file_contains "$MB/out.log" "以降のシナリオは実行していません" "状態の確認: 後続のシナリオは、実行しない"
    teardown "$CB"
}










# ------------------------------------------------------------------------------
# 32. GitHub Actions で動かす準備（ci-fixture.sh と、専用ワークフロー e2e.yml の整合）
# ------------------------------------------------------------------------------
test_e2e_ci() {
    echo ""; echo -e "${CLR_HEAD}[TEST] Actions で動かす準備（ci-fixture.sh・e2e.yml）${CLR_RST}"
    local mb; mb=$(setup_mock_bin); MB="$mb"; HM="$mb/home"; mkdir -p "$HM"
    local CF="$E2E_DIR/ci-fixture.sh" rc
    local _env=(E2E_OWNER=acme-org E2E_GH_USER=bot-user E2E_SLACK_CHANNEL_ID=C0123456789
                E2E_PAT_TOKEN='ghp_pat$x y' E2E_SLACK_BOT_TOKEN=xoxb-slack
                E2E_SFDX_AUTH_URL='force://PlatformCLI::tok@example.my.salesforce.com')

    # Actions 上でなければ、動かない（手元の鍵一式を、上書きしない）
    ( export HOME="$HM"; env "${_env[@]}" bash "$CF" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "GitHub Actions 上でなければ、動かない（手元の鍵一式を上書きしない）"
    [[ ! -e "$HM/.sf-tools-e2e/fixture.env" ]] && pass "手元では、鍵一式を作らない" || fail "手元では、鍵一式を作らない"

    # 必須の値が空なら、値は出さず、変数名だけを表示して終わる
    ( export HOME="$HM" GITHUB_ACTIONS=true; env "${_env[@]}" E2E_PAT_TOKEN= bash "$CF" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "必須の値が空なら、失敗する"
    assert_file_contains     "$mb/out.log" "E2E_PAT_TOKEN" "未登録の変数名が表示される"
    assert_file_not_contains "$mb/out.log" "xoxb-slack"    "ほかの値は、表示されない"

    # 作った鍵一式を、e2e の読み込み（e2e_load_fixture）が、そのまま読める（空白・記号を含む値も、そのまま）
    ( export HOME="$HM" GITHUB_ACTIONS=true; env "${_env[@]}" bash "$CF" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_ok "$rc" "必須の値がそろえば、鍵一式を作る"
    assert_file_not_contains "$mb/out.log" "xoxb-slack" "作るときに、値を表示しない"
    ( export HOME="$HM" SF_INIT_MODE=1; unset E2E_FIXTURE
      bash -c "
          readonly SCRIPT_NAME=test; readonly LOG_FILE=/dev/null; readonly LOG_MODE=NEW
          source '$SF_TOOLS_DIR/lib/common.sh'; source '$E2E_DIR/lib.sh'
          e2e_load_fixture
          echo \"OWNER=\$E2E_OWNER|PAT=\$E2E_PAT_TOKEN|ROOT=\$E2E_HOME_ROOT|STG=\${E2E_SFDX_AUTH_URL_STG:-none}\"
      " ) > "$mb/out.log" 2>&1
    assert_file_contains "$mb/out.log" 'OWNER=acme-org|PAT=ghp_pat$x y|ROOT='"$HM"'/e2e-home|STG=none' "e2e_load_fixture が読める（記号・空白を含む値もそのまま。staging の組織は、なければ空）"
    if [[ "$OSTYPE" != msys* && "$OSTYPE" != mingw* && "$OSTYPE" != cygwin* ]]; then  # Windows（Git Bash）は、権限が効かない
        assert_equals "$(stat -c %a "$HM/.sf-tools-e2e/fixture.env" 2>/dev/null || stat -f %Lp "$HM/.sf-tools-e2e/fixture.env")" "600" "鍵一式の権限は、本人のみ（600）"
    fi
    ( export HOME="$HM" GITHUB_ACTIONS=true; env "${_env[@]}" E2E_SFDX_AUTH_URL_STG='force://PlatformCLI::stg@example.my.salesforce.com' bash "$CF" ) > /dev/null 2>&1
    assert_file_contains "$HM/.sf-tools-e2e/fixture.env" "E2E_SFDX_AUTH_URL_STG=" "staging の組織が渡されたら、鍵一式に入れる"

    # ci-mask.sh: 組織の ID・ユーザー名・URL・アクセストークンを、「::add-mask::」で伏せる（偽の sf で確認）
    local CM="$E2E_DIR/ci-mask.sh"
    cat > "$mb/sf" <<'SFEOF'
#!/bin/bash
case "$1 $2 $3" in
    "org login sfdx-url") [[ -n "${MOCK_SF_LOGIN_FAIL:-}" ]] && exit 1; exit 0 ;;
    "org display "*)
        printf '{"status":0,"result":{"id":"00D5g00000FDr1YEAT","username":"mask.user@example.com","accessToken":"00D5g00000FDr1Y!AQEAQtoken123","instanceUrl":"https://orgfarm-abc123.my.salesforce.com","alias":"e2e-mask-probe"}}
' ;;
    "org logout "*) exit 0 ;;
esac
exit 0
SFEOF
    chmod +x "$mb/sf"
    ( export HOME="$HM" PATH="$mb:$PATH" E2E_SFDX_AUTH_URL='force://PlatformCLI::tok@example.my.salesforce.com'; bash "$CM" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "ci-mask.sh は、GitHub Actions 上でなければ、動かない"
    ( export HOME="$HM" PATH="$mb:$PATH" GITHUB_ACTIONS=true E2E_SFDX_AUTH_URL='force://PlatformCLI::tok@example.my.salesforce.com'; bash "$CM" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_ok "$rc" "ci-mask.sh: 組織にログインして、値を調べる"
    assert_file_contains "$mb/out.log" "::add-mask::00D5g00000FDr1YEAT"   "ci-mask.sh: 組織 ID（18 桁）を伏せる"
    assert_file_contains "$mb/out.log" "::add-mask::00D5g00000FDr1Y"      "ci-mask.sh: 組織 ID（15 桁）を伏せる"
    assert_file_contains "$mb/out.log" "::add-mask::mask.user@example.com" "ci-mask.sh: ユーザー名を伏せる"
    assert_file_contains "$mb/out.log" "::add-mask::00D5g00000FDr1Y!AQEAQtoken123" "ci-mask.sh: アクセストークンを伏せる"
    assert_file_contains "$mb/out.log" "::add-mask::https://orgfarm-abc123.my.salesforce.com" "ci-mask.sh: My Domain の URL を伏せる"
    assert_file_contains "$mb/out.log" "::add-mask::orgfarm-abc123.my.salesforce.com"         "ci-mask.sh: My Domain のホスト名を伏せる"
    assert_file_not_contains "$mb/out.log" "force://" "ci-mask.sh: 認証 URL を表示しない"
    ( export HOME="$HM" PATH="$mb:$PATH" GITHUB_ACTIONS=true MOCK_SF_LOGIN_FAIL=1 E2E_SFDX_AUTH_URL='force://PlatformCLI::tok@example.my.salesforce.com'; bash "$CM" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_ok "$rc" "ci-mask.sh: ログインできなくても、失敗にしない（e2e の本体が、原因を表示する）"
    assert_file_contains "$mb/out.log" "ログインできなかった" "ci-mask.sh: ログインできなかったことを表示する"
    rm -f "$mb/sf"

    # ci-notify.sh: 失敗を Slack に通知する（偽の curl で確認）。入力の形式が不正なら、通知しない
    local CN="$E2E_DIR/ci-notify.sh"
    cat > "$mb/curl" <<'CEOF'
#!/bin/bash
printf '%s
' "$@" > "${MOCK_CURL_ARGS:?}"
if [[ -n "${MOCK_CURL_FAIL:-}" ]]; then printf '{"ok":false,"error":"channel_not_found"}'; else printf '{"ok":true}'; fi
CEOF
    chmod +x "$mb/curl"
    local _nenv=(SLACK_BOT_TOKEN=xoxb-secret-token SLACK_CHANNEL_ID=C0ABCDEFGHI
                 RUN_URL=https://github.com/tama-create/sf-tools/actions/runs/123456 EVENT=schedule REF=main SHA=0123456789abcdef0123456789abcdef01234567)
    ( export PATH="$mb:$PATH" MOCK_CURL_ARGS="$mb/curl.args"; env "${_nenv[@]}" bash "$CN" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "ci-notify.sh は、GitHub Actions 上でなければ、動かない"
    ( export PATH="$mb:$PATH" GITHUB_ACTIONS=true MOCK_CURL_ARGS="$mb/curl.args"; env "${_nenv[@]}" bash "$CN" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_ok "$rc" "ci-notify.sh: Slack に通知する"
    assert_file_contains "$mb/curl.args" "chat.postMessage"             "ci-notify.sh: Slack の chat.postMessage に送る"
    assert_file_contains "$mb/curl.args" '"channel":"C0ABCDEFGHI"'      "ci-notify.sh: 通知先のチャンネルに送る"
    assert_file_contains "$mb/curl.args" "schedule / main / 0123456"    "ci-notify.sh: イベント・ブランチ・コミット（7 桁）を入れる"
    assert_file_contains "$mb/curl.args" "actions/runs/123456"          "ci-notify.sh: 実行の URL を入れる"
    assert_file_not_contains "$mb/out.log" "xoxb-secret-token"          "ci-notify.sh: Token を表示しない"
    ( export PATH="$mb:$PATH" GITHUB_ACTIONS=true MOCK_CURL_ARGS="$mb/curl.args" MOCK_CURL_FAIL=1; env "${_nenv[@]}" bash "$CN" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "ci-notify.sh: Slack が拒否したら、失敗にする"
    assert_file_contains "$mb/out.log" "channel_not_found" "ci-notify.sh: 失敗の理由（error のコード）を表示する"
    rm -f "$mb/curl.args"
    ( export PATH="$mb:$PATH" GITHUB_ACTIONS=true MOCK_CURL_ARGS="$mb/curl.args"; env "${_nenv[@]}" 'REF=main"},{"x":"' bash "$CN" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "ci-notify.sh: 引用符を含む入力は、通知しない（JSON を壊さない）"
    [[ ! -e "$mb/curl.args" ]] && pass "ci-notify.sh: 不正な入力では、curl を呼ばない" || fail "ci-notify.sh: 不正な入力では、curl を呼ばない"
    ( export PATH="$mb:$PATH" GITHUB_ACTIONS=true MOCK_CURL_ARGS="$mb/curl.args"; env "${_nenv[@]}" SLACK_BOT_TOKEN= bash "$CN" ) > "$mb/out.log" 2>&1; rc=$?
    assert_exit_fail "$rc" "ci-notify.sh: 必須の値が空なら、失敗する"
    assert_file_contains "$mb/out.log" "SLACK_BOT_TOKEN" "ci-notify.sh: 空の変数名を表示する"
    rm -f "$mb/curl"

    # 専用ワークフロー e2e.yml が、ガード（lib.sh の e2e_actions_allowed）と食い違っていない
    local wf="$SF_TOOLS_DIR/.github/workflows/e2e.yml"
    assert_file_contains     "$wf" "environment: e2e"      "e2e.yml: Secrets を置く Environment（e2e）を使う"
    assert_file_contains     "$wf" "group: e2e"            "e2e.yml: 同じ組織を使うため、実行どうしを一列にする（concurrency）"
    assert_file_contains     "$wf" 'cancel-in-progress: false' "e2e.yml: 実行中のものを、止めない"
    assert_file_contains     "$wf" 'E2E_ALLOW_ACTIONS: "1"' "e2e.yml: ガードを通す印を、渡す"
    assert_file_contains     "$wf" "needs: windows"        "e2e.yml: macOS は、Windows のあとに動かす（同じ組織を、同時に使わない）"
    assert_file_contains     "$wf" "--no-actions --no-add-tier" "e2e.yml: macOS は、クライアント側だけ"
    # 起動の条件: mm（development への push）では動かさない（無料枠を、約 40 分ぶん使うため）。rr の最初に、手動で動かす（CLAUDE.md 1.3.2）
    assert_file_not_contains "$wf" "  push:"             "e2e.yml: push では動かさない（mm のたびに動かさない。2026-11-05 に廃止）"
    assert_file_not_contains "$wf" "branches: [development]" "e2e.yml: push の絞り込み（branches）が残っていない"
    assert_file_not_contains "$wf" "  paths:"            "e2e.yml: push の絞り込み（paths）が残っていない（対象のパスの正本は tests/e2e/needs-e2e.sh）"
    assert_file_contains     "$wf" "  workflow_dispatch:" "e2e.yml: 手動で動かせる（rr の最初に、Claude が動かす）"
    # sft_version は、npm の版・タグだけ受け付ける（URL などで npm 以外から入れさせない）。yml の正規表現そのものを取り出して確かめる
    local _re _v
    _re=$(awk '/SFT_VERSION" =~/{s=$0; sub(/.*=~ /,"",s); sub(/ \]\].*/,"",s); print s; exit}' "$wf")
    [[ -n "$_re" ]] && pass "e2e.yml: sft_version の検査の正規表現がある" || fail "e2e.yml: sft_version の検査の正規表現がある"
    for _v in next latest 1.4.0 1.4.0-dev.17 10.20.30-rc.1; do
        [[ "$_v" =~ $_re ]] && pass "e2e.yml: sft_version に ${_v} を受け付ける" || fail "e2e.yml: sft_version に ${_v} を受け付ける"
    done
    for _v in "http://127.0.0.1:1/x.tgz" "file:../x" "git+https://github.com/o/r.git" "github:o/r" "1.4" "1.4.0 --foo" "next;id" "" "../x" "1.4.0-"; do
        [[ "$_v" =~ $_re ]] && fail "e2e.yml: sft_version に「${_v}」を断る" || pass "e2e.yml: sft_version に「${_v}」を断る"
    done
    assert_file_contains     "$wf" "  schedule:"          "e2e.yml: 定期実行は、そのまま残す"
    # e2e の対象のパス: リリース・削除の流れに関係しない 6 ファイルは、除外する（e2e は、1 回で、テスト用の組織の無料枠を約 40 分ぶん使うため）。
    #   対象のパスと除外の一覧の正本は tests/e2e/needs-e2e.sh。CLAUDE.md・dev-guide.md・dev-reference.md の説明（6 ファイルの名前）と、そろえておく
    local _ex _in _ne="$SF_TOOLS_DIR/tests/e2e/needs-e2e.sh"
    for _ex in bin/sf-metasync.sh bin/sf-update-cli.sh lib/metasync.js config/metasync-detect.txt config/metasync-fingerprint.txt config/metasync-extra.txt; do
        assert_file_contains "$_ne" "$_ex" "needs-e2e.sh: ${_ex} は、除外の一覧にある（リリース・削除に関係しない）"
        [[ -f "$SF_TOOLS_DIR/$_ex" ]] && pass "needs-e2e.sh: 除外した ${_ex} が、実在する（名前を変えると、除外が効かなくなる）" \
            || fail "needs-e2e.sh: 除外した ${_ex} が、実在する（名前を変えると、除外が効かなくなる）" "ファイルがない"
        assert_file_contains "$SF_TOOLS_DIR/CLAUDE.md" "$_ex" "CLAUDE.md: 除外の 6 ファイルの説明が、needs-e2e.sh と同じ（${_ex}）"
        assert_file_contains "$SF_TOOLS_DIR/doc/dev-guide.md" "$_ex" "dev-guide.md: 除外の 6 ファイルの説明が、needs-e2e.sh と同じ（${_ex}）"
        assert_file_contains "$SF_TOOLS_DIR/doc/dev-reference.md" "$_ex" "dev-reference.md: 除外の 6 ファイルの説明が、needs-e2e.sh と同じ（${_ex}）"
    done
    assert_equals "$(grep -c "^E2E_EXCLUDE_PATHS=" "$_ne")" "1" "needs-e2e.sh: 除外の一覧は、1 か所だけ"
    assert_equals "$(grep "^E2E_EXCLUDE_PATHS=" "$_ne" | tr ' ' '\n' | grep -c '/')" "7" "needs-e2e.sh: 除外は、6 ファイルと 1 フォルダ（phases/metasync）だけ（増やしたら、CLAUDE.md・dev-guide.md・dev-reference.md の説明も直す）"
    # 誤って除外すると、リリース・削除の確認が抜けるもの（共有部品・リリースの雛形・各フェーズ）は、除外していない
    for _in in lib phases hooks templates config bin tests/e2e .github/workflows/e2e.yml; do
        if grep "^E2E_TARGET_PATHS=" "$_ne" | tr ' ()' '\n\n\n' | grep -qx "$_in"; then  # 対象の一覧の 1 語と、完全一致するか
            pass "needs-e2e.sh: ${_in} の変更では、e2e が必要"
        else
            fail "needs-e2e.sh: ${_in} の変更では、e2e が必要" "対象の一覧にない"
        fi
    done
    assert_file_not_contains "$_ne" "lib/common.sh" "needs-e2e.sh: 共有部品（lib/common.sh）は、除外しない"
    assert_file_not_contains "$_ne" "bin/sf-release.sh" "needs-e2e.sh: リリースのコマンド（bin/sf-release.sh）は、除外しない"
    assert_file_contains     "$wf" 'touch "$HOME/.sf-tools-last-update"' "e2e.yml: 更新済みの印を先に置く（e2e の実行中に、バックグラウンドの sf-update-cli.sh が、sf を入れ替えない）"
    assert_equals "$(grep -c 'touch "$HOME/.sf-tools-last-update"' "$wf")" "2" "e2e.yml: 更新済みの印は、Windows・macOS の両方のジョブで置く"
    # 組織名・ユーザー名・チャンネル ID は、公開ログに出さないため、Secrets から読む（Variables は使わない）
    for _n in E2E_OWNER E2E_GH_USER E2E_SLACK_CHANNEL_ID; do
        assert_file_contains "$wf" 'secrets.'"${_n}"' }}' "e2e.yml: ${_n} は、Secrets から読む"
    done
    assert_file_not_contains "$wf" 'vars.' "e2e.yml: Variables を使わない（公開ログに値が出るため、すべて Secrets）"
    assert_file_contains "$wf" "cron: '0 18 * * 0'"        "e2e.yml: 週 1 回（月曜 03:00 日本時間）、定期実行する"
    assert_file_contains "$wf" "scenario.sh\" -y log-secrets manual-delete update-secret sync-wf cross-os validate-fail metasync-diff restart-org one-way tier-switch" "e2e.yml: Windows の最後に、実環境のシナリオを動かす（dist-main は、rr の直後だけなので、除く）"
    assert_file_not_contains "$wf" "scenario.sh\" -y .*dist-main" "e2e.yml: dist-main は、動かさない（origin/main と origin/development に差がないときだけ動くため）"
    # OS 混在の確認（C2）: Windows が作ったリポジトリの名前を渡し、macOS が、自分の run.sh（開始時に、残りを全部削除する）より前に、確認する
    assert_file_contains "$wf" 'repo: ${{ steps.repo.outputs.name }}' "e2e.yml: Windows のジョブが、テスト用リポジトリの名前を、macOS のジョブへ渡す"
    assert_file_contains "$wf" 'REPO: ${{ needs.windows.outputs.repo }}' "e2e.yml: macOS のジョブが、渡された名前を使う"
    assert_file_contains "$wf" 'scenario.sh" -y --repo "$REPO" cross-os' "e2e.yml: macOS が、Windows の作ったリポジトリに対して、OS 混在の確認（cross-os）を行う"
    assert_equals "$(grep -n 'scenario.sh" -y --repo "$REPO" cross-os' "$wf" | cut -d: -f1 | head -1 | awk '{ print ($1 > 0 && $1 < '"$(grep -n -- '--no-actions --no-add-tier --cleanup' "$wf" | cut -d: -f1 | head -1)"') ? "before" : "after" }')" "before" "e2e.yml: cross-os は、macOS の run.sh（残ったリポジトリを、すべて削除する）より前に動かす"
    assert_file_contains "$wf" "needs: [windows, macos]"   "e2e.yml: 通知は、Windows・macOS の両方の結果を見る"
    assert_file_contains "$wf" "ci-notify.sh"              "e2e.yml: 失敗したとき、Slack に通知する"
    assert_equals "$(grep -c 'ci-mask.sh"$' "$wf" | tr -d ' ')" "2"  "e2e.yml: 組織の ID・ユーザー名・URL を伏せる手順を、Windows・macOS の両方に置く"
    assert_file_not_contains "$wf" "pull_request"          "e2e.yml: pull_request では動かさない（Secrets を渡さない）"
    assert_file_not_contains "$wf" "pull_request_target"   "e2e.yml: pull_request_target では動かさない"
    assert_file_not_contains "$wf" "secrets: inherit"      "e2e.yml: Secrets を、ほかのワークフローに引き渡さない"
    # ガードが許すファイル名と、実際のファイル名が同じ
    assert_file_contains "$E2E_DIR/lib.sh" 'workflows/e2e\.yml@refs/heads/' "lib.sh: ガードが見るワークフローは、e2e.yml"
    [[ -f "$wf" ]] && pass "e2e.yml がある（ガードが許すファイル名と同じ）" || fail "e2e.yml がある"
    teardown "$mb"
}




# ------------------------------------------------------------------------------
# 36. needs-e2e.sh（rr の前に、e2e が必要かを、git の差分で判定する。対象のパスの正本）
# ------------------------------------------------------------------------------
test_e2e_needs_e2e() {
    echo ""; echo -e "${CLR_HEAD}[TEST] needs-e2e.sh（e2e の対象のパスの判定。文書・単体テスト・除外の 6 ファイルだけなら、不要）${CLR_RST}"
    local r rc out sha root base_sha g="git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false"
    local ne="" ; r=$(mktemp -d "${TMPDIR:-/tmp}/needs-e2e-XXXXXX")
    mkdir -p "$r/tests/e2e" "$r/bin" "$r/lib" "$r/doc" "$r/config" "$r/.github/workflows"
    ne="$r/tests/e2e/needs-e2e.sh"
    git -C "$r" init -q . 2>/dev/null; git -C "$r" checkout -q -B main 2>/dev/null
    git -C "$r" config core.autocrlf false   # 一時リポジトリ。Windows の改行の警告を出さない
    # 最初のコミット: 文書だけ（対象のパスを、まだ変えていない）
    echo a > "$r/doc/a.md"; $g -C "$r" add -A; $g -C "$r" commit -q -m root; root=$(git -C "$r" rev-parse HEAD)
    # main: 配布物・e2e・除外の 6 ファイルがある状態（判定のスクリプト自体は、ここで置く。最初のコミットに入れると、対象のパスを変えた扱いになる）
    local f
    cp "$SF_TOOLS_DIR/tests/e2e/needs-e2e.sh" "$ne"
    for f in bin/sf-release.sh bin/sf-metasync.sh bin/sf-update-cli.sh lib/common.sh lib/metasync.js config/metasync-detect.txt \
             config/metasync-fingerprint.txt config/metasync-extra.txt \
             tests/e2e/lib.sh tests/test_x.sh .github/workflows/e2e.yml .github/workflows/test.yml; do
        mkdir -p "$r/$(dirname "$f")"; echo a > "$r/$f"
    done
    $g -C "$r" add -A; $g -C "$r" commit -q -m base; base_sha=$(git -C "$r" rev-parse HEAD)
    git -C "$r" checkout -q -b development 2>/dev/null
    _ne_commit() { local file; for file in "$@"; do echo "x$RANDOM" >> "$r/$file"; done; $g -C "$r" add -A; $g -C "$r" commit -q -m "change $*"; }

    # 変更なし → 不要（戻り値 1・出力なし）
    out=$(bash "$ne" main development 2>&1); rc=$?
    assert_equals "$rc" "1" "差分がない → 不要（戻り値 1）"
    assert_equals "$out" "" "差分がない → 何も表示しない"

    # 文書・単体テスト・test.yml・除外の 6 ファイルだけ → 不要
    _ne_commit doc/a.md tests/test_x.sh .github/workflows/test.yml bin/sf-metasync.sh bin/sf-update-cli.sh lib/metasync.js config/metasync-detect.txt config/metasync-fingerprint.txt config/metasync-extra.txt
    out=$(bash "$ne" main development 2>&1); rc=$?
    assert_equals "$rc" "1" "文書・単体テスト・test.yml・除外の 6 ファイルだけの変更 → 不要（戻り値 1）"
    assert_equals "$out" "" "その場合、対象のパスの変更は、表示されない"
    sha=$(bash "$ne" --last-change development 2>&1); rc=$?
    assert_equals "$sha" "$base_sha" "最後の変更: 不要な変更のあとでも、対象のパスを最後に変えたコミット（base）を返す"
    assert_equals "$rc" "0" "最後の変更: 見つかれば、戻り値 0"

    # 配布物（リリースのコマンド）を変えた → 必要（戻り値 0・ファイル名を表示）
    _ne_commit bin/sf-release.sh
    out=$(bash "$ne" main development 2>&1); rc=$?
    assert_equals "$rc" "0" "bin/sf-release.sh の変更 → 必要（戻り値 0）"
    assert_equals "$out" "bin/sf-release.sh" "変わった対象のファイルだけを、1 行ずつ表示する（除外・文書は出ない）"
    local last; last=$(git -C "$r" rev-parse HEAD)
    assert_equals "$(bash "$ne" --last-change development)" "$last" "最後の変更: 直前のコミット（bin/sf-release.sh）を返す"

    # そのあとに文書だけ変えても、最後の変更は動かない（e2e の成功が、この SHA 以降かで判定できる）
    _ne_commit doc/a.md
    assert_equals "$(bash "$ne" --last-change development)" "$last" "最後の変更: 文書だけのコミットでは、動かない"
    git -C "$r" merge-base --is-ancestor "$last" HEAD && pass "最後の変更は、先頭の祖先（e2e の成功の判定に使える）" || fail "最後の変更は、先頭の祖先（e2e の成功の判定に使える）"

    # 共有部品・e2e 自体・e2e.yml の変更 → 必要（除外していない）
    _ne_commit lib/common.sh tests/e2e/lib.sh .github/workflows/e2e.yml
    out=$(bash "$ne" main development 2>&1); rc=$?
    assert_equals "$rc" "0" "共有部品・e2e 自体・e2e.yml の変更 → 必要"
    assert_equals "$out" "$(printf '%s\n' .github/workflows/e2e.yml bin/sf-release.sh lib/common.sh tests/e2e/lib.sh)" "対象のファイルが、すべて表示される（除外の 6 ファイルと文書は、出ない）"

    # 対象のパスを、一度も変えていない履歴 → 最後の変更は、なし（戻り値 1）
    out=$(bash "$ne" --last-change "$root" 2>&1); rc=$?
    assert_equals "$rc" "1" "最後の変更: 対象のパスを変えたコミットがない履歴 → 戻り値 1"
    assert_equals "$out" "" "最後の変更: その場合、何も表示しない"

    # エラー: 不明なオプション・存在しない参照・引数が多い → 戻り値 2
    bash "$ne" -x >/dev/null 2>&1; assert_equals "$?" "2" "不明なオプション → 戻り値 2"
    bash "$ne" main no-such-ref >/dev/null 2>&1; assert_equals "$?" "2" "存在しないブランチ → 戻り値 2（e2e は不要、とは判定しない）"
    bash "$ne" --last-change no-such-ref >/dev/null 2>&1; assert_equals "$?" "2" "最後の変更: 存在しないブランチ → 戻り値 2"
    bash "$ne" a b c >/dev/null 2>&1; assert_equals "$?" "2" "引数が多すぎる → 戻り値 2"
    out=$(bash "$ne" --help 2>&1); rc=$?
    assert_equals "$rc" "0" "--help → 戻り値 0"
    assert_output_contains "$out" "対象のパス" "--help → 対象のパスの定義を表示する"

    rm -rf "$r"
}

test_e2e_names
test_e2e_guard
test_e2e_ci
test_e2e_needs_e2e
test_e2e_delete_guards
test_e2e_fixture
test_e2e_cleanup_list
test_e2e_cleanup_delete
test_e2e_cleanup_confirm
test_e2e_sf_shim
test_e2e_alias_restore
test_e2e_input
test_e2e_run_guard
test_e2e_sfdx_url
test_e2e_admin_login_retry
test_e2e_tmp_cleanup
test_e2e_list_failure
test_e2e_local_guard
test_e2e_apex
test_e2e_gh_flow
test_e2e_sf_cmd
test_e2e_review_fixes
test_e2e_tiers
test_e2e_layout
test_e2e_identity_input
test_e2e_bootstrap_add_orgs
test_e2e_bootstrap_refresh_orgs
test_e2e_doctor
test_e2e_record_line
test_e2e_browser_shims
test_e2e_sequence_parts
test_e2e_scenario

print_summary
