#!/bin/bash
# ==============================================================================
# test_integration-init4.sh - 結合テスト L1: sf-project の保守（--reconnect・--add-tier・--verify・やり直し）と権限の境界
# ==============================================================================
# 実際の git と、状態を持つ fake の gh・sf で、完了済みの 1 層のプロジェクトに対して、管理者の保守のコマンドを動かす。
# 共通の部品は tests/integration/init-lib.sh。
# 計画: doc/integration-test-plan.md の B5・B6・B7・B8・C3（L1 で確かめられる部分。実環境の部分は、L2 / 手動のまま）
#
# 【シナリオ】
#   B5  --reconnect: 付け替え（接続先の Variable が、新しい組織の値になる・以前の組織のアプリの案内）・N で中断・不正な段階・鍵なし
#   B6  --add-tier: develop だけの追加は拒否・staging（1 層 → 2 層）→ マージ → develop（2 層 → 3 層）→ 重複の拒否・PR の作成の失敗 → 再実行
#   B7  --verify: --plan は何も書かない・確認の N で何も書かない・Actions 上は拒否・不明なオプション
#   B8  完了済みの再実行: メニューの 1（接続を見る）・2（確認で中断）・3（最初からやり直す）→ 重複がない
#   C3  権限の境界: 別のユーザー（組織の admin でもない）は、管理者向けのコマンドを、すべて拒否され、外部へ何も書かない
# ==============================================================================
source "$(dirname "${BASH_SOURCE[0]}")/test_helper.sh"
source "$(dirname "${BASH_SOURCE[0]}")/integration/lib.sh"
echo -e "${CLR_HEAD}=== 結合テスト L1: sf-project の保守と権限の境界 ===${CLR_RST}"

trap 'it_teardown' EXIT
source "$(dirname "${BASH_SOURCE[0]}")/integration/init-lib.sh"

_plain() { it_out | sed 's/\x1b\[[0-9;]*m//g'; }
_nmut() { it_mutating_calls | grep -v '^gh secret list' | wc -l | tr -d ' '; }   # gh secret list は、読み取り（it_mutating_calls の対象が広い）
# 管理者用のクローンで、sf-project を動かす。引数: 入力 sf-project の引数...  → IT_RC・IT_OUT
_sp() { local inp="$1"; shift; it_run "$(_admin)" -i "$inp" bash "$IT_HOME/sf-tools/bin/sf-project.sh" "$@"; }
# 1 層で完成したプロジェクトを、新しいサンドボックスに作る
_mk_done() { _fresh || return 1; IT_TIMEOUT=900; _init "$FULL_INPUT"; IT_TIMEOUT=300; [[ $IT_RC -eq 0 ]]; }
_origin_branches() { git --git-dir="$IT_ORIGIN" show main:sf-tools/config/branches.txt 2>/dev/null | tr -d '\r' | grep -v '^#' | grep -v '^$' | tr '\n' ','; }
_open_pr_head() { sed -n "s/^open|\\(system-add-tier-$1-[^|]*\\)|main|.*/\\1/p" "$IT_STATE/prs" 2>/dev/null | tail -1; }
_var() { cat "$IT_STATE/variables/$1" 2>/dev/null; }

test_B5() {
    echo -e "\n${CLR_HEAD}--- B5: --reconnect ---${CLR_RST}"
    _mk_done || { fail "B5: 準備: sf-project が、最後まで成功する"; return 1; }

    # 付け替え: 接続先の Variable を、以前の組織（別の ID）の値にしておく → 新しい組織の値に更新される
    printf '%s' "old@example.invalid" > "$IT_STATE/variables/SF_USERNAME_PROD"
    printf '%s' "00D000000000009ZZZ" > "$IT_STATE/variables/SF_ORG_ID_PROD"
    it_calls_clear
    _sp "Y\n1\n" --reconnect main
    [[ $IT_RC -eq 0 ]] || _plain | tail -10
    assert_exit_ok "$IT_RC" "B5: --reconnect main が、成功する"
    assert_equals "$(_var SF_USERNAME_PROD)" "it@example.invalid" "B5: 接続ユーザー（SF_USERNAME_PROD）が、新しい接続の値になる"
    assert_equals "$(_var SF_ORG_ID_PROD)" "00D000000000001AAA" "B5: 組織 ID（SF_ORG_ID_PROD）が、新しい組織の値になる"
    _plain | grep -q "SF_TOOLS_force_itproj" && pass "B5: 組織が変わったとき、以前の組織に残るアプリの名前が案内される" || fail "B5: 組織が変わったとき、以前の組織に残るアプリの名前が案内される"
    _plain | grep -q "外部クライアントアプリ マネージャ" && pass "B5: 削除の場所が案内される（自動では削除しない）" || fail "B5: 削除の場所が案内される（自動では削除しない）"
    assert_equals "$(grep -c 'secret set SF_CONSUMER_KEY_PROD' "$IT_STATE/calls.log")" "1" "B5: コンシューマー鍵（Secret）は、1 回だけ登録される"

    # 同じ組織への付け替え: 以前の組織の案内は出ない
    it_calls_clear
    _sp "Y\n1\n" --reconnect main
    assert_exit_ok "$IT_RC" "B5: 同じ組織への --reconnect も、成功する（冪等）"
    _plain | grep -q "外部クライアントアプリ マネージャ" && fail "B5: 同じ組織のとき、以前の組織の案内は出ない" || pass "B5: 同じ組織のとき、以前の組織の案内は出ない"
    assert_equals "$(_var SF_USERNAME_PROD)" "it@example.invalid" "B5: 同じ組織への付け替えで、値が変わらない"

    # 確認で N → 何も書かない
    it_calls_clear
    _sp "n\n" --reconnect main
    assert_exit_fail "$IT_RC" "B5: 確認の N で、中断する"
    assert_equals "$(_nmut)" "0" "B5: N で中断したとき、外部へ何も書き込まない"

    # 不正な段階・この構成にない段階
    it_calls_clear
    _sp "Y\n1\n" --reconnect bogus
    assert_exit_fail "$IT_RC" "B5: 不正な段階（bogus）は、拒否される"
    _sp "Y\n1\n" --reconnect staging
    assert_exit_fail "$IT_RC" "B5: branches.txt にない段階（staging）は、拒否される"
    assert_equals "$(_nmut)" "0" "B5: 拒否された --reconnect は、外部へ何も書き込まない"

    # 鍵がない → 止まる
    mv "$IT_HOME/.sf-jwt/${IT_REPO}/server.key" "$IT_ROOT/server.key.saved"
    _sp "Y\n1\n" --reconnect main
    assert_exit_fail "$IT_RC" "B5: JWT の鍵（server.key）がないと、--reconnect は止まる"
    assert_equals "$(_nmut)" "0" "B5: 鍵がないとき、外部へ何も書き込まない"
    mv "$IT_ROOT/server.key.saved" "$IT_HOME/.sf-jwt/${IT_REPO}/server.key"

    _sp "" --status
    assert_exit_ok "$IT_RC" "B5: 付け替えのあと、--status は、不足なしで成功する"
}

test_B6() {
    echo -e "\n${CLR_HEAD}--- B6: --add-tier（1 層 → 2 層 → 3 層）---${CLR_RST}"
    _mk_done || { fail "B6: 準備: sf-project が、最後まで成功する"; return 1; }
    assert_equals "$(_origin_branches)" "main," "B6: 準備: origin/main の branches.txt は main だけ"

    # develop だけの追加は、staging がないため、拒否
    it_calls_clear
    _sp "Y\n1\n" --add-tier develop
    assert_exit_fail "$IT_RC" "B6: staging がないとき、develop の追加は、拒否される"
    _plain | grep -q "先に staging が必要" && pass "B6: 「先に staging が必要」と表示される" || fail "B6: 「先に staging が必要」と表示される"
    assert_equals "$(_nmut)" "0" "B6: 拒否された追加は、外部へ何も書き込まない"

    # 確認の N → 何も書かない
    _sp "n\n" --add-tier staging
    assert_exit_fail "$IT_RC" "B6: 確認の N で、中断する"
    assert_equals "$(_nmut)" "0" "B6: N で中断したとき、外部へ何も書き込まない"

    # 1 層 → 2 層
    _sp "Y\n1\n" --add-tier staging
    [[ $IT_RC -eq 0 ]] || _plain | tail -10
    assert_exit_ok "$IT_RC" "B6: staging の追加が、成功する"
    _it_git --git-dir="$IT_ORIGIN" rev-parse --verify -q refs/heads/staging >/dev/null && pass "B6: origin に staging ブランチができる" || fail "B6: origin に staging ブランチができる"
    local b1; b1=$(_open_pr_head staging)
    [[ -n "$b1" ]] && pass "B6: branches.txt の変更の PR（main 向け）が作られる" || fail "B6: branches.txt の変更の PR（main 向け）が作られる"
    assert_equals "$(_origin_branches)" "main," "B6: PR のマージ前は、origin/main の branches.txt は、変わらない（main へ直接 push しない）"
    [[ -f "$IT_STATE/secrets/SF_CONSUMER_KEY_STG" && -f "$IT_STATE/variables/SF_USERNAME_STG" ]] && pass "B6: staging の Secret・Variable が登録される" || fail "B6: staging の Secret・Variable が登録される"
    assert_equals "$(_it_git -C "$(_admin)" rev-parse --abbrev-ref HEAD)" "admin" "B6: 実行前のブランチ（admin）に戻る"

    # PR をマージ（再現）→ branches.txt が 2 層になる
    it_origin_merge "$b1" main || { fail "B6: 準備（PR のマージの再現）"; return 1; }
    assert_equals "$(_origin_branches)" "main,staging," "B6: マージ後、branches.txt は main・staging"
    it_calls_clear
    _sp "Y\n1\n" --add-tier staging
    assert_exit_fail "$IT_RC" "B6: すでにある段階（staging）の追加は、拒否される"
    assert_equals "$(_nmut)" "0" "B6: 重複の追加は、外部へ何も書き込まない"

    # 2 層 → 3 層。PR の作成が失敗 → 再実行で、ブランチを重複させずに、成功する
    : > "$IT_STATE/gh.pr_create_fail"
    _sp "Y\n1\n" --add-tier develop
    assert_exit_fail "$IT_RC" "B6: PR の作成が失敗すると、--add-tier develop は、失敗で終わる"
    rm -f "$IT_STATE/gh.pr_create_fail"
    sleep 1   # 作業用ブランチの名前は、秒までの日時。同じ秒の再実行は、同名になるため、分ける
    _sp "Y\n1\n" --add-tier develop
    [[ $IT_RC -eq 0 ]] || _plain | tail -10
    assert_exit_ok "$IT_RC" "B6: 再実行で、develop の追加が、成功する"
    assert_equals "$(it_remote_snap | grep -c 'refs/heads/develop ')" "1" "B6: develop ブランチは、1 つだけ（重複しない）"
    local b2; b2=$(_open_pr_head develop)
    it_origin_merge "$b2" main || { fail "B6: 準備（2 つ目の PR のマージの再現）"; return 1; }
    assert_equals "$(_origin_branches)" "main,staging,develop," "B6: 3 層: branches.txt が main・staging・develop"
    [[ -f "$IT_STATE/secrets/SF_CONSUMER_KEY_DEV" ]] && pass "B6: develop の Secret が登録される" || fail "B6: develop の Secret が登録される"

    _sp "" --status
    assert_exit_ok "$IT_RC" "B6: 3 層になったあと、--status は、不足なしで成功する"
    _plain | grep -q "develop" && pass "B6: --status が、develop の段階を確認する" || fail "B6: --status が、develop の段階を確認する"
}

test_B7() {
    echo -e "\n${CLR_HEAD}--- B7: --verify ---${CLR_RST}"
    _mk_done || { fail "B7: 準備: sf-project が、最後まで成功する"; return 1; }
    it_calls_clear
    _sp "" --verify --plan
    assert_exit_ok "$IT_RC" "B7: --verify --plan が、成功する"
    _plain | grep -q "これから行うこと" && pass "B7: 実行内容が、表示される" || fail "B7: 実行内容が、表示される"
    _plain | grep -q "何も変更していません" && pass "B7: 「何も変更していません」と表示される" || fail "B7: 「何も変更していません」と表示される"
    assert_equals "$(_nmut)" "0" "B7: --plan は、外部へ何も書き込まない"

    # 確認で q → 何も書かない
    _sp "q\n" --verify
    assert_exit_fail "$IT_RC" "B7: 確認の q で、中断する"
    assert_equals "$(_nmut)" "0" "B7: 中断したとき、外部へ何も書き込まない"

    # Actions 上は拒否
    it_run "$(_admin)" -i "" env GITHUB_ACTIONS=true bash "$IT_HOME/sf-tools/bin/sf-project.sh" --verify
    assert_exit_fail "$IT_RC" "B7: GitHub Actions 上では、--verify は拒否される"
    assert_equals "$(_nmut)" "0" "B7: Actions 上の拒否は、外部へ何も書き込まない"

    # 不明なオプション
    _sp "" --verify --bogus
    assert_exit_fail "$IT_RC" "B7: 不明なオプションは、拒否される"
    assert_equals "$(_nmut)" "0" "B7: 不明なオプションは、外部へ何も書き込まない"
}

test_B8() {
    echo -e "\n${CLR_HEAD}--- B8: 完了済みプロジェクトの再実行・最初からやり直す ---${CLR_RST}"
    _mk_done || { fail "B8: 準備: sf-project が、最後まで成功する"; return 1; }
    local s0; s0=$(_state)

    # メニューの 1: 接続を見る（何も変更しない）
    it_calls_clear
    IT_TIMEOUT=240; _init 'Y\n1\n'
    assert_exit_ok "$IT_RC" "B8: メニューの 1（接続を見る）が、成功する"
    assert_equals "$(_nmut)" "0" "B8: メニューの 1 は、外部へ何も書き込まない"
    # メニューの 2: 動作の確認 → 確認で中断
    _init 'Y\n2\nq\n'
    assert_equals "$(_nmut)" "0" "B8: メニューの 2 を、確認で中断したとき、外部へ何も書き込まない"
    assert_equals "$(_state)" "$s0" "B8: メニューの 1・2 のあと、状態は変わらない"

    # メニューの 3: 最初からやり直す → 同じ入力で、完了し、重複がない
    IT_TIMEOUT=900
    _init "Y\n3\nY\n1\n3\n${PAT_MARK}\n\n${SLACK_MARK}\n${CHAN}\n\nY\n1\n"
    [[ $IT_RC -eq 0 ]] || _plain | tail -10
    assert_exit_ok "$IT_RC" "B8: 「最初からやり直す」が、最後まで成功する"
    assert_equals "$(_state)" "$s0" "B8: やり直したあとの状態が、最初と同じ（ブランチ・コミット・Secret・Variable・Ruleset が重複しない）"
    assert_equals "$(grep -cxF "${IT_OWNER}/${IT_REPO}" "$IT_STATE/repos")" "1" "B8: リポジトリは、1 つだけ"
    assert_equals "$(_it_git -C "$(_admin)" rev-list --count main)" "1" "B8: main のコミットは 1 つ（重複がない）"
    _no_leak "$PAT_MARK" "B8: やり直しの画面・ログ"
}

test_C3() {
    echo -e "\n${CLR_HEAD}--- C3: 権限の境界（別のユーザーは、管理者向けのコマンドを使えない）---${CLR_RST}"
    _mk_done || { fail "C3: 準備: sf-project が、最後まで成功する"; return 1; }
    echo "someone-else" > "$IT_STATE/gh.login"; rm -f "$IT_STATE/gh.org_role"
    # 対象: check_gh_owner を持つ管理者向けのコマンド。sf-update-workflows・sf-metasync は、オーナーの確認を持たない（GitHub の権限が守る）ため、対象外
    local spec args
    for spec in "sf-project.sh --add-tier staging" "sf-project.sh --reconnect main" "sf-project.sh --verify" "sf-update-secret.sh"; do
        it_calls_clear; args=""; [[ "$spec" == *" "* ]] && args="${spec#* }"
        # shellcheck disable=SC2086
        it_run "$(_admin)" -i "Y\n1\n" bash "$IT_HOME/sf-tools/bin/${spec%% *}" ${args}
        assert_exit_fail "$IT_RC" "C3: 別のユーザーでは、${spec} が拒否される"
        it_out_has "リポジトリオーナー" && pass "C3: ${spec}: 拒否の理由（オーナーとの不一致）が出る" || fail "C3: ${spec}: 拒否の理由（オーナーとの不一致）が出る"
        assert_equals "$(_nmut)" "0" "C3: 別のユーザーの ${spec} は、外部へ何も書き込まない"
    done
    # 組織の有効な admin なら、オーナーの確認を通る（その先の確認で n）
    echo "admin active" > "$IT_STATE/gh.org_role"
    it_run "$(_admin)" -i "n\n" bash "$IT_HOME/sf-tools/bin/sf-project.sh" --reconnect main
    it_out_has "リポジトリオーナー" && fail "C3: 組織の admin は、オーナーの確認を通る" || pass "C3: 組織の admin は、オーナーの確認を通る"
    rm -f "$IT_STATE/gh.org_role"
    echo "$IT_OWNER" > "$IT_STATE/gh.login"
}

for _sc in ${IT_SCENARIOS:-B5 B6 B7 B8 C3}; do
    t0=$SECONDS; "test_${_sc}" || break; echo "  （所要時間: ${_sc} = $((SECONDS - t0)) 秒）"
done

print_summary
