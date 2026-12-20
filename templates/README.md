# force-xxxx

## 1. 概要

Salesforce プロジェクト（管理者が `sft project create` で作成）。

## 2. 作業の始め方

- 開発者は、`sft job` を実行して作業を始め（作業のコピーは、ホームの `sft-work` に作られる）、自動で開くランチャー（翌日からは、プロジェクトのフォルダで `sft`）の番号で進める。
- 共有の環境（`main` / `staging` / `develop`）への反映は、PR をマージすると、GitHub Actions が行う。手元から反映できるのは、自分用の組織だけ。
- 使い方: https://tama-create.github.io/sf-tools/
