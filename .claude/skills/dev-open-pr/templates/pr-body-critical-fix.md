<!-- ============================================================
hotfix PR runbook checklist (#2343)
本 template は priority:critical / hotfix 専用。起票前に下記 5 項目を必ず確認すること。
[詳細]: docs/sessions/dev-session.md §hotfix PR runbook
============================================================
- [ ] Step 1: Skill 雛形 (本 template) を使って起票している (手書き禁止、#2342 教訓)
- [ ] Step 2: `src/routes/` 変更があり機能仕様変化なし (URL 振替 / fallback / no-op 化) なら `refactor:internal-no-doc-impact` ラベルを起票時に付与した (#2318 / #2340 教訓)
- [ ] Step 3: 新規 env / secret 追加時は 4 経路 (GitHub Secrets / Lambda / NUC .env / .env.example) すべてに配布証跡を記載した (#2341 教訓)
- [ ] Step 4: service 層 / route handler で `process.env.X` 直接参照していない、`#lib/runtime/env.ts` 経由化している (ADR-0040 P1、#2342 教訓)
- [ ] Step 5: `npm run pre-ready -- --pr <num>` 全 Step PASS をローカル確認した、または個別に 3 種 check (`check-pr-body.mjs` / `check-no-direct-env-access.mjs` / `check-new-required-env.mjs`) 全 PASS を確認した (設計書同期は目視。`check-design-doc-sync.mjs` は #4322 で削除済)
============================================================ -->

## 顧客価値・目的

<!-- priority:critical のバグ修正。ADR-0002 の 5 要件を満たさない PR は merge 拒否。 -->

**対象ユーザー**: <!-- 子供 / 親（管理者） / 運営 -->

**解決する課題**: <!-- 現に発生している顧客損害 / 不正検知不能 / 監査ログ欠損 / 課金ずれ / データ喪失 -->

**期待される効果**: <!-- 損害停止 / 再発防止メカニズム -->

## 関連 Issue

Closes #{{ISSUE_NUMBER}}

<!-- 関連: 直近 30 日の同一ファイル変更 PR を本セクションに列挙（ADR-0002 要件 5） -->

## 変更内容

<!-- 何をどう変えたか。レビュアが diff を読む前に持っておくべき前提だけ -->

## 検証

<!-- 何をどう確かめたか。AC ごとに検証手段と結果を書く (ADR-0004)。実行していないものは「未実行」と書く -->

{{AC_TABLE}}

## 変更タイプ

- [x] fix: バグ修正

## ADR-0002 Critical 修正 5 要件チェック（必須）

<!-- priority:critical の場合、以下 5 要件を全て満たすこと。1 つでも未充足なら merge 拒否。 -->

### 要件 1: E2E 回帰テストを同一 PR 内で追加

| AC | テストファイル | テスト内容 |
|---|---|---|
| <!-- 例: AC1 --> | <!-- 例: `tests/e2e/auth-redirect.spec.ts` --> | <!-- 例: 「未認証時の /admin redirect が無限ループしない」 --> |

### 要件 2: AC 全項目完了（部分実装で closes 禁止）

- [ ] Issue の全 AC が本 PR で完了している（未実装・先送りのまま残っている AC がない）

### 要件 3: 提案全実装

- [ ] Issue 本文の「設計方針」「対応案」セクションに記載された全提案を実装した
- [ ] 一部だけ採用した場合は、不採用理由を以下に明記:
  <!-- 例: 提案 B は ADR-0010 Pre-PMF 過剰防衛のため不採用、提案 A のみ実装 -->

### 要件 4: 全 5 年齢モードで実機検証 + スクリーンショット

| 年齢モード | 検証 URL | SS（モバイル / PC） |
|---|---|---|
| baby | <!-- /switch → baby --> | <!-- ![baby-mobile]() / ![baby-pc]() --> |
| preschool | <!-- /switch → preschool --> | <!-- 同上 --> |
| elementary | <!-- /switch → elementary --> | <!-- 同上 --> |
| junior | <!-- /switch → junior --> | <!-- 同上 --> |
| senior | <!-- /switch → senior --> | <!-- 同上 --> |

UI 変更を含まないバグ修正の場合は本表に「**N/A（UI 非影響）+ 影響非影響の根拠**」を明記。

### 要件 5: 直近 30 日の同一ファイル変更 PR チェック

```bash
# 確認コマンド例:
gh pr list --state merged --limit 50 --search "merged:>=$(date -d '30 days ago' +%Y-%m-%d)" \
  --json number,title,mergedAt,files \
  --jq '.[] | select(.files[]?.path | contains("<変更ファイル>"))'
```

| PR | マージ日 | 同一ファイルでの変更内容 | 本 PR との関係 |
|---|---|---|---|
| <!-- 例: #1234 --> | <!-- 2026-04-15 --> | <!-- bug fix --> | <!-- 関連なし / 本 PR で再修正 --> |

該当なしの場合は「**該当なし（直近 30 日に同一ファイル変更 PR なし）**」と明記。

## 影響範囲

**影響を受ける画面・機能**: <!-- -->

- [ ] **同一バグの横展開調査済み**（ADR-0002）: 同型の欠陥が他ファイルにないか `grep` で確認した
- [ ] **並行実装ペア**を同期した（labels SSOT / 5 年齢モード / ナビゲーション面 / E2E・unit seed / チュートリアル）
- [ ] **設計書同期** (ADR-0001): 影響する `docs/design/` を同 PR で更新
- [ ] **並行 PR overlap** 確認 (#1200)

## テスト・品質セルフチェック

| テスト種別 | コマンド | 結果 |
|---|---|---|
| pre-ready | `npm run pre-ready -- --pr <num>` | <!-- PASS / FAIL --> |
| E2E 回帰（要件 1、必須） | <!-- `npx playwright test tests/e2e/xxx.spec.ts` --> | <!-- PASS --> |

- [ ] **YAGNI**: 過剰防衛設計を追加していない（ADR-0010）
- [ ] **Security**: 修正により新たな攻撃面を作っていない
- [ ] **A11y・パフォーマンス**: バグ修正で a11y / 性能を毀損していない
- [ ] **Critical バグ修正**（ADR-0002）: 上記 5 要件全て確認済み

## スクリーンショット / ビジュアルデモ

UI 変更ありの場合: 4 スロット + 5 年齢モード SS 必須（要件 4 で網羅）。

UI 変更なしの場合: 「**該当なし（バックエンド修正のみ）**」と明記。

## レビュー依頼事項・破壊的変更

**破壊的変更**:
- [ ] このPRに破壊的変更は**含まれない**

**レビュー依頼事項・QM**:
<!-- 5 要件のうち特に重点確認してほしい項目 -->

## 配布済み env / secret (ADR-0006)

- [ ] N/A — 新規 env / secret の追加なし

## Ready for Review チェックリスト

<!-- pre-ready の実行証跡はチェック項目にしない（本リストの未チェックを check-pr-body が block し、その check-pr-body を pre-ready 自身が呼ぶため自己参照 deadlock、#4022）。ログのパスと結果を PR body 本文に記載する。 -->

- [ ] **ADR-0002 5 要件全て満たした**（再掲、自己確認）
- [ ] セルフレビュー済み
- [ ] 全 AC が実装済み
- [ ] UI 変更時: 5 年齢モード SS が GitHub 上で表示確認できる

## QM レビュー結果

[QM 5 手順 approve body は `docs/sessions/qm-session.md` を参照](../docs/sessions/qm-session.md)
