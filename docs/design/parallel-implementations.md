# 並行実装マップ — がんばりクエスト

**ステータス**: 🟥 **注意** — 本プロジェクトには同じ概念を扱う並行実装が多数存在する。
修正時には必ずこのマップを参照し、すべての並行実装ペアに対応を行うこと。

本マップが挙げるファイルパスとディレクトリは `tests/unit/docs/design-doc-reference-existence.test.ts`
が実在を機械検証する（撤去済みのものを「同期先」として指し続けることを防ぐ）。

**ディレクトリは末尾 `/` を付けて書くこと**（`src/lib/server/db/dsql/`）。末尾 `/` が検査対象の目印で、
付け忘れると検査から漏れる。撤去済みで「新設禁止」を伝えるために名前を書く必要がある場合は、
同 test の `ASSERTED_ABSENT` に理由付きで登録する（**不在であること**を assert する側に回る）。

---

## なぜこのマップが必要か

同じ概念を扱う並行実装が複数存在するため、片方だけ修正して片方が放置される「同期漏れ」が繰り返し発生している。

### 直近の同期漏れ事例

| Issue | 事象 | 原因の並行実装ペア |
|-------|------|------------------|
| [#531](https://github.com/Takenori-Kusaka/ganbari-quest/issues/531) | 「ちゃんの」suffix修正の横展開漏れ | 5 つの年齢モードディレクトリ |
| [#561](https://github.com/Takenori-Kusaka/ganbari-quest/issues/561) | LP の「ようちえんキッズ」が #537 年齢区分再設計時に漏れた | アプリラベル vs LPラベル |
| [#562](https://github.com/Takenori-Kusaka/ganbari-quest/issues/562) | デモシードが年齢区分再設計に追従せず矛盾 | 本番コード vs デモシード |
| [#563](https://github.com/Takenori-Kusaka/ganbari-quest/issues/563) | デモガイドが Step 2 で停止 | 本番チュートリアル vs デモガイド |

---

## 設計原則

- **片側を SSOT にし、もう片側は生成か検査で追従させる**。機械で追従させられる組は、生成 script の `--check` や test で差分を止める。機械で追従させられない組だけを、本マップの「修正時チェック」で人が同期する
- **各ペアは「機械が止めるもの」と「人が見るもの」を分けて書く**。「同期メカニズム」には実際に fail する検査と、それが止める事象だけを書き、「修正時チェック」には検査が見ない範囲を書く。検査が止めるものを「機械強制が無い」と書かない。検査を足したり外したりした PR は、同じ PR で該当ペアの記述を直す

---

## 並行実装ペア一覧

### 🔴 優先度: 最高 — 同期漏れが頻発

#### 1. アプリ (src/) vs LP (site/)

| 場所 | 内容 | 技術 |
|------|------|------|
| `src/lib/domain/labels/` (入口 `src/lib/domain/labels.ts`) | アプリの用語辞書 = labels 層（Single Source of Truth）。画面・機能ごとのファイル。LP 用 namespace は `src/lib/domain/labels/lp.ts`。置き場所は `docs/DESIGN.md` §6 の配置規則 | TypeScript |
| `src/lib/domain/validation/age-tier-types.ts` | UiMode 型・LEGACY_UI_MODE_MAP・normalizeUiMode（#980: labels 層 / age-tier.ts 共通基盤） | TypeScript |
| `site/index.html` | LP トップページの用語直書き | 静的 HTML |
| `site/pamphlet.html` | パンフレットページの用語直書き | 静的 HTML |
| `site/shared-labels.js` | LP 共通用語ラッパ（2026-04-07 新設、#561） | JavaScript |

**同期メカニズム**:
- `scripts/generate-lp-labels.mjs` が labels 層 (入口 + `src/lib/domain/labels/*.ts` の連結本文) から `site/shared-labels.js` を生成し、`scripts/sync-lp-fallback.mjs` が `site/*.html` の `data-lp-key` 要素の fallback テキストを生成物の値にそろえる。どちらも `--check` モードを CI `npm run lint:parallel` と pre-commit hook が実行し、差分があれば fail する
- 配信の取りこぼしは次の 3 つで止まる (#4626)。意図的に配信しないものは、それぞれの除外表 (`LP_NAMESPACE_EXCLUSIONS` / `LP_KEY_EXCLUSIONS` / `HTML_LP_KEY_EXCLUSIONS`) に理由付きで登録する
  1. labels 層の `export const LP_*` が `LP_NAMESPACE_TABLE` に無い → 生成器の drop-gate が生成を止める
  2. `LP_NAMESPACE_TABLE` にある namespace の key のうち、生成器が値を解決できないもの (関数呼び出し・spread・quoted key 等) → 同じ drop-gate が生成を止める
  3. `site/*.html` の `data-lp-key` に対応する値が生成物に無い (`LP_` で始まらない名前で書いて配信されていない namespace を含む) → `sync-lp-fallback --check` が fail する
- 上の 3 つが見るのは「値が届くか」まで。届いた値の**中身** (文言の意味が LP の文脈に合っているか) は機械では見ないので、レビューで見る

**修正時チェック**:
```bash
# アプリ側の用語変更が LP に影響していないか grep (labels 層はディレクトリごと見る)
grep -rn "変更前の用語" site/ src/lib/domain/labels/

# 新規 LP_*_LABELS を追加した場合、shared-labels.js と HTML fallback への反映を確認
node scripts/generate-lp-labels.mjs          # shared-labels.js 再生成
node scripts/sync-lp-fallback.mjs            # site/*.html の fallback テキストをそろえる
npm run lint:parallel                        # CI と同じ検査 (両 script の --check を含む)
```

**新規 LP_\*_LABELS namespace 追加時の手順**:
1. `src/lib/domain/labels/lp.ts` に `export const LP_FOO_LABELS = { ... }` を追加 (配置規則の 1 行目。値に使う共有文は 1 行の `(export )?const X = '…';` で書く)
2. `scripts/generate-lp-labels.mjs` の `LP_NAMESPACE_TABLE` に行を追加する (無いと drop-gate が「LP_* namespace が LP_NAMESPACE_TABLE に無い」で生成を止める)
3. `node scripts/generate-lp-labels.mjs` で `site/shared-labels.js` 再生成
4. `site/*.html` に `data-lp-key` を置き、`node scripts/sync-lp-fallback.mjs` で fallback テキストをそろえる
5. `npm run lint:parallel` が通ることを確かめる (CI が同じ検査を実行する)

**分割前の `labels.ts` を触っていた branch の追従手順** (#4965 で labels.ts を `src/lib/domain/labels/*.ts` に分けた。分割前に切った branch が develop を取り込むとき):
1. develop を merge (または rebase) する。`src/lib/domain/labels.ts` の衝突は **develop 側 (入口) を採る**
2. 自分の hunk ごとに、変更していた namespace の移動先を `grep -rn "export const <NAME>" src/lib/domain/labels/` で引き、同じ行に当て直す (分割は文を一字一句移しただけなので、周辺の行はそのまま残っている)。当て直した hunk がそのファイルでまだ import していない名前を参照するなら、そのファイルに import を足す (labels ファイル同士は `'./<file>'`、`terms.ts` 等は `'../terms'`。入口は import しない)
3. 自分が新しく足した namespace は `docs/DESIGN.md` §6 の配置規則で決まるファイルに置く。別の labels ファイルの非 export 宣言を使うなら、定義側に `export` を付けて `./<file>` から import する
4. 入口に宣言を残さない (export 付きは同名の `export *` を黙って上書きし、非 export は別ファイルの namespace から参照できない)。`npx vitest run tests/unit/domain/labels-entry-shape.test.ts` が入口の形を検査する。最後に `node scripts/generate-lp-labels.mjs --check` と svelte-check を通す

---

#### 2. 年齢モード（パラメータルート 1 本）

5 つの年齢モード（baby / preschool / elementary / junior / senior）は、**`src/routes/(child)/[uiMode=uiMode]/` の 1 本の実装**を共有する（モード別のディレクトリは無い）。モードの一覧・旧名称の対応（`LEGACY_UI_MODE_MAP`）は `src/lib/domain/validation/age-tier-types.ts`、タップサイズ・文字倍率は `age-tier.ts` が SSOT。baby は ADR-0011 の「親の準備モード」。

**並行して直す場所**（ルートの複製ではなく、モードで値が変わる箇所）:

- 文言: labels 層の年齢帯変種（`getXxxLabels(uiMode)` 系。base / override / getter は同じファイルに置く。漢字 / ひらがなの override は `src/routes/CLAUDE.md` §年齢帯 variant）
- 見た目・密度: `age-tier.ts` と `child-home/variants/`
- **機能差別化**: LP で「中学生から解放」等の訴求を書かない（LP truth、ADR-0013）。elementary / junior / senior の差はプリセット活動と文言だけ

**修正時チェック**:
```bash
# モード別の分岐が散っていないか (if (uiMode === 'baby') の散在はアンチパターン)
grep -rn "uiMode ===" src/routes/\(child\)/ src/lib/features/
```

---

#### 3. 本番コード vs デモ

| 場所 | 内容 |
|------|------|
| `src/routes/(child)/`, `src/routes/(parent)/` | 本番コード（demo Lambda は AUTH_MODE=anonymous + DATA_SOURCE=demo で本番 routes を直接 host、ADR-0048）。`src/routes/demo/` 配下の並行実装は存在しない（新規追加禁止） |
| `src/lib/server/demo/demo-data.ts` | デモ用シードデータ（静的、`src/lib/server/db/demo/*.ts` factory pattern 経由で本番 routes に注入予定 ADR-0048） |

**同期メカニズム**:
- **本番 / demo の UI 並行は存在しない (#2097 / ADR-0048)**: child home は `ProdDashboardSections.svelte` 単独構成、demo Lambda は AnonymousAuth + DATA_SOURCE=demo で本番 routes を直接 host。`src/routes/demo/**` 配下は 0 file
- **legacy URL 救済 (永久保持)**: `legacy-url-map.ts` に `/demo/<5-mode>/<path>` → `/<uiMode>/<path>` / `/demo/checklist` → `/checklist` / `/demo/admin/**` → `/admin/**` 等を保持

**修正時チェック**:
- 本番 (child) routes (`src/routes/(child)/[uiMode=uiMode]/`) のみが UI SSOT。`src/routes/demo/(child)/**` は #2187 で撤去済み、デモ専用 child ページの新規追加は禁止
- デモシードのデータ構造がスキーマと整合しているか `tests/unit/demo/demo-data-integrity.test.ts` で検証

**本番 admin ⇔ デモ admin の並行ペア (#2097 PR-B3 / #2188)**:

| 本番 | デモ | 状態 |
|------|------|------|
| `src/routes/(parent)/admin/**` | （並行実装なし） | 本番 admin routes のみが SSOT。`legacy-url-map.ts` 14 明示 entries + 親 fallback `/demo/admin → /admin` で旧 URL 救済 (永久保持) |

> `AdminLayout.svelte` の `basePath` は `/admin` 単一系統。
> demo 側に新規 admin ページを追加することは禁止（demo Lambda は本番 routes を直接 host、
> ADR-0048）。本番 admin にページを追加した際は通常通り `(parent)/admin/<slug>/` を作成し、
> demo Lambda は ECR 同 image で自動追従する。

---

### 🟡 優先度: 高 — 定期的な漏れがある

#### 4. デスクトップナビ vs モバイルナビ（管理画面 + 子供画面）

| 場所 | 内容 |
|------|------|
| `src/lib/features/admin/components/AdminLayout.svelte` | 管理画面の Desktop ドロップダウン + **Mobile ボトムナビ（同居）** |
| `src/lib/ui/components/BottomNav.svelte` | 子供画面の BottomNav（ホーム / つよさ / かぞく） |

> **実態**: `AdminMobileNav.svelte` は**存在しない**。
> 管理画面のモバイルナビは `AdminLayout.svelte` の同一ファイル内に Desktop ドロップダウンと並列で定義されており、
> `md:hidden` / `md:block` の Tailwind responsive クラスで表示切替している
> （`navCategories` は `$derived` で 1 回だけ構築し両方で共有）。
> 以前の計画では `AdminMobileNav.svelte` の分離を想定していたが、
> ナビ項目の多重化を避けるため単一ファイルで統合する現行設計を採用している。
>
> **#1396 時点の tab 構成（ホーム + 3 カテゴリ = 4 tab）**:
> - ホーム（🏠、直接 `basePath` へ遷移、dropdown なし）
> - 活動（🎮）: 活動管理 / チェックリスト / イベント / チャレンジ / マケプレ / こども
> - 記録（📊）: レポート / グロースブック / チャレンジ履歴 / アナリティクス / ポイント / おうえん / ごほうび
> - 設定（⚙️）: 設定 / プラン / 請求管理 / メンバー

**BottomNav との棲み分け**:
- `BottomNav.svelte` は**子供画面専用**（ホーム / つよさ / かぞく）で、管理画面のナビではない
- 管理画面への導線（マケプレ等の親向け機能）は `BottomNav` の対象外
- よってマケプレのような親向け機能を追加する際は `AdminLayout` のみ更新し、`BottomNav` への追加は不要

**同期メカニズム**:
- **現状（手動）**: 管理画面ナビ項目追加 → `AdminLayout.svelte` の `navCategories` 配列に 1 エントリ追記（Desktop / Mobile の両方が自動で反映される）
- 子供画面ナビが変わる場合のみ `BottomNav.svelte` を別途更新
- **Tier 2（#565 で予定）**: ナビ定義を domain 層へ一元化（現行は `AdminLayout` 内同居で十分機能しているため優先度低）

**修正時チェック**:
```bash
# 管理画面ナビ項目の横串検索（AdminLayout 1 ファイルで Desktop+Mobile 両方に効く）
grep -n "navCategories\|NAV_ITEM_LABELS" src/lib/features/admin/components/AdminLayout.svelte

# 子供画面 BottomNav は独立
grep -n "bottom-nav\|data-testid" src/lib/ui/components/BottomNav.svelte
```

---

#### 5. 本番ナビ vs デモナビ

| 場所 | 内容 |
|------|------|
| 本番 admin | `src/routes/(parent)/admin/` |
| デモ admin | 並行実装なし — demo Lambda は本番 admin routes を直接 host (ADR-0048) |

**同期メカニズム**:
- **デモ admin 並行ナビは存在しない**: 本番 `AdminLayout` のみが唯一の admin ナビ SSOT
- **demo Lambda 環境**: `AnonymousAuth` + `DATA_SOURCE=demo` env で本番 admin routes が demo データで稼働 (ADR-0048)
- **Tier 3 (旧 #566)**: 不要 (デモアダプタは Multi-Lambda 構成で代替された)

---

#### 6. 本番チュートリアル vs デモガイド

| 場所 | 内容 |
|------|------|
| `src/lib/ui/tutorial/tutorial-chapters-child.ts` + `getChildTutorialLabels` (ホーム) / `getChildPageGuideLabels` (ホーム以外) | 子供画面の ❓。押した画面の章を開く (#4864)。説明の無い画面では ❓ を出さない (06-UI設計書 §4.13.0) |
| `src/routes/**/_guide.ts` + `PAGE_GUIDE_LABELS` | 親管理画面 / marketplace の ❓ ページガイド (デモガイドツアーは #4679 で撤去済) |

**同期メカニズム**:
- **現状（別ロジック）**: UI も進行ロジックも独立
- 将来的に共通化を検討

**修正時チェック**:
- ナビ構造変更 → 両方のセレクタ更新が必要
- ページ追加 → 両方のステップ定義更新が必要

---

#### 6.4a セッションの user 識別子 2 種 (IdP の sub / アプリ DB の users.user_id) (#4643)

同じ「userId」という名前で **別物**が 2 つ流れる。片方を他方の場所に渡しても例外にならず、行が見つからないだけで静かに壊れるため、触るときは必ず対で確認する。

| 場所 | 内容 |
|------|------|
| `Identity.userId` (`src/lib/server/auth/types.ts`) | **IdP (Cognito) の sub**。同じメールでも通常ログインと Google 連携で別値になる |
| `AuthContext.userId` (同上) | **アプリ DB の `users.user_id`** (DB 生成 UUID)。memberships / invites / children / consents が参照するのはこちら |
| `CognitoAuthProvider.resolveMembership` | sub → アプリ user の**唯一の解決点** (email 経由。`users` は `email_lower` UNIQUE で 1 メール = 1 行) |
| `src/lib/server/auth/context-token.ts` | `userId` を context token に載せる。旧 token (userId 無し) は採用せず発行し直す |
| `requireAppUserId` (`src/lib/server/auth/guards.ts`) | route から `users.user_id` を取る唯一の入口 |
| `tests/unit/architecture/idp-sub-not-used-as-app-user-id.test.ts` | `src/routes` / `src/lib/server` の `identity.userId` 参照を検出する fitness function (log 用途のみ allowlist) |
| `infra/lib/auth-stack.ts` Google IdP `attributeMapping` | `email` + `email_verified` を写す。写さないと federated ユーザーの `email_verified` が false 固定になり、email 束縛招待が Google だけ常に拒否される |
| `normalizeEmailVerified` (`providers/cognito-jwt.ts`) | claim が boolean / 文字列どちらで載っても同じ判定にする |

#### 6.5 親 PIN gate (`/switch` modal + `/admin/*` middleware + reset + onboarding) (EPIC #2310 / #2353)

| 場所 | 内容 |
|------|------|
| `src/routes/switch/+page.svelte` | PIN modal UI (Dialog + PinInput primitive) + 「PINを忘れた方」link (#2353) |
| `src/routes/switch/+page.server.ts` `select` action | 子供モード切替時の cookie 明示削除 (構造的核心) |
| `src/routes/(parent)/admin/+layout.server.ts` | PIN gate middleware (未認証時 `/switch?pinRequired=1&next=…` redirect + sliding refresh) |
| `src/lib/server/services/parent-gate-session.ts` | 署名 cookie 発行 / 検証 / sliding refresh の SSOT |
| `src/routes/api/v1/parent-gate/setup/+server.ts` (#2992) | 初回 PIN 作成 endpoint (未設定 tenant のみ、設定済へは 403 `ALREADY_CONFIGURED`。成功で verify と同じ cookie 発行) |
| `src/routes/api/v1/parent-gate/verify/+server.ts` | PIN verify endpoint + cookie 発行 |
| `src/routes/api/v1/parent-gate/logout/+server.ts` | cookie 削除 endpoint |
| `src/lib/server/auth/session-cookies.ts` `LOGOUT_CLEARED_COOKIE_NAMES` (#4700) | アカウントログアウト (`/auth/logout` / `/auth/signout`) で破棄する cookie 一覧 SSOT (parent session を含む)。新しいセッション系 cookie を足したらここに追加 |
| `src/routes/api/v1/parent-gate/reset-verified/+server.ts` (#2993) | PIN reset (パスワード re-auth → setupPin + session 発行、cognito 専用) |
| `src/routes/auth/reset-pin/+page.svelte` + `+page.server.ts` (#2993) | PIN reset 1 画面 UI (パスワード + 新 PIN、cognito identity guard) |
| `src/lib/server/services/pin-operator-reset.ts` (#2994) | operator-level reset (`PARENT_PIN_RESET` env、冪等、local 専用)。hooks.server.ts が初回リクエストで評価 |
| `docs/runbooks/operator-pin-reset.md` (#2994) | 形態別 reset 手順 SSOT (docker / PaaS / sqlite3 / DynamoDB + unset 手順) |
| labels 層 (`#lib/domain/labels.ts`) `OYAKAGI_LABELS` / `PIN_RESET_LABELS` / `PIN_GATE_ONBOARDING_LABELS` (#2353) | 全文言 SSOT (atom 経由化、ADR-0045 §3.3 整合) |
| `src/lib/domain/terms.ts` `OYAKAGI_TERMS` (#2353 / #4698) | atom (おやカギコード / 桁数 `digits` = `PIN_LENGTH` 由来) |
| `src/lib/domain/constants/oyakagi.ts` `PIN_LENGTH` / `PIN_PATTERN` / `isValidPinFormat` (#4661 / #4698) | 桁数と形式の SSOT。ゲート UI / 全 PIN API / 設定画面 action / reset-pin / ラベル (`OYAKAGI_TERMS.digitRange`) が import (直書きは `oyakagi-pin-length-ssot.test.ts` + `pin-length-ssot-fitness.test.ts` が検出) |
| `src/lib/domain/constants/pin-reset-otp.ts` `PIN_RESET_OTP_LENGTH` / `PIN_RESET_OTP_PATTERN` (#4661) | 再設定メールの確認コード (6 桁) SSOT。**おやカギ本体の桁数とは別概念**なので混ぜない |
| `src/routes/(child)/+layout.server.ts` `loadPinGateOnboardingSeen` (#2353) | onboarding dialog 表示要否 (settings.pin_gate_onboarding_seen) |
| `src/routes/(child)/+layout.svelte` (#2353) | PIN gate 初心者導線 dialog (baby モード除外) |
| `src/routes/api/v1/settings/pin-gate-onboarding/+server.ts` (#2353) | onboarding 既読 persist endpoint |

**修正時チェック**:
- Cookie 名 `gq_parent_session` の追加変更は全 4 箇所同時更新 (service の `PARENT_SESSION_COOKIE_NAME` SSOT 経由で参照、文字列直書き禁止)
- timeout 値 (`INACTIVITY_TIMEOUT_MS=15min` / `MAX_SESSION_MS=24h`) 変更は ADR-0050 §4 + 14-セキュリティ設計書.md §4.3 と同期
- 新規 `/admin/*` ページ追加: middleware は layout で一括適用されるため個別 page 側の対応不要 (PIN gate は config-free)
- 新規 PO 系 endpoint で「子供モード切替時 cookie 破棄」相当ロジックが必要になった場合は `/api/v1/parent-gate/logout` を呼ぶ
- PIN reset 方式 (cognito=パスワード再入力 / local=operator reset) の変更は 14-セキュリティ設計書.md §4.3b〜4.4 + 06-UI設計書.md §4.6.2 + `runbooks/operator-pin-reset.md` + ADR-0050 §7 と同期
- onboarding dialog 文言変更は `PIN_GATE_ONBOARDING_LABELS` SSOT 経由 (Svelte 直書き禁止)
- PIN の桁数を変える場合は `PIN_LENGTH` (`constants/oyakagi.ts`) 1 箇所のみ変更し、ゲート UI / API / 設定画面 / ラベルに桁数リテラルを書かない (#4698、fitness function が検出)
- 既定値 5086 の案内は顧客可視 UI のどこにも出さない (#4698、`DEFAULT_PIN` は legacy local 照合専用)。setup 完了画面 / onboarding dialog は初回作成フロー案内 (#2992、`pinHintSuffix` / `dialogPinHint`)、設定画面は桁数 + 忘れた場合の導線 (`forgotHint`)、`/switch` PIN gate modal はヒント無し (#2353 設計欠陥 5)。SSOT: 14-セキュリティ設計書.md §4.3「おやカギコードの桁数 SSOT」「初期 PIN ヒント表示ポリシー」

---

#### 6.6 NUC (nuc-prod) vs SaaS (aws-prod) UI 分岐 (EPIC #2327 / nuc-saas-runtime-bifurcation.md)

| 場所 | 内容 |
|------|------|
| `src/hooks.server.ts` | `event.locals.runtimeMode` 解決 (ADR-0040 SSOT、既存) |
| `src/app.d.ts` | `App.Locals.runtimeMode` 型定義 (既存) |
| `src/routes/(parent)/admin/+layout.server.ts` | `data.runtimeMode = locals.runtimeMode` 配布 (#2328) |
| `src/routes/(parent)/admin/subscription/+page.svelte` | 薄ラッパー、`{#if data.runtimeMode === 'nuc-prod'}` 2 分岐 (#2331) |
| `src/lib/features/admin/components/NucLicensePanel.svelte` | NUC 専用 (Edition badge + 簡略 3 セクション、#2329) |
| `src/lib/features/admin/components/SaasLicensePanel.svelte` | SaaS 専用 (AWS 用 7 セクション、`planTier` SSOT 統一 + placeholder 削除、#2330) |

**同期メカニズム**:
- **現状 (集約)**: `locals.runtimeMode` を `+layout.server.ts` 1 箇所で `data` に配布、`+page.svelte` 1 箇所で 2 分岐
- **拡張時**: 他 admin route に NUC/SaaS 分岐が必要になったら同パターンを踏襲 (nuc-saas-runtime-bifurcation.md)

**修正時チェック**:
- `runtime-mode.ts` (ADR-0040) の値変更 → 全 panel の `{#if data.runtimeMode === ...}` を grep で全件確認
- panel 内で mode 分岐を散在させない (年齢帯 variant と同型のアンチパターン回避、`src/routes/CLAUDE.md` §年齢帯 variant)
- 共通ロジック (LICENSE_PAGE_LABELS 等) は labels 層 SSOT、NUC 専用 atom (NUC_EDITION_TERMS) は terms.ts に分離 (ADR-0045)
- 詳細: [docs/design/nuc-saas-runtime-bifurcation.md](nuc-saas-runtime-bifurcation.md)

---

### 🟢 優先度: 中 — スキーマ変更時に注意

#### 6.7 DB repo backend 3 実装 (sqlite / dsql / demo)

同じ repo interface を **3 つの backend が別々に実装**している。`DATA_SOURCE` で切り替わるため、
片方だけ直すと「開発では直っているが顧客が使う backend では壊れている」状態になる（実例 #4419:
`insertChild` の `uiMode` 既定値が 3 backend で 3 通りに割れ、**顧客が使う dsql が最も壊れていた**）。

| 場所 | 内容 |
|------|------|
| `src/lib/server/db/interfaces/` | repo interface（契約の SSOT） |
| `src/lib/server/db/sqlite/` | NUC local / dev（既定） |
| `src/lib/server/db/dsql/` | cloud (Aurora DSQL)。**`DATA_SOURCE=pglite` は同じ dsql repo を verbatim 再利用する**（pg 方言が同一のため、`src/lib/server/db/pglite/` は接続とバックアップだけを持つ） |
| `src/lib/server/db/demo/` | `DATA_SOURCE=demo`（ADR-0048）。非永続 fixture provider |
| `src/lib/server/db/factory.ts` | `DATA_SOURCE` による束ね口。ここに列挙されない repo はどの backend でも解決されない |

**同期メカニズム**:
- **facade / 列挙漏れ**: `tests/unit/architecture/db-facade-backend-parity.test.ts` が backend 間の欠落を検出
- **列の欠落**: `tests/unit/architecture/dsql-column-parity.test.ts`
- **既定値の割れ**: 型では捕まらないため、同種の既定値には fitness function を置く（実装例: `tests/unit/architecture/child-ui-mode-default-parity.test.ts` が 3 backend に実際に insert して既定値の一致と SSOT 由来を assert する）

**修正時チェック**:
- repo に関数を足す → interface + 3 backend + `factory.ts` の 4 箇所すべて
- 既定値 / null 許容 / 引数の型を変える → 3 backend で挙動を一致させ、一致を assert する test を同 PR で足す（`tests/CLAUDE.md` §backend 並行実装の整合性）

---

#### 7. シードデータ vs マイグレーション

| 場所 | 内容 |
|------|------|
| `tests/e2e/global-setup.ts` | E2E テスト用シードデータ |
| `tests/unit/helpers/test-db.ts` | ユニットテスト用 DB 初期化 |
| `drizzle/` | 本番マイグレーション |
| `src/lib/server/demo/demo-data.ts` | デモ用シードデータ |

**同期メカニズム**:
- **現状（手動）**: スキーマ変更 → シード 3 箇所を手動更新
- **Tier 2（#565 で予定）**: シード生成の一元化

**修正時チェック**:
- DB テーブル追加 → `tests/e2e/global-setup.ts` + `test-db.ts` + `demo-data.ts` 全て更新
- DB カラム追加 / 削除 → 上記 3 箇所 + 各種 integration テストの `CREATE TABLE` (`tests/integration/api/*.test.ts`, `tests/integration/services/*.test.ts`, `tests/unit/db/schema.test.ts`) 全て更新

##### 既知の並行ペア（DB スキーマ）

| 列 | SQLite schema | E2E setup ALTER | test-db.ts | demo-data.ts | 関連 Issue |
|----|--------------|-----------------|------------|--------------|-----------|
| `activities.priority` (#1755) | `src/lib/server/db/schema.ts` | `tests/e2e/global-setup.ts` (ALTER + must seed) | `tests/unit/helpers/test-db.ts` | `src/lib/server/demo/demo-data.ts` (must=はみがきした/おきがえした/おかたづけした) | #1755 (#1709-A) |
| `checklist_templates.kind` 削除 (#1755) | 同上（列削除済） | 同上（DROP COLUMN + DELETE WHERE 旧ルーチン枠レコード） | 同上（列なし） | 同上（kind プロパティ削除済 + 旧ルーチン枠テンプレート削除） | #1755 (#1709-A) |
| `child_activities` 並存（旧 `activities` と並列保持） (#2362 PR-3 / ADR-0055) | `src/lib/server/db/schema.ts` (`child_activities` table 追加、`childId NOT NULL ON DELETE CASCADE`) | `tests/e2e/global-setup.ts` (CREATE TABLE + 2 INDEX) | `tests/unit/helpers/test-db.ts` (CREATE TABLE) + `src/lib/server/db/create-tables.ts` (CREATE TABLE + 2 INDEX) | `src/lib/server/demo/demo-data.ts` (Phase 6 で各 child fixture 追加) | #2362 PR-3 (Phase 7 で旧 `activities` drop 予定) |
| `child_challenges` (#2362 PR-7 / ADR-0055、User §6、#2458 Path B sibling drop で旧 `sibling_challenges` / `sibling_challenge_progress` 物理撤去済 2026-05-26) | `src/lib/server/db/schema.ts` (`child_challenges` table のみ、`childId NOT NULL ON DELETE CASCADE` + `sourceTemplateId` で兄弟連動 group) | `tests/e2e/global-setup.ts` (CREATE TABLE + 3 INDEX) | `tests/unit/helpers/test-db.ts` (CREATE TABLE + 3 INDEX + ALL_TABLES に追加) | `src/lib/server/demo/demo-data.ts` (`DEMO_CHILD_CHALLENGES` 4 件 + 兄弟連動 demo group) | #2362 PR-7 + #2458 (Path B sibling drop 完了) |
| `checklist_templates` family master 化 (#2362 PR-5 Phase 1 / ADR-0055) | `src/lib/server/db/schema.ts` (`child_id` 列削除 + `tenant_id` 列追加 + `checklist_template_assignments` 中間 table 新規) | `tests/e2e/global-setup.ts` (Phase 1 で migration 実装済) | `tests/unit/helpers/test-db.ts` (同上) | `src/lib/server/demo/demo-data.ts` (`DemoLegacyChecklistTemplate` 局所拡張型 + demo-repo で family scope view 変換) | #2362 PR-5 Phase 2 (#2481、admin UX / 子供画面 / E2E 整備) |
| `stripe_webhook_events` (#2641 / Phase 5 子 3 / Phase 7 PR-1) | `src/lib/server/db/schema.ts` (新規 table + 2 index、`stripeWebhookEvents`) + `src/lib/server/db/create-tables.ts` (CREATE TABLE + 2 INDEX) + `src/lib/server/db/migration/lazy-startup-migrations.ts` (`migrateBillingPhase6` で旧 production DB に新規作成、idempotent) | `tests/e2e/global-setup.ts` (CREATE TABLE + 2 INDEX) | `tests/unit/helpers/test-db.ts` (CREATE TABLE + 2 INDEX + `ALL_TABLES` に追加) | `src/lib/server/db/sqlite/webhook-event-repo.ts` + `src/lib/server/db/dsql/webhook-event-repo.ts` + `src/lib/server/db/demo/webhook-event-repo.ts` (in-memory `Map<string, WebhookEventRecord>`) | #2641 (Phase 5 子 3 webhook 冪等性) + #2675 (Phase 6 子 3 DB migration plan) + #2685 (Phase 7 PR-1) |
| `archived_reason` enum 3 値 (#2642 / Phase 5 子 4 / Phase 7 PR-1 / **PR-2a #2688 で drizzle enum + repo 型強制適用済**) | `src/lib/server/db/schema.ts` 4 location (`children:45` / `activities:79` / `child_activities:123` / `checklist_templates:448`、**PR-2a #2688 で `text('archived_reason', { enum: ARCHIVED_REASONS })` 適用済**) + `src/lib/domain/archive-types.ts` (SSOT、`as const` array + `ArchivedReason` 型 + `getRetentionDays`) + `src/lib/server/db/migration/lazy-startup-migrations.ts` (`migrateBillingPhase6` で既存 NULL row を `'downgrade_user_selected'` で補充、4 location × idempotent + 列存在 guard) | `tests/e2e/global-setup.ts` (NULL 補充 UPDATE 追加、4 location) | `tests/unit/helpers/test-db.ts` (CREATE TABLE 4 location は既存、列定義は `archived_reason TEXT`、enum 制約は drizzle schema 経由) + `src/lib/server/db/create-tables.ts` (同上) | **PR-2a #2688 で 3 backend 同期型強制完了**: `src/lib/server/db/sqlite/{child,activity,child-activity,checklist}-repo.ts` + `src/lib/server/db/dsql/{child,activity,child-activity,checklist}-repo.ts` + `src/lib/server/db/demo/{child,activity,child-activity,checklist}-repo.ts` 全 12 file の `archive*` / `restoreArchived*` 引数を `reason: string` → `reason: ArchivedReason` 型強制 + 3 facade (`activity-repo.ts` / `child-repo.ts` / `checklist-repo.ts`) + 2 caller (`resource-archive-service.ts` / `downgrade-service.ts`) の型注釈同期 | #2642 (Phase 5 子 4 archive 統合) + #2675 (Phase 6 子 3 DB migration plan) + #2685 (Phase 7 PR-1) + **#2688 (Phase 7 PR-2a)** |

###### `child_activities` per-child instance への移行 (#2362 PR-3 / ADR-0055)

旧 `activities` table (family-wide master + age filter) は Phase 7 で drop 予定。それまでは並存:

- **schema**: 旧 `activities` table + 新 `child_activities` table が並存。FK 切替 (`activity_logs.activity_id` → `child_activity_id` 等 4 件) も Phase 7
- **services**: `activity-import-service.ts` は `options.childIds` 受領 (後方互換維持)、`child-activity-copy-service.ts` 新規 (SRP)。`Activity` 型 / `IActivityRepo` interface は並存
- **routes**: `/admin/activities` は per-child UX (子供別タブ + ChildSelectionDialog auto-open + copy / bulk)。`/marketplace/[type]/[itemId]` activity-pack は admin redirect 動線 (CWE-598 排除、Phase 5)
- **demo**: `child_activities` fixture (per-child instance) を Phase 6 で各 child に追加。旧 `activities` fixture も並存
- **Phase 7 で実施**: 旧 `activities` drop + `Activity` / `IActivityRepo` 削除 + FK 切替 + 86 test files signature 追従

###### `child_challenges` per-child instance への移行 (#2362 PR-7 / ADR-0055、User §6)

旧 `sibling_challenges` (family-wide + 別 `sibling_challenge_progress` table、全 child を自動 enroll) は **#2458 (Path B sibling drop、本 PR、2026-05-26) で物理撤去完了**。child_challenges 単独経路:

- **schema**: 旧 `sibling_challenges` / `sibling_challenge_progress` table 撤去済、`child_challenges` table のみ
- **services**: `child-challenge-service.ts` のみ (`child-challenge-copy-service.ts` は #3195 で親手動 copyToSiblings 撤去に伴い削除、repo interface の `copyAcrossChildren` は #3213 cleanup で整理)。`sibling-challenge-service.ts` / `sibling-challenge-repo.ts` facade / 3 backend 実装 / `ISiblingChallengeRepo` interface / `SiblingChallenge*` 型は #2458-B (PR #2488) + Path B sibling drop で完全撤去
- **routes**: `/admin/challenges` は per-child instance の閲覧 + 子供別タブ + 兄弟連動表示 (SiblingChallengeComparison.svelte)。**#3195 (EPIC #3193)**: アプリ自動生成一本化に伴い親手動作成 / 一括追加 / cross-child copy / marketplace challenge-set import を撤去し閲覧専用化、child_challenges はアプリ週次自動生成 (`sourceTemplateId='auto:weekly'`) で埋める
- **子供画面 (#2458-B caller migration)**:
  - `(child)/[uiMode]/home` + `(child)/[uiMode]/(character)/history` は `getActiveChildChallengesWithSiblings(childId, tenantId)` で per-child instance + 同 group key 兄弟連動情報 (`siblings[]`) を取得。**group key = `sourceTemplateId ?? 'manual'` + 内容 (title) + 期間 (start::end) の 3 点一致** (#4689)。内容を含めるのは、週次自動生成が子供ごとに別内容なのに `sourceTemplateId='auto:weekly'` を共有するため — 含めないと別内容が 1 group になり `allCompleted` が兄弟全員の達成に依存して達成した子に祝福が出ない。admin 集計 (`getChallengeGroupsForAdmin`) も同一の `resolveGroupKey` を使う
  - チャレンジ対象表示は `ChildChallengeWithSiblings` 型 (自身の `currentValue` / `targetValue` / `rewardClaimed` / `completed` + `siblings[]` で他兄弟進捗 + `allCompleted` 判定) を読む。#3333 で独立横長 `ChallengeBanner.svelte` を撤去し、対象は `CategorySection.svelte` ヘッダーのカード演出バッジ (`challenge-target-badge`) + インライン進捗へ統合。`SiblingCelebration.svelte` は group 完了 (`allCompleted`) の祝福を担う。同内容の兄弟がいない group (= 週次自動生成の既定) では見出しを本人向け (`celebrationTitleSolo`) にし兄弟一覧を出さない (#4689)
  - `claimChallengeReward` action は `claimChildChallengeReward(challengeId, childId, tenantId)` を呼ぶ (per-child instance の `rewardClaimed` flip + 自分のみ tenant-scoped point ledger 加算)
- **setup wizard (#2458-B)**: `/setup/challenges` は preset 選択 → `getAllChildren` で全 child 取得 → `buildPerChildTargets` で age-adjusted target 計算 → `createChildChallengesBulk` で全 child に同 spec instance を bulk insert (sourceTemplateId = `setup-preset:<presetId>` で admin 兄弟連動表示)
- **demo**: `DEMO_CHILD_CHALLENGES` 4 件 fixture (3 件は `sourceTemplateId: 'challenge-100pt'` を共有して兄弟連動表示 demo、1 件は個別)
- **兄弟連動 UI 工夫 (User §6)**: 同じ `sourceTemplateId` (または `title + startDate + endDate`) を共有する per-child instance を admin/challenges + 子供 home / history で group 表示。SiblingChallengeComparison は admin 画面でのみ使用。子供 home は対象を `CategorySection` カード演出バッジで表示し、兄弟進捗は全員完了時の `SiblingCelebration` で集約表示 (ADR-0012 Anti-engagement 整合: 独立横長 banner なし・連続演出なし、#3333)。個別完了の per-child ごほうび受取は home のコンパクト受取カード (`challenge-reward-claim-card`、#2488 must-1) で担保
- **LP 整合性 (ADR-0013)**: LP / pricing / faq の「チャレンジ」訴求は per-child 体験ベース (「自分から目標を立てる」「ウィークリーチャレンジ」) のため per-child 化と既に整合済み。LP 文言修正不要
- **family-only gate**: 既存の `tier !== 'family'` server-side gate は本 PR では維持

---

#### 7b. marketplace プリセット → labels / import / setup フロー (#1758 / #1709-D)

`src/lib/data/marketplace/activity-packs/*.json` の `mustDefault` 候補と、UI / import service / setup フローでの参照は同期させること。`mustDefault` の意味は #1755 で導入された `activities.priority='must'` と整合している必要がある。

**並行実装ペア**:

| 場所 | 内容 | 技術 |
|------|------|------|
| `src/lib/data/marketplace/activity-packs/*.json` (12 件) | `mustDefault: true/false` フラグを持つ活動 | JSON |
| `src/lib/domain/activity-pack.ts` | `ActivityPackItem.mustDefault?: boolean` 型 | TypeScript |
| `src/lib/domain/marketplace-item.ts` | `ActivityPackPayload.activities[].mustDefault?` 型 | TypeScript |
| `src/lib/server/services/activity-import-service.ts` | `ImportActivitiesOptions.applyMustDefault` で `priority='must'` 制御 | TypeScript |
| `src/routes/setup/packs/+page.{svelte,server.ts}` | setup フローのチェックボックス + must Badge | Svelte / TS |
| labels 層 (`#lib/domain/labels.ts`) | `SETUP_PACKS_LABELS.mustDefault*` | TypeScript |

**同期メカニズム**: 静的型チェック (`svelte-check`) と `tests/unit/services/activity-import-service.test.ts` の `#1758` セクション + E2E `tests/e2e/admin-activities-import-marketplace.spec.ts` (marketplace → `?import=` → ChildSelectionDialog の正規経路) で検証。

**修正時チェック**:
- 新しい mustDefault 候補を JSON に追加 → import-service テストで該当パターンが網羅されているか確認
- mustDefault のラベル/Badge 文言を変更 → labels 層 (`SETUP_PACKS_LABELS`) の SSOT 経由で一元修正（setup / ChildSelectionDialog）
- `priority` enum を拡張するなら `activities.priority` schema (#1755) と整合チェック

#### 7c. checklist 系 marketplace の純化 (#1758)

`src/lib/data/marketplace/checklists/` は **持ち物純化** された:

- 旧 `morning-* / evening-* / weekend-*` × 4 年齢 = 12 件削除
- 残るのは `event-field-trip` / `event-pool` / `event-school-start` の **3 件のみ**
- routine 系の役割は `activity-pack mustDefault` → `activities.priority='must'` に移管

**同期するファイル**:
- `src/lib/data/marketplace/index.ts` の import 文 / `allItems` 配列
- `docs/design/marketplace-preset-checklist-audit.md` (3 件のみに整理済)
- E2E spec: `tests/e2e/setup-marketplace-must.spec.ts` で 3 件のみ確認

#### 7d. marketplace reward-set 一括追加 (#2136 MP-1 / #2366 ADR-0052 Strategy 移行)

`src/lib/data/marketplace/reward-sets/*.json` の reward-set 10 件は **マーケットプレイス詳細ページ + admin/rewards 画面 + setup wizard の 3 箇所**から一括取込でき、`special_rewards.sourcePresetId` (#1254 G1) で重複検知される。

**#2366 (ADR-0052)**: callsite 3 箇所は `#lib/marketplace/dispatchImport({ typeCode: 'reward-set', ... })` 経由に統一済 (Strangler Fig)。旧 `reward-set-import-service.ts` は @deprecated marker 経由で 1 release 並行稼働 (新 Strategy の内部 callee として参照)。`requiresChildId=true` が Registry に表明されており、#8 UnifiedImportHub の子供選択 UI 統合基盤。

**#2362 PR-4 (ADR-0055)**: per-child 取込 fan-out + 兄弟共通化 UX 整備 + marketplace 詳細から child 排除 (CWE-598)。`narrowChildContext` で discriminated union (`child-selection` / `legacy-single`) に narrow、`importRewardSetToChildren` で複数 child 同時 fan-out。admin 側 `ChildSelectionDialog` auto-open + 「他の子供から copy」(`copyChildRewardsToSibling` / `copyChildRewardsToSiblings`) で運用フロー完成。詳細動線は [marketplace-import-flow.md](marketplace-import-flow.md) §3.2 reward-set 節参照。

**並行実装ペア**:

| 場所 | 内容 | 技術 |
|------|------|------|
| `src/lib/data/marketplace/reward-sets/*.json` (10 件) | reward-set preset (title / points / icon / category / description) | JSON |
| `src/lib/domain/marketplace-item.ts` | `RewardSetPayload` 型 | TypeScript |
| `src/lib/marketplace/schemas/reward-set-schema.ts` (#2364) | Valibot `RewardSetPayloadSchema` (validation SSOT) | TypeScript |
| `src/lib/marketplace/strategies/reward-set-strategy.ts` (#2366) | `ImportStrategy<RewardSetPayload>` 実装 (parse / preview / apply、childId/presetId 必須) | TypeScript |
| `src/lib/marketplace/types/reward-set.ts` (#2366) | Registry 登録 (`requiresChildId: true`) | TypeScript |
| `src/lib/server/services/reward-set-import-service.ts` (@deprecated #2366) | `previewRewardSetImport` / `importRewardSet` (Strategy 内部 callee として並行稼働) | TypeScript |
| `src/routes/marketplace/[type]/[itemId]/+page.server.ts` | reward-set 詳細ページ CTA、`dispatchImport` 経由 | TypeScript |
| `src/routes/(parent)/admin/rewards/+page.server.ts` | 「マーケットプレイスから一括追加」、`dispatchImport` 経由 | TypeScript |
| `src/routes/setup/rewards/+page.server.ts` | setup wizard step 2、`dispatchImport` 経由 | TypeScript |
| labels 層 (`#lib/domain/labels.ts`) | `MARKETPLACE_LABELS.detailCtaImportUnified` (取込 4 type 共通 CTA) / `detailCtaImportRewardSignedOut` / `REWARDS_LABELS.marketplace*` | TypeScript |
| `src/lib/server/db/schema.ts` | `special_rewards.sourcePresetId` (#1254 G1) | Drizzle |

**同期メカニズム**: `tests/unit/marketplace/strategies/reward-set-strategy.test.ts` (#2366、23 シナリオ + dispatcher integration) + `tests/unit/services/reward-set-import-service.test.ts` (15 シナリオ、Strangler Fig 並行) + E2E `tests/e2e/marketplace-reward-set-import.spec.ts` (5 シナリオ) + `tests/e2e/admin-rewards-import-marketplace.spec.ts` (#2366 admin 動線) で検証。

**修正時チェック**:
- 新しい reward-set を追加 → import-service テスト + E2E で itemId を網羅
- 重複検知ロジック (`sameSourceTitles`) 変更 → unit テスト 3 件 (「同一 preset 同一 title」/「別 preset 同名」/「sourcePresetId=null 手動 reward」) で誤検知ガード
- reward の即時付与（grant）と一括取込（import）の区別: 一括取込は **point 加算しない**（"候補登録"）。grant は `insertPointEntry` を呼ぶ
- **backup/restore (#3079) の重複検知は #3168 で冪等化済** (`dedupMode='content'`)。restore は `source_preset_id` 非依存で **(title+points) を全既存 reward と照合**し、既存と一致する reward は skip する (`reward-set-import-service.ts` `buildRewardDuplicateMatcher`、restore action `admin/rewards/+page.server.ts` が `ctx.dedupMode='content'` を注入)。これにより populated tenant へ自分のバックアップを復元しても二重化しない。**marketplace preset 取込は `'preset-scope'` (既定) のまま** (#1254 G1 = 手動 reward を preset が clobber しない意図的設計、`reward-set-import-service.test.ts` の preset-scope ケースで pin)。checklist 個別 restore (#3085) は name 一致 dedup で元々冪等 (影響なし)。
  - **#3163 worker DB 汚染との関係**: #3168 以前は restore が seed reward (`source_preset_id=NULL`) を複製 INSERT し、共有 worker DB を汚染して後続 `child-shop-exchange` が同一 reward の 2 枚目カードを検出していた。#3168 の冪等化で本番側を根治、`admin-backup-restore.spec.ts` の afterEach sentinel 除去 (#3163/#3167) は defense-in-depth として併存。**reward 陳列 (child shop) は DB 行と 1:1 描画のため、行重複 = カード重複に直結する**点は不変 (seed/陳列ロジック変更時の点検観点)。

#### 7e. marketplace challenge-set 一括追加 (#2297, EPIC #2294 ③ — #2896 で marketplace 陳列廃止)

> **#2896 (2026-06-11 PO 判断)**: marketplace を活動 / ごほうび / チェックリストの 3 type に絞る方針に伴い、challenge-set は陳列対象外とし唯一の production preset (日本年間行事パック) を廃止した (JSON は `tests/fixtures/marketplace/challenge-sets/` へ移管し schema 互換検証を継続)。以下のペア表は型 / schema / Registry 登録の互換維持のため残置するが、marketplace 経由のチャレンジ取込動線は撤去済。チャレンジ機能本体は #3193/#3195/#3238 で**自動生成一本化**され、旧「自作」(手動作成フォーム) 経路は撤去済。`/admin/challenges` は auto-challenge の閲覧（読み取り専用）として保持。陳列方針・顧客価値は [44-チャレンジ設計書.md](44-チャレンジ設計書.md) を参照。残置物（型 / schema / Registry 登録 / `UnifiedImportHub` challenge-set 分岐 / fixture / 非陳列回帰 spec）の撤去終了条件は [docs/DESIGN.md §10](../DESIGN.md)「challenge-set 残置物の存続 / 撤去終了条件」が SSOT（challenge-set を `MarketplaceItemType` から正式に外す決定時に同一 PR で一括撤去、#3442）。

`src/lib/domain/marketplace-item.ts` の `ChallengeSetPayload` 等は **マーケットプレイス詳細ページ → /admin/challenges 画面**の動線（現在は廃止）で一括取込されていた。`MarketplaceItemType` を 4 → 5 type に拡張した実装。

**並行実装ペア (`MarketplaceItemType` 拡張時の同期対象)**:

| 場所 | 内容 | 技術 |
|------|------|------|
| `src/lib/domain/marketplace-item.ts` | `MarketplaceItemType` enum + `MarketplacePayloadMap` + `MARKETPLACE_TYPE_LABELS` + `MARKETPLACE_TYPE_ICONS` + 新規 `ChallengeSetPayload` interface | TypeScript |
| `tests/fixtures/marketplace/challenge-sets/*.json` | challenge-set の schema 互換検証用 fixture（`src/lib/data/marketplace/` 配下に配信 preset は無い = 陳列されない） | JSON |
| `src/lib/data/marketplace/index.ts` | `allItems` 配列 + `getMarketplaceCounts` + `countPayloadItems` | TypeScript |
| `src/routes/marketplace/+page.svelte` | `typeKeys` 配列 (5 type) + grid-cols mobile 2 列 / SP 3 列 / desktop 5 列 | Svelte |
| `src/routes/marketplace/[type]/[itemId]/+page.server.ts` | `VALID_TYPES` 配列 | TypeScript |
| `src/routes/marketplace/[type]/[itemId]/+page.svelte` | （#3277 で除去済）旧: challenge-set 詳細「使ってみる」CTA → `/admin/challenges?marketplace-import=<id>` 遷移。現在 CTA は到達不能化（型/schema 互換残置のみ） | Svelte |
| `src/routes/(parent)/admin/challenges/+page.{svelte,server.ts}` | （#3195 で読み取り専用化）旧: `marketplace-import` query 受取 + `?/importMarketplaceChallengeSet` form action。現在 query 非処理・取込 action 撤去済（自動生成一本化、`/admin/challenges` は閲覧のみ） | Svelte / TS |
| labels 層 (`#lib/domain/labels.ts`) | `MARKETPLACE_LABELS.detailIncludedChallenges` / `detailCtaImportChallengeSet*` | TypeScript |

**同期メカニズム**: `tests/unit/domain/marketplace-items.test.ts` で type enum 完全性確認 + `tests/e2e/marketplace-challenge-set-import.spec.ts` で **challenge-set が marketplace に陳列されない（非取込）回帰**を検証（#2896 で取込フローは撤去、旧「詳細 → admin 遷移 → 一括追加」検証から転換）。

**AN-5 補強 (#2180 観察 4 #2297 関連)**: `MarketplaceItemType` 拡張時は以下を全件触ること:
1. `marketplace-item.ts` enum + Payload interface + LABEL/ICON 4 箇所
2. `marketplace/index.ts` の `countPayloadItems` + `getMarketplaceCounts`
3. `routes/marketplace/+page.svelte` `typeKeys` + grid-cols
4. `routes/marketplace/[type]/[itemId]/+page.server.ts` `VALID_TYPES`
5. `routes/marketplace/[type]/[itemId]/+page.svelte` 表示 block + CTA block
6. import 先 admin 画面 (`/admin/<type-target>`) に query param 受取り + preview UI + form action

**修正時チェック**:
- 新しい challenge-set preset 追加 → `marketplaceImport` 先のチャレンジ展開ロジック (`_expandChallengeSetDates`、SvelteKit `+page.server.ts` の予約 export 制約により `_` 接頭辞) で当該 monthDay/durationDays が正しく実日付に展開されるか単体確認
- `MarketplaceItemType` enum 追加時は本表 6 項目全件のうち 1 つでも漏れると svelte-check or runtime で fail する設計

---

#### 7f. /admin/settings 7 グループ child routes (#2319 / #2320-2324 / #3954)

旧 `/admin/settings/+page.svelte` (2059 行メガファイル、15 sections) を **SvelteKit child routes 6 グループに分割** (案 2 採用、Material Design / Apple HIG / NN/G Common Region 原則整合)。`accountDelete` (account 内) と `clear` (data 内) は **GitHub Danger Zone パターン** (赤枠 + ページ最下部 + 3-step 確認) を共通適用。**#3954 で `rules` を 7 番目のグループとして追加** (分割時にどのグループにも割り当てられず、hub / サブナビ / ページガイドの 3 箇所すべてから欠落したまま残っていた)。

**並行実装ペア (settings UI 修正時の同期対象)**:

| 場所 | 内容 | 技術 |
|------|------|------|
| `src/routes/(parent)/admin/settings/+layout.svelte` | 7 グループへのサブナビ (mobile 横スクロール対応) | Svelte |
| `src/routes/(parent)/admin/settings/+page.svelte` | hub page (7 グループへのカード型ナビ + grace バナー) | Svelte |
| `src/routes/(parent)/admin/settings/+page.server.ts` | 空 load (各 child route が独自に load) | TypeScript |
| `src/routes/(parent)/admin/settings/account/+page.{svelte,server.ts}` | OYAKAGI / logout / accountDelete (Danger Zone) | Svelte / TS |
| `src/routes/(parent)/admin/settings/activities/+page.{svelte,server.ts}` | decay / point / defaultChild / sibling | Svelte / TS |
| `src/routes/(parent)/admin/settings/notifications/+page.{svelte,server.ts}` | notification (1 section、軽量) | Svelte / TS |
| `src/routes/(parent)/admin/settings/data/+page.{svelte,server.ts}` | data / cloud / clear (Danger Zone) | Svelte / TS |
| `src/routes/(parent)/admin/settings/rules/+page.{svelte,server.ts}` | ごほうび交換の承認要否 (#3339 `reward_auto_approve`) / bonus rule-preset ON・OFF (#2138 MP-3)。**#2320 の分割対象外だった既存 route で、#3954 まで導線 3 箇所すべてから欠落していた** | Svelte / TS |
| `src/routes/(parent)/admin/settings/support/+page.{svelte,server.ts}` | founderInquiry / feedback / appInfo | Svelte / TS |
| labels 層 (`#lib/domain/labels.ts`) | `SETTINGS_LABELS` (hub / Danger Zone) + `SETTINGS_NAV_LABELS` (新規、サブナビ専用) | TypeScript |
| `src/lib/data/setup-defaults-activities.ts` | activities グループ sensible defaults (setup hard-code 代替案 A、rule-preset 集約代替案) | TypeScript |
| `src/routes/setup/activities-defaults/+page.{svelte,server.ts}` | setup 任意 step (rules → activities-defaults → challenges 順、skip 可) | Svelte / TS |
| `src/lib/server/services/setup-funnel-service.ts` | `setup_activities_defaults_applied/skipped` イベント追加 | TypeScript |
| `src/lib/features/admin/push-subscription.ts` | `unsubscribeFromPush` を `_unsubscribeFromPush` から public export rename (notifications/+page.svelte の onMount 内動的 import 用) | TypeScript |

**同期メカニズム**:
- hub page から各 child route へのナビは hub の `groupCards` 配列 + `+layout.svelte` の `navItems` 配列の 2 箇所に書く。**欠落の検出は `tests/unit/routes/settings-hub-coverage.test.ts` が行う** — `settings/` 配下の実 route dir を FS 走査し、`[S1]` 両配列の網羅 / `[S1b]` 並び順一致 / `[S2]` 死にリンク / `[S3]` 陳腐化した除外 / `[S4]` rules の実名固定 を assert する (#3954)
  - **#3954 まで、この「早期検出」は文書上の主張だけで実体が無かった**。実在しなかったため `settings/rules` が両配列から抜けたまま残り、オーナーの問い合わせで初めて発覚した。上記 test がその実体である
- ページガイド (`PAGE_GUIDE_LABELS.adminSettings.steps['settings-hub']`) はカードを枚数と順序で列挙するため、**カードを増減したらガイドも同時に直す**。件数の一致は同 test の `[S5]` (列挙件数) / `[S6]` (title・what の「N つ」) が assert する (#3954)
- e2e `tests/e2e/admin-settings-export-gate.spec.ts` / `account-deletion.spec.ts` / `founder-inquiry.spec.ts` / `import-verify-dialog.spec.ts` / `plan-{free,standard,family}.spec.ts` は新 path (`/admin/settings/<group>`) でアクセス。レガシー URL マッピングは設けない (hub から個別ページへの link が機能するため)

**修正時チェック**:
- 新規 settings section 追加時はどの child route に属するか判断し、該当 child route の `+page.svelte` と `+page.server.ts` 双方を更新
- hub page のカードと `+layout.svelte` サブナビにも追加 (`SETTINGS_NAV_LABELS` と `SETTINGS_LABELS.group<Name>Title/Desc` を新設)
- **ページガイドの `settings-hub` step (件数 + 上→下の列挙) も同時に更新する** — ここが古いと、カードを足してもガイドに従う保護者はそのカードの存在を知らないままになる (#3954 / #2905 と同 class)
- Danger Zone セクションを追加する場合は account / data の既存実装 (`.danger-zone` CSS + 3-step) を 1:1 で踏襲

---

#### 8. 設計書 vs 実装

| 場所 | 内容 |
|------|------|
| `docs/design/07-API設計書.md` | API 仕様 |
| `docs/design/08-データベース設計書.md` | DB スキーマ |
| `docs/design/06-UI設計書.md` | UI 設計 |
| 実装コード | 実体 |

**同期メカニズム**:
- **現状（手動）**: チケット完了時に設計書更新チェック

---

#### 9. プラン機能リスト

| 場所 | 内容 |
|------|------|
| `src/lib/domain/plan-features.ts` | **SSOT**（#762 で新設）— 料金カード・管理画面ハイライト・Welcome解放機能 |
| `src/lib/server/services/plan-limit-service.ts` | 機能制限のブール値フラグ定義（`PLAN_LIMITS`） |
| labels 層 (`#lib/domain/labels.ts`) | `FEATURE_LABELS`（機能名の SSOT） |
| `src/routes/pricing/+page.svelte` | 料金プラン画面 |
| `src/routes/(parent)/admin/subscription/+page.svelte` | 管理画面プラン購入カード (デモ Lambda 環境では `DATA_SOURCE=demo` env でモック動作、ADR-0048) |
| `src/lib/features/admin/components/PremiumWelcome.svelte` | アップグレード完了ダイアログ |
| `site/index.html`, `site/pricing.html`, `site/pamphlet.html` | LP のプラン情報（手動同期） |

**同期メカニズム**:
- アプリ側 TS/Svelte コンポーネントは `plan-features.ts` を必ず import
- プラン機能追加時は `plan-limit-service.ts` の `PLAN_LIMITS` ブール値フラグと連動
- **LP 側の drift 自動検知は無い (#4420)**: `npm run lint:parallel` から呼ばれていた専用 script は #4322 で削除済み。旧仕様は `site/pricing.html` 全 feature 完全一致（strict）/ `site/index.html`, `site/pamphlet.html` 少なくとも 1 feature 一致（loose）/ 価格数値部の全ファイル一致だったが、現状は機械強制が無い（レビューで担保する）

**修正時チェック**:
- [ ] プラン機能追加 → `plan-features.ts` の該当プラン配列に追加
- [ ] 機能フラグ追加 → `plan-limit-service.ts` の `PLAN_LIMITS` にブール値を追加
- [ ] ラベル追加 → labels 層の `FEATURE_LABELS` (定義ファイルは IDE の定義ジャンプで引く) に追加
- [ ] ユニットテスト（`tests/unit/domain/plan-features.test.ts`）の期待値を更新
- [ ] LP 側（`site/*.html`）を更新 → `npm run lint:lp-plan-sync` で確認

---

#### 10. 年齢・誕生日 (age / birthDate / uiMode) (#1378)

| 場所 | 内容 |
|------|------|
| `child.birthDate` / `child.age` / `child.uiMode` / `child.uiModeManuallySet` | DB カラム（SSOT 優先度: birthDate > age > uiMode） |
| `src/lib/domain/validation/age-tier.ts` | `getDefaultUiMode(age)` / `recalcUiMode()` — uiMode 導出ロジック |
| `src/lib/server/services/child-service.ts` | `editChild()` — `uiModeManuallySet` を考慮した `recalcUiMode()` 呼出し |
| `src/lib/server/services/birthday-bonus-service.ts` | `calculateAge()` / `claimBirthdayBonus()` — age 更新 + uiMode 再計算 |
| `src/routes/(parent)/admin/children/+page.server.ts` | 子供登録・更新フォームの age/birthDate バリデーション |
| `docs/design/26-ゲーミフィケーション設計書.md §13` | 仕様 SSOT |

**同期メカニズム**:
- `birthDate` が変化した場合は必ず `calculateAge(birthDate)` で age を再計算し、`recalcUiMode()` で uiMode も更新する
- `uiModeManuallySet = 1` (保護者が明示設定) の場合は age 変更時も uiMode を維持する。`recalcUiMode()` がこの判断を担う（#1382, PR #1463 実装済み）
- 誕生日ボーナス claim 時は `uiModeManuallySet` に関わらず uiMode を上書きする（設計ポリシー: 誕生日は成長の節目）

**修正時チェック**:
- [ ] birthDate / age バリデーション変更 → `children/+page.server.ts` と `birthday-bonus-service.ts` の両方を確認
- [ ] `getDefaultUiMode` の年齢境界変更 → `age-tier.ts` 1 箇所（副作用: 全 child の uiMode が次回更新時に変化する）
- [ ] `uiModeManuallySet` ロジック変更 → `age-tier.ts` の `recalcUiMode()` と `child-service.ts` の `editChild()` の両方を確認
- [ ] age 自動インクリメント変更 (#1381) → `age-recalc-service.ts` + `schedule-registry.ts` + `+server.ts` の 3 ファイルが協調。uiMode 更新ロジック変更時は `birthday-bonus-service.ts` の担当外ポリシー（§13.9）と照合すること

#### 11. 法的文書 (privacy / terms) — LP-truth 例外 (#1638 / #1590)

| 場所 | 内容 |
|------|------|
| `site/privacy.html` | プライバシーポリシー（外部送信規律 / 未成年者取扱い / 域外移転等を含む） |
| `site/terms.html` | 利用規約（卒業概念 / 未成年者の利用等を含む） |
| labels 層 (`#lib/domain/labels.ts`) `LEGAL_LABELS` | 法律用語のキー語彙（privacy / terms との一致を CI 検証していた専用 script は #4322 で削除済み。CI 検証は無い、レビューで担保する、#4420） |
| `src/lib/server/services/consent-service.ts` `CURRENT_TERMS_VERSION` / `CURRENT_PRIVACY_VERSION` | 規約改訂日。本ファイルで上書きすると次回ログイン時に再同意フローへ自動誘導 |
| `src/routes/auth/signup/+page.svelte` | 同意チェックボックス（agreedTerms / agreedPrivacy / agreedCrossBorder の 3 つすべて必須） |
| `src/routes/legal/privacy/+page.server.ts` | 既存の `301` redirect 維持（LP-truth ADR-0013 整合 — アプリ側プラポリは LP の真実を SSOT として参照する） |
| `docs/design/14-セキュリティ設計書.md §8.5 / §8.6 / §8.7` | 設計書側の根拠 |

**例外的扱いの理由**: ADR-0013（LP-truth）で「LP は実装を SSOT として参照する」とした原則の例外として、法的文書は性質上 SSOT 化が不要で `site/privacy.html` / `site/terms.html` を直接編集する。以前は `LEGAL_LABELS` のキー用語が両文書に出現することを CI 検証していたが、その script は #4322 で削除済み。文言ドリフトの検出は無い（レビューで担保する、#4420）。

**修正時チェック**:
- [ ] privacy.html / terms.html を変更 → `CURRENT_TERMS_VERSION` / `CURRENT_PRIVACY_VERSION` を改訂日付に更新（同意済みユーザーへの再同意フロー誘導）
- [ ] 法律用語を新規追加 → `LEGAL_LABELS` に追加し、両文書 (`site/privacy.html` / `site/terms.html`) にも出現することを目視確認すること（coverage 検証の機械強制は無い）
- [ ] 同意チェックボックス追加 → `signup/+page.svelte` の `canSubmit` / `submitBlockReason` に反映 + E2E テスト追加
- [ ] 設計書 14 の §8.5 / §8.6 / §8.7 と整合維持（電気通信事業法 §27の12 / 個情法 §28 / 未成年者取扱い）

#### 12. メール通知系 (trial / lifecycle / weekly-report) (#1601)

| 場所 | 内容 | 規律 |
|------|------|------|
| `src/lib/server/services/trial-notification-service.ts` | トライアル終了 3 日前 / 1 日前 / 当日通知 | システム通知扱い（年 6 回マーケ枠の対象外） |
| `src/lib/server/services/lifecycle-email-service.ts` (#1601) | 期限切れ前リマインド (30/7/1日前) + 休眠復帰 (90日) | マーケ扱い（年 6 回上限内、List-Unsubscribe必須、親宛のみ） |
| `src/lib/server/services/report-service.ts` | 週次活動レポート | 親宛のみ。opt-in (#1601 では枠外) |
| `src/lib/server/services/email-service.ts` | SES 送信コア + テンプレート | `sendEmail({ listUnsubscribeUrl })` 指定で SendRawEmailCommand を使い List-Unsubscribe ヘッダを付与 (RFC 8058) |
| `src/lib/server/services/marketing-email-counter.ts` (#1601) | 年間 6 回上限カウンタ (settings KV) | ADR-0023 §3.3 準拠 |
| `src/lib/server/services/unsubscribe-token.ts` (#1601) | HMAC ベース配信停止トークン | OPS_SECRET_KEY 流用 (Pre-PMF シンプル化、ADR-0010) |
| `src/routes/unsubscribe/[token]/` (#1601) | 配信停止確認画面 + one-click 解除 | RFC 8058 List-Unsubscribe-Post 対応 |

**規律 (ADR-0023 + ADR-0012 整合)**:
- 親オーナー (role='owner') の email 以外には絶対に送らない（子供への送信禁止）
- 「マーケ扱い」のメールを追加するときは必ず `marketing-email-counter` を経由して年 6 回上限を遵守
- 「マーケ扱い」のメールには必ず `listUnsubscribeUrl` を渡す（List-Unsubscribe ヘッダ + body 末尾の解除リンク）
- Anti-engagement (ADR-0012) 整合: 「今すぐアップグレード」「失効します」等の煽り NG。中立トーンを貫く

**修正時チェック**:
- [ ] 新メール種別の追加時は `LIFECYCLE_EMAIL_LABELS` (labels 層) に文言を追加し、SSOT を保つ
- [ ] cron job 追加時は `schedule-registry.ts` + `infra/lambda/cron-dispatcher/index.ts` (KNOWN_ENDPOINTS) + `infra/lib/compute-stack.ts` (CRON_JOBS) の 3 箇所同期
- [ ] `Tenant.lastActiveAt` 関連の変更時は `entities.ts` + `auth-repo.interface.ts` + DynamoDB / SQLite 両 repo + `last-active-touch.ts` を同期

---

#### 13. 「一度見せたら次から出さない」機構 (#4432)

同じ目的の実装が **4 媒体・約 20 例**に散っている。**共通化しない判断を #4432 で確定済み**（5 例が同型でなく、抽象化しても列 / repo / テストが減らず、所有権と冪等性がコールサイトから読めなくなるため）。揃えるのは実装ではなく**選択基準と満たすべき条件**。判断根拠は [`docs/rationale/17-once-only-notice-rationale.md`](../rationale/17-once-only-notice-rationale.md)。

**新規実装時はまず媒体を選ぶ**:

| 何を記録するか | 媒体 | 実体 | 例 |
|---|---|---|---|
| 特定の 1 行を見せたか | A: その行に timestamp 列 | `src/lib/server/db/schema.ts` + sqlite / dsql / demo の 3 repo | `parent_messages.shown_at` / `child_challenges.celebration_shown_at` / `special_rewards.shown_at` |
| 子 / テナントに 1 本の一時的な未読告知 | **B: settings KV**（列追加は不可逆なので避ける） | `settings` テーブル + `export-format.ts` の分類 3 配列 | `habit_certificate_notice:<childId>` / `ui_mode_change_notice:<childId>` / `premium_welcome_shown` ほか |
| 端末ローカルで十分な UI ガイド（機種変で再表示されてよい） | C: localStorage | 各コンポーネント / store | `ganbari-page-guide-completed` / `gq:milestone-seen:*` |

**列だけが残っているものを「前例」として真似しない**: `reward_redemption_requests.shown_to_child_at` は A の 5 例目だったが、read / write とも production 呼び出し元ゼロの到達不能経路だった。経路の撤去は #4435 / PR #4440 で行い、**列はバックアップ往復（export/import）の忠実性のためだけに残す**（撤去の終了条件は `schema.ts` の当該列コメント）。子への承認 / 却下の伝達は、ごほうびショップのカードのバッジ（`latestRequestStatus`）と履歴画面が担う。

**A（行に timestamp）を選んだ場合に必ず満たす 3 条件**:

1. **冪等にする** — `UPDATE ... WHERE ... AND <col> IS NULL`。再送で「最初に見せた時刻」を上書きしない。**行を返す mark は、guard で 0 行になったときに所有権を満たす行を読み直すところまでが条件**（`markRewardShown` / `markMessageShown`）。読み直さないと「既に既読」と「他人の子の行」がどちらも 0 行になり、呼び出し側の 404 が所有権シグナルとして機能しなくなる（#2845）。void を返す mark（`markCelebrationShown` / `markShown`）は単文で足りる
2. **所有権を検証する** — WHERE に `(child_id, <id>)` の複合キーを含めるか、service 層で `findById` → `childId` 一致を確認する。`family_id` だけでは同一家族内の別の子の行を閉じられる
3. **表示可否の根拠を client の `$state` に置かない** — load 側で `IS NULL` を解決する（#4410 で確立）。`$state` はマウントのたび初期値へ戻るため、根拠にすると毎回再表示される（ADR-0012 違反）

**B（settings KV）を選んだ場合**:

- 既読は**空文字 upsert**で表す（settings repo に削除 API が無いため。`ui-mode-change-notice-service.ts` / `habit-certificate-notice-service.ts` の前例）
- 新規キーは `export-format.ts` の `EXPORTABLE_SETTING_KEYS` / `SECRET_SETTING_KEYS` / `NON_EXPORTABLE_SETTING_KEYS` のいずれかに**必ず分類**する（未分類は `settings-backup-classification.test.ts` が CI で fail）

**修正時チェック**:

- [ ] 媒体を上表から選んだか（「既存が A だから A」で決めない。子に 1 本の一時告知なら B）
- [ ] A なら 3 条件を満たしたか。sqlite / dsql / demo の 3 repo + interface を同期したか
- [ ] B なら `export-format.ts` の分類に追加したか
- [ ] 既存実装のコメントが「〜と同型」と書いていても**信じない** — 冪等性と所有権は実際に 5 例で食い違っていた（#4432 実測 / 是正は #4435）

---

## 🔥 重量 e2e 敏感領域 SSOT（軽量レーンをすり抜ける不変条件、#3172 / #3173）

> **このリストは「軽量レーン緑 = 安全」と誤認してはいけない領域の SSOT**。
> develop 軽量レーン（lint-and-test / unit / schema gate）は重量 e2e（Playwright）を発火させないため、
> ここに挙げた領域の不変条件は **軽量レーンをすり抜けて統合監査（release → main）で初めて落ちる**。
> 3 サイクル連続の統合 blocker（[#3104](https://github.com/Takenori-Kusaka/ganbari-quest/issues/3104) 日本語名 export →
> [#3132](https://github.com/Takenori-Kusaka/ganbari-quest/issues/3132) rewards points 値域 →
> [#3163](https://github.com/Takenori-Kusaka/ganbari-quest/issues/3163) child shop 重複カード）は
> すべて「重量 e2e でしか守れない不変条件が軽量レーンをすり抜ける」同一 root class。

### 対象領域と守るべき不変条件・該当重量 e2e

| 敏感領域 | 守るべき不変条件 | 並行実装ペア | 該当重量 e2e spec |
|---------|----------------|------------|------------------|
| **export / import schema・marketplace schema** | domain validation 値域 ⊆ wire(export) schema 値域。round-trip（export → restore）が ValiError なく貫通。restore が共有 worker DB を汚染しない（sentinel 削除を afterEach） | `*-schema.ts`（valibot wire）↔ `domain/validation/*.ts`（domain 値域）↔ e2e seed（`global-setup.ts`） | `admin-backup-restore.spec.ts` / `marketplace-round-trip-required.spec.ts` |
| **reward 陳列・shop_category / child shop** | 1 ごほうび = 1 カード（陳列クエリが重複行を返さない / null fallback が二重カウントしない / 共有 worker DB を後続 spec が汚染しない） | shop load（`shop/+page.server.ts`）↔ child shop UI ↔ e2e seed（`global-setup.ts` shop_e2e）↔ `test-db.ts` | `child-shop-exchange.spec.ts` / `child-shop-tabs-filter.spec.ts` |
| **domain validation 値域** | SQL 直挿入 seed 値も含め domain 値域 ⊆ export schema 値域（直接 SQL は validation を迂回するため out-of-domain 値が混入しうる） | `domain/validation/*.ts` ↔ `*-schema.ts` ↔ e2e seed（`global-setup.ts`） | `admin-backup-restore.spec.ts` |
| **parent-gate（/switch modal + /admin middleware）** | inactivity redirect / session 署名 / onboarding 整合 | §6.5 親 PIN gate の 4 ファイル群 | `parent-gate-*.spec.ts` / `switch-*.spec.ts` |
| **DB スキーマ変更** | 4 並行実装（schema.ts / create-tables.ts / sqlite repo / dsql repo）+ e2e seed + test-db + demo-data 同期 | §7 シードデータ vs マイグレーション | 全 admin / child CUJ spec |

### 着手・レビュー時の必須アクション（人手 gate、機械側は EPIC #3152）

上表の領域に触れる変更は、**軽量レーン緑だけで完了/approve とせず**、以下のいずれかの証跡を残す:

1. **作者による該当重量 e2e のローカル実行証跡** — `npx playwright test tests/e2e/<該当 spec>.spec.ts`（PASS ログ）
2. **本表の並行実装ペア更新の確認** — ペア全箇所を触ったことを PR body / コメントに明記
3. **e2e seed / test-db を変更に同期** — schema / 値域 / 陳列を変えたら `global-setup.ts` + `test-db.ts` を追従
4. **domain 値域 ⊆ wire(export) schema 値域の整合確認** — 直接 SQL seed 値も schema 上限内に収める

> **二段三重構え**: 機械強制 = EPIC [#3152](https://github.com/Takenori-Kusaka/ganbari-quest/issues/3152)（shift-left / fitness function）+ [#3151](https://github.com/Takenori-Kusaka/ganbari-quest/issues/3151)（schema-SSOT）/ QA 人手 gate = [qm-session.md](../sessions/qm-session.md) 手順 4（#3172）/ Dev 着手時セルフチェック = [dev-session.md](../sessions/dev-session.md) 新規実装時（#3173）。人手 gate 単独に頼らせない。

---

## 修正時チェックリスト

**すべての修正前に、以下のどれに該当するか確認し、対応するペアを触ること**:

- [ ] **UI ラベル・用語** → labels 層 (`src/lib/domain/labels/`、置き場所は `docs/DESIGN.md` §6) + `site/index.html` + `site/pamphlet.html` + `site/shared-labels.js` + `PAGE_GUIDE_LABELS` / `getChildTutorialLabels`
- [ ] **年齢モード** → `src/routes/(child)/[uiMode=uiMode]/`（全モード共通の 1 本）+ モードで値が変わる labels 層の年齢帯変種 / `age-tier.ts`（§2）
- [ ] **本番画面** → **#2097 PR-B3 #2188 完了で `src/routes/demo/` 並行実装は 0 file**。本番 routes のみが SSOT (demo Lambda は env 駆動で本番 routes を直接 host、ADR-0048)。新規 `src/routes/demo/` の追加は禁止
- [ ] **アプリ機能** → LP (`site/`) で紹介している場合は文言同期
- [ ] **ナビゲーション** → 面を固定数で数えず、`grep -rn "<nav\b" src/` で変更が及ぶ面を確かめる。管理画面は `AdminLayout.svelte` 単一ファイルに Desktop dropdown + Mobile submenu が同居（`AdminMobileNav` は存在しない）。子供画面の `BottomNav.svelte` は独立しており、親向け機能（マケプレ等）は対象外
- [ ] **DB スキーマ** → `tests/e2e/global-setup.ts` + `tests/unit/helpers/test-db.ts` + `src/lib/server/demo/demo-data.ts`
- [ ] **重量 e2e 敏感領域** (#3172 / #3173) → export/import schema・marketplace schema / reward 陳列・shop_category / domain validation 値域 / child shop / parent-gate を変更したら §「🔥 重量 e2e 敏感領域 SSOT」の必須アクション（該当重量 e2e ローカル実行 or ペア確認 + seed 同期 + 値域整合）を実施。軽量レーン緑だけで完了としない
- [ ] **チュートリアル** → 子供 (`tutorial-chapters-child.ts` / `getChildTutorialLabels` / `getChildPageGuideLabels`、#4652 / #4864。子供画面を足したら `CHILD_GUIDE_PAGE_BY_ROUTE` か `CHILD_ROUTES_WITHOUT_GUIDE` のどちらかに載せる) + ページガイド (`**/_guide.ts` + `PAGE_GUIDE_LABELS`)（親の章立て v1 は #4654 で撤去、デモガイドバーは #4679 で撤去済）。同じ画面の説明が複数系統に散らないよう、UI を変えたら**その画面を説明している全系統**を同 PR で直す
- [ ] **設計書** → 影響する `docs/design/*.md` を更新
- [ ] **法的文書 (privacy / terms)** (#1638 / #1590) → `site/privacy.html` / `site/terms.html` を変更したら `consent-service.ts` の `CURRENT_TERMS_VERSION` / `CURRENT_PRIVACY_VERSION` を改訂日付に更新し、`LEGAL_LABELS` (labels 層) のキー用語が両文書に存在することを目視確認（検証 script は #4322 で削除済み、機械強制は無い）
- [ ] **認証が絡む画面** (#1026) → `npm run dev:cognito` で **自分の目で** ログイン/サインアップ/ops 経路を通り、`docs/DESIGN.md` §9 禁忌事項 (色直書き / プリミティブ再実装 / 内部コード露出 / 用語ハードコード / インラインスタイル / プリミティブ再実装) に違反がないか確認。`npm run dev` の自動認証モードだけで済ませない (ログインフォームが描画されないため UI 検証が抜ける)
- [ ] **年齢帯 variant ラベル** (`src/routes/CLAUDE.md` §年齢帯 variant) → labels 層の tier-aware key（例: `encourage.complete`）を更新した場合、`child-home/variants/index.ts` + `tutorial-chapters-child.ts` + tips / dialog コンポーネント側の独自分岐が残っていないか grep。`if (uiMode === 'baby')` 散在（A1 アンチパターン）を検出したら `getLabel(key, ctx)` 経由に寄せる
- [ ] **日本語折り返し** (DESIGN.md §3) → 見出し / Dialog タイトル / チュートリアルステップ追加時は、`app.css` の `text-wrap: balance; word-break: auto-phrase;` が効くセレクタ配下か確認。長文段落 / 古いブラウザ対応が必要な箇所は `use:budoux` action を個別適用。LP 側 (`site/*.html`) は `<budoux-ja>` CDN Web Component で wrap
- [ ] **route 分割 / rename / `data-testid` 移動** (#2410) → `scripts/capture-hp-screenshots.mjs` の `HERO_CAROUSEL_SCREENSHOTS` / `FEATURE_SCREENSHOTS` / `GROWTH_STAGE_SCREENSHOTS` / `AGE_SCREENSHOTS` 全 4 配列の `url:` と `scrollTo:` selector を grep し、移動先 URL に同期する。`docs/design/asset-catalog.md` §「LP スクショ」表 + `tests/e2e/lp-screenshot-baseline/README.md` の撮影元 URL 列も同期。同期漏れ実例: #2319 で `/admin/settings` 分割した際 capture script の URL 未更新で 19 連続 deploy fail (`feature-auto-sleep` の `[data-testid="settings-decay-section"]` が空 wrapper 経由で 10s timeout)
