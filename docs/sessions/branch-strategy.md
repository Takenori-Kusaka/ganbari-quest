# ブランチ戦略 SSOT — develop 二層 + gate 二層

> **このファイルの位置づけ**: がんばりクエストの git ブランチ運用・CI gate 振り分け・merge 責任分担の SSOT。
> 検討経緯（3 案比較・採用判断）は [docs/rationale/11-branch-strategy-rationale.md](../rationale/11-branch-strategy-rationale.md) を参照。
>
> **関連 Issue**: #2858 ｜ **関連 ADR**: ADR-0007（2 層 cadence）/ ADR-0022（QM Approve 体制・Branch Ruleset）/ ADR-0002（Critical 品質ゲート）/ ADR-0030（pre-ready CLI）/ ADR-0010（Pre-PMF）

## §1 設計背景

main = 即本番 deploy の不変条件下で「開発速度」と「品質」を両立する構造が必要になった。

- **全 PR で full gate を回すと開発速度が落ちる**: 個別 PR ごとに e2e×3 shard（最大 909s）+ a11y（745s）+ unit×2（259s）+ docker / storybook / visual regression を毎回回すと、1 PR あたり 13〜16 分の CI 待ちが発生する。Pre-PMF のソロ開発では CI 待ち時間が最重要資源（開発者の集中・スループット）を直接削る。
- **テストなしで main に merge すると品質が落ちる**: `main` への push は `deploy.yml` / `deploy-nuc.yml` / `pages.yml` を即トリガーし本番 / NUC / LP へ反映される（不変条件）。gate を軽くしたまま main に直接 merge すると、未検証コードがそのまま本番に出る。
- **この設計がない場合に困ること**: 「速度を取って gate を緩める」と本番品質が崩れ、「品質を取って全 PR full gate」だと開発が止まる。二者択一を避けるには、**個別 PR は軽量 gate で速く回し、本番反映の直前（develop → main）に full gate を集約する** 二層構造が要る。

## §2 設計原則

`feature/fix/docs/* → (PR) → develop → (PR, 隔週) → main` の develop 二層と、それに対応する gate 二層を採用する。

- **gate 二層**: 個別 PR（→ develop）は軽量レーン、統合 PR（develop → main）は最重厚レーン。ADR-0007 §5 が定義する「2 層 cadence（per-PR の軽量 targeted 検証 / EPIC-merge・顧客レビュー直前の総合検証）」を **branch 軸で実装** したものが本戦略である。
- **責務分担の二層**: feature → develop の品質責任は QM（毎時レビュー）、develop → main の品質責任は外部品質監査チーム（隔週水曜（§3.1））。両者はいずれも gh アカウント `ganbariquestsupport-lab` で、role（レビュー scope・gate 範囲）で区別する。
- **main 不変条件の保全**: develop 導入後も「main = 本番」を崩さない。deploy トリガー（main push）には一切手を入れない。develop は本番反映前の集約・検証バッファであり、deploy 経路を持たない。
- **外部品質監査チームの責務境界**: develop → main 統合 PR の発行・最重厚 gate 判定・merge を担う。問題は 1 件で即棄却せず**全件を発露させてから** Issue 起票 + 棄却する（Pre-PMF の「最初の 5 人」レビュー枠を最大活用する NN/G 思想）。ロール定義の詳細は外部品質監査チーム EPIC で整備し、本ファイルでは責務境界のみを定める。
- **統合 PR の自動発行 + merge 戦略 = merge commit（#2871）**: develop → main 統合 PR は `integration-pr.yml`（schedule + dispatch、release PR パターン）が **GitHub App ボット名義**で自動発行・常時更新する（手動発行は廃止、作成者≠承認者分離は「ボット作成 → 人間/lab 承認」で担保、ADR-0022 Amendment 5、#3067。認証は `actions/create-github-app-token` の短命トークン、§7）。本文（含有 PR 一覧・統合サマリ）は `scripts/integration-pr-body.mjs`（pure function SSOT）が develop の merge 履歴から自動生成し、散文 self-report 退化（ADR-0056）を防ぐ。**統合 PR の merge は merge commit を採り、squash は採らない** — develop 上の各 feature PR は QM 取込時に既に squash 済で、統合 PR を squash すると含有 PR の commit 粒度が潰れ、B-4 の in-toto 構成 link / DORA per-PR instability 計測（audit-team.md §3.5）が成立しなくなる（release-please も「atomic commit を保持したい場合は merge / rebase 可」と明記）。発行は `integration-pr.yml` までで、approve / merge は audit-manager 専権（ADR-0056 §E、本 workflow は不可逆 action をしない）。
- **含有候補 PR の収集は `git log --first-parent origin/main..origin/develop` の merge 履歴が SSOT（#4053）**: 収集は `scripts/collect-integration-prs.mjs`（pure function + CLI）が担い、**時刻 anchor での絞り込みは行わない**（「main に未取込か」は git が構造として持つ事実であり、時計・TZ・anchor に依存させない）。時刻は「統合対象期間の表示」と `drift_days` にのみ使い、比較は必ず epoch 正規化を通す（ISO8601 の文字列比較は `+09:00` 形と `Z` 形が混在すると時刻順にならない）。anchor は **main 上の直近の統合 merge**（`Merge pull request #N from <owner>/develop` / `Merge branch 'develop'` / `develop→main` を含む release commit）から取り、hotfix の main 直 merge では前進させない。生成した「含有 PR 一覧」の行数は `含有 + 除外（back-merge / 統合 PR 自身）= main..develop の merged PR 数` の突合式で自己検証し、一致しなければ収集・本文生成の両方が非 0 で終了する（少ない一覧を silent に PR へ書かない）。

## §3 ブランチ規則

| 項目 | ルール |
|---|---|
| 命名 | `feat/*` / `fix/*` / `refactor/*` / `docs/*` / `infra/*`（既存の type label 接頭辞と一致）。統合は `release/*`（§3.1） |
| 切る元 | `develop`（hotfix / release を除く） |
| PR 先 | `develop`（hotfix / release を除く） |
| main へ PR を出せる branch | `release/*`（統合 PR、§3.1）と hotfix branch（§5、緊急 fix / CI 環境構築の main 直 PR を含む）の **2 系統のみ** |
| 長命 branch | 禁止。feature / release branch は merge 後に削除。develop は恒久 branch |

- 新規作業は必ず `develop` から branch を切り、`develop` 向けに PR を出す。`main` を直接 base にした feature PR は出さない（hotfix / release を除く）。
- `develop` は `main` から分岐した恒久 branch。統合 PR（release/* → main）merge 後も削除しない。

### §3.1 release ブランチ方式（統合 PR の「動く標的」問題の構造的解消、#3063）

統合 PR を `develop → main` で出すと、PR の HEAD が develop の日次/毎時マージで動き続け、APPROVE→merge 直前に develop が動くたびに 8 領域監査の対象が変わって無効化され、再監査ループに陥る（#3021 で顕在化）。これを構造的に解消するため、統合は **release ブランチ方式（git-flow）** で行う。

| 手順 | 内容 |
|---|---|
| 1. cut | 統合したい `develop` の**特定コミットを凍結**し、そこから `release/<YYYY-MM-DD>`（例 `release/2026-06-16`）を cut する。以後 develop が進んでも release branch の HEAD は不変＝frozen 標的 |
| 2. 統合 PR | `release/* → main` の PR を発行する。`pr-lane.mjs` rule 2 で `integration`（重量レーン）に分類され、`main-pr-base-guard` が release/* を許可、重量 job + `integration-evidence` が保証発火する |
| 3. 監査・merge | frozen な release HEAD に対し 8 領域監査（adversarial evidence は判断材料で前提ではない = [audit-team.md](audit-team.md) §3.3 / ADR-0068）→ lab approve（author≠approver, ADR-0022）→ **merge commit（`gh pr merge --merge`、squash 禁止。根拠 SSOT = §2 #2871）**。HEAD が動かないため監査が無効化されない |
| 4. back-merge | merge 後、`main → develop` の back-merge sync PR で main の merge commit を develop へ取り込む（hotfix back-merge と同じ §5 経路 / #2951・#3061 自動化）|

- release branch は **force-push（history 書換）を禁止する ruleset（`release-lane-freeze`）で保護**し、標的が動くのを機械的に防ぐ。監査中に見つかった修正は release branch への通常 commit（append、fast-forward）で対応する。deletion guard は付けない（merge 後の release branch auto-delete を妨げないため。develop の deletion 保護 #2989 とは異なり release は ephemeral）。
- **append 後は再監査必須（approve HEAD と merge HEAD の乖離防止）**: push による approval の自動 dismiss に依存しない。approve 後に release branch へ append すると stale approval が残り未監査差分が merge され得るため、**lab approve の後に release へ commit を積んだ場合は、append 後の HEAD を監査し直してから再 approve する**こと（自分が積んだ修正なら独立検証を経る = [audit-team.md](audit-team.md) §3.8.1 禁則 3）。approve した HEAD = merge する HEAD を必ず一致させる。
- **定期リリース = 隔週水曜 13:00〜17:00 JST（オーナー決定）**: 起点は 2027-01-13（以後 01-27、02-10 …）。この時間内に release cut → 監査 → merge → 本番 deploy と health check まで行う。17:00 までに監査が合格しなければ反映せず、次の回へ送る。main と develop に差分が無い回は行わない（§10）。急ぐ修正は待たずに hotfix（§5）で出す。`integration-pr.yml` が作る統合 PR は未反映の変更の一覧であり、作られた日 = 反映日ではない。
- 命名は `release/<YYYY-MM-DD>` を基本とし、同日複数回は `-2` 等の suffix を付ける。
- 統合 PR の題名は `[統合] release/<YYYY-MM-DD> → main` とし、**回数（「第 N 回」）は入れない**。回数は人の記憶で採番するため揺れる（#4976）。識別は cut の日付で足りる。
- machine 層: `pr-lane.mjs`（lane 判定）/ `resolve-base-branch.mjs`（release/* → main 基点解決）/ `ci.yml`（base-guard + 重量発火）が release/* を統合レーンとして扱う。
- **`integration-pr.yml`（develop → main 自動発行、#2871）との関係**: `develop → main` も rule 2 で integration レーンに残す（後方互換）。audit-manager が形式 audit で main へ反映する際は **release/* を cut して frozen 標的で監査・merge する**のを正準とする。`integration-pr.yml` の自動発行を release/* cut 方式へ移行するかは別 Issue（#3063 派生）で判断する。

### §3.2 develop 二層での Issue close 運用（develop merge 非連動 / 統合 PR で集約 auto-close、#2938 項目 4 / #3423）

develop 二層では feature/fix/docs PR の base が `develop`（非 default branch）であり、かつ本リポジトリの commit 規約が conventional-commit prefix（`fix: #N` / `feat: #N` / `docs: #N`）であるため、**個別 PR の develop merge では Issue は auto-close しない**。GitHub の closing-keyword 連動は (1) `Closes #N` / `Fixes #N` のような closing keyword（keyword の直後に `#番号`）が、(2) default branch（= `main`）に到達した時にのみ発火する。`fix: #N` 等のコロンを挟む形は Issue **参照**であって closing keyword ではない。**発火しないのは auto-close であって close そのものではない** — **close は merge 実施者が develop merge 時点で明示的に行い**、統合 PR の `Closes #N` 集約（#3423）は main 反映時に取りこぼしを拾う保険として働く。運用を以下に統一する。

- **develop merge 時点で Issue を close し、`status:awaiting-release` label を付与する（2026-07-30 改訂）**。main 到達時にラベルを外す。GitHub の auto-close は default branch 到達時にしか発火しないため、この close は **統合 PR 側の `Closes #N` 集約とは独立に、merge 実施者が明示的に行う**。
  - **根拠**: 旧運用（develop merge 後も OPEN のまま保持し「未対応と誤認しない」と注意喚起する）は、統制を**人間の注意力**に依存していた。実際に誤認が起き、open 126 件のうち **53 件が develop 解決済み**であるにもかかわらず未対応として危機報告され、**4 日間の滞留**を生んだ。統制を注意力から**数字の正しさ**へ移す。
  - **実装は `integration-pr-body.mjs` の `extractClosedIssues` を再利用する**（二重実装しない）。close 対象の抽出規約は統合 PR 集約と同一関数を共有する。
  - `epic` label 付き tracking issue は従来どおり除外する（AC 未検証 force-close 防止）。
- **個別 feature/fix PR の commit prefix では auto-close しない**。本リポジトリの commit 規約は conventional-commit prefix（`fix: #N` / `feat: #N` / `docs: #N`）で、コロンを挟む形は Issue **参照**であって closing keyword ではないため、develop merge / 個別 PR では auto-close は発火しない。
- **統合 PR は含有 PR の close 宣言を集約し、main 反映で一括 auto-close する（#3423）**。`integration-pr-body.mjs`（pure function SSOT）が各含有 PR の `## 関連 Issue` section に書かれた `closes/fixes/resolves #N` を収集し、統合 PR（`release/* → main`）本文に `Closes #N` を集約する。merge commit が main に到達すると GitHub が該当 issue を auto-close し、close漏れ（fix は main 反映済だが issue が OPEN のまま）を構造的に防ぐ。集約は **`## 関連 Issue` section 内の行頭 closing keyword のみ**を対象とし、code fence / inline code / 否定文中の引用・本文中の参照（`#3133 (#3131 監査検出)` 等）は除外する（over-close 防止、#3444）。GitHub 許容形のコロン `Closes: #N` / 全角 `＃` も拾う。closing keyword の無い部分対応 PR（`関連: #N`）は閉じない（partial を尊重）。集約が空振りしないよう、develop 向け `type:feat` / `type:fix` PR には `pr-template-gate.yml` job 6（`closing keyword の記入 (feat/fix)`、#3458）が `## 関連 Issue` への closing keyword 記入を必須化する（issue を閉じない PR は `<!-- no-issue-close: 理由 -->` 宣言で skip。検出規約は同じ `extractClosedIssues` を共有し二重実装しない）。residual edge 3 件は #3462 で封鎖: conventional-commit prefix 行（`fix: #N subject…`、issue 番号後に subject テキストを伴うコロン形）は集約しない / `## 関連 Issue` 見出しは軽微な揺れ（前後空白・`##`〜`####` レベル差・「関連Issue」空白有無・末尾コロン）を正規化検出する（under-close 防止）/ **`epic` label 付き tracking issue は集約 `Closes` から除外**し統合 PR 本文に「(tracking, close 対象外)」と注記する（AC 未検証 force-close 防止。tracking issue の close は AC 検証のうえ手動で行う。除外一覧は `integration-pr.yml` が `gh issue list --label epic` で取得し `--tracking-issues` で script へ渡す）。
- **`issue-close-gate.yml`（手動 close 時の AC 検証 gate）は #4322 で削除済み**。以前は close 経路（auto-close / 手動 close）で挙動が分かれたが、現在は機械 gate が存在しないため経路によらず close 後の reopen は発生しない。
- **close は例外パスでも行う**: wontfix / duplicate / PO 保留など意図的 close、および含有 PR が closing keyword を付け忘れた Issue の close は、Issue body の `- [x]` 化（証跡コメント付き）または `wontfix` / `duplicate` label を付けて手動で close する（機械 gate なし、目視で AC 未達がないか確認すること。ADR-0004 §4）。

> 補足: 本節は「個別 PR の develop merge では auto-close が張られず、統合 PR の `Closes #N` 集約で main 反映時に一括 close する」という GitHub 仕様起因の運用方針を SSOT 化したもの。手動 close 時の AC 検証機械 gate（旧 `issue-close-gate.yml`）は #4322 で削除されたため、現在は両者とも機械 gate なしで運用する。

### branch 作成・push 運用 SOP（refspec self-heal + 基点鮮度 + rebase、#2975 / #3009）

stale develop 基点ズレ（single-branch refspec で `origin/develop` が更新されない）と PR 期間中の develop rebase drift を防ぐ運用手順。機械層は `scripts/lib/ci/resolve-base-branch.mjs`（pre-push hook Step 2.0 / pre-ready が経由）が refspec を自動 self-heal する。

| 局面 | 手順 |
|---|---|
| worktree / clone 直後 | `git config --get-all remote.origin.fetch` に develop 行（または `refs/heads/*`）があるか確認。無ければ `git config --add remote.origin.fetch '+refs/heads/develop:refs/remotes/origin/develop' && git fetch origin`（`resolve-base-branch.mjs` 経由の経路では自動修復される。worktree は main repo と config 共有のため修復は clone 単位で 1 回） |
| branch 作成直後 | `node scripts/lib/ci/resolve-base-branch.mjs --verify-base` で基点鮮度を機械検証（HEAD が `origin/<base>` 最新を取り込んでいなければ exit 1。`git rev-list --count HEAD..origin/<base>` == 0 と等価） |
| push 前 | `git fetch origin <base> && git rebase origin/<base>` → `git push --force-with-lease origin <branch>`（base は `node scripts/lib/ci/resolve-base-branch.mjs` で解決） |
| `--force-with-lease` が stale info で reject | worktree / 限定 refspec 下では `origin/<branch>` tracking ref が自動更新されない（`git fetch origin <branch>` は FETCH_HEAD のみ更新で tracking ref を更新しない）。`git fetch origin <branch>:refs/remotes/origin/<branch> --force` で tracking ref を明示更新してから再 push する。fast-forward push なのに reject が続く場合は `git push origin <branch>`（force なし）で通る。tracking ref 一致でも reject が続く環境（Windows worktree で観測）では `git push --force-with-lease=<branch>:$(git ls-remote origin refs/heads/<branch> \| cut -f1) origin <branch>` で期待 SHA を明示する（lease 安全性は同等） |
| PR open 中に base（develop）が進んだ | **QM BLOCK を待たず速やかに rebase + push する**（#3009: 放置すると BLOCK が複数ラウンド累積する）。UI 変更 PR は rebase 後の SS 再撮影 + screenshots branch push も必須（`src/routes/CLAUDE.md` §「rebase 後の screenshots branch push 必須」） |

## §4 gate 二層対応表

軽量レーン（→ develop PR）と重量レーン（release/* → main 統合 PR、§3.1）の job 振り分け。実測所要は本リポジトリの CI 観測値（`ci.yml` の各 job）。

### 軽量レーン（feature → develop PR）

| job | 内容 | 実測 |
|---|---|---|
| `lint-and-test` | Biome / svelte-check / stylelint / cspell / knip / build | 約 199s |
| `unit-test`（×2 shard）+ `unit-test-merge` | vitest + coverage ratchet | 約 259s |
| `site-check` | site/ HTML / forbidden terms（site 変更時） | ≤ 53s |
| `new-env-distribution-check` / `schema-change-tests-check` / `schema-migration-completeness-check` | env 配布証跡 / スキーマ互換 | ≤ 53s |
| PR テンプレ gate（`pr-template-gate.yml` 6 job / `pr-ac-verification-check.yml`） | 必須セクション / AC マップ / closing keyword（#3458） | ≤ 53s |

### §4.1 Ready 判定の根拠 — フルスイートはローカルではなく CI で測る（#4007）

16 コアのマシンを 4 エージェントが共有する運用では、全員が約 30 分のフルスイートを回す限り必ず重なる。重なった結果の red は「本 PR の diff が触れていない test が負荷で落ちた」であり、**判定として偽**である（同一 HEAD 対照実測: ローカル 1753s / 2 件 timeout ↔ 同 SHA の CI run は `unit-test (1)` 8m58s / `(2)` 9m15s とも pass）。そこで Ready 判定の根拠を、**並走の影響を受けない場所での実測**に置く。

| 判定 | 実行場所 | 内容 |
|---|---|---|
| ローカル `pre-ready` | 開発マシン | 6 step（biome / svelte-check / plan-literals / local-tz-getters / PR body gate / SS embed gate、#4121）。vitest ほかの検査は CI 側 job で hard-fail のまま走る |
| フルスイート（vitest） | CI `unit-test`（×2 shard）+ `unit-test-merge` | Ready 判定はこちらを正とする |
| 単独実行が必要な重い測定 | 開発マシン（排他） | 実行前にチャンネルで一報し、他セッションと重ならない窓を作る |

**skip は pass ではない（例外なし）**:

- `unit-test` / `unit-test-merge` が skip された PR は Ready にしない。`gh pr checks <num>` で `pass` を確認する
- **`ci-gate` green を Ready の根拠にしない**。`ci-gate` は `failure` / `cancelled` のみを数え `skipped` を数えない（`ci.yml`: `so skipped jobs (via path filter) don't block merges`）。これは意図された設計であり本 Issue でも変えない。したがって「見ていない gate が pass に見える」状態を Ready 判定側で塞ぐ
- skip された場合の代替は「該当 vitest をローカルで単独実行し、ログを PR body に貼る」
- そもそも skip が起きないよう、`ci.yml` の `app` filter は `tests/unit` + `tests/integration` が実行時に読む repo パスの root（`docs/**` / `site/**` / `.github/**` / `drizzle/**` / `actions/**` 等）を含み、その閉包を `tests/unit/architecture/ci-unit-test-path-filter-closure.test.ts` が機械検証する

### 重量レーン（release/* → main 統合 PR、§3.1）

| job | 内容 | 実測 |
|---|---|---|
| 軽量レーン全 job | 上記すべてを再実行（集約検証） | — |
| `e2e-test`（×3 shard）+ `e2e-merge-reports` | Playwright E2E matrix | shard あたり最大 909s |
| `a11y` | axe-core WCAG 2.2 AA | 約 745s |
| `e2e-cognito-dev` | 認証・課金 E2E | 約 169s |
| `docker-build` / `e2e-demo-lambda` | Docker build + demo Lambda 等価検証 | 約 133s |
| `storybook-test` | Storybook interaction（play） | 約 106s |
| visual regression（`lp-visual-regression.yml` / `child-home-visual-regression.yml` / `app-visual-regression.yml`） | pixelmatch baseline 比較 | — |
| `e2e-matrix`（#2874） | ADR-0040 mode×plan matrix（4 project、port 5201-5204、`playwright.matrix.config.ts`） | 約 4-7min（並列、critical path 不変） |
| `deploy-nuc-staging`（#2872） | NUC staging deploy + migration 込み起動貫通 + health（self-hosted runner） | — |
| `deploy-aws-staging`（#2873） | AWS staging stack（`STAGING_STACKS`）deploy + post-deploy health / smoke（Phase 1 advisory → Phase 2 required 化、[runbooks/staging-gate-required-checks.md](../runbooks/staging-gate-required-checks.md)） | 約 15min |
| `integration-evidence`（#2874） | audit-team.md §3.5 #3/#4 エビデンス自動生成（`integration-pr-evidence-*` artifact、gate ではない） | 約 1-2min |

> `storybook-test` は `deps` / `stories` filter でも発火する。発火条件は `base_ref != 'develop'` かつ `deps || stories` なので、main 向け PR (hotfix) / push に加え `release/*` や feature branch を base にする PR でも走る。#4859 で `vite.config.ts` / `tsconfig.json` / `src/app.html` が `stories` に入ったため、これらの変更でも発火するようになった (約 106s)。ただし発火するのは `develop` 以外を base にする PR と push に限られ、直近 200 PR の base は develop 193 / main 7 (うち統合 3 は元から無条件発火) だったため、**実際に新規発火するのは hotfix がこれらの path を触った場合と push のみ**で、現状ほぼ 0 件。統合 PR は filter に依らず無条件発火する (#2874)。

### 全 workflow の gate × lane 対応表（SSOT、#2948 / EPIC #2861 AC6）

全 `.github/workflows/*.yml`（32 本）の lane 帰属・生成 context・lane 分岐の網羅表。新規 workflow を追加する人はこの表に必ず 1 行追加する。**旧 `scripts/check-internal-terms.mjs`（workflow-coverage group で本表との網羅一致を機械検証していた）は #4322 で削除済み**。現在この一致は機械強制されていないため、workflow 追加 / 削除時は本表を手動同期すること。

> **2 つの不変原則（外部 research の結論を運用 SSOT 化、#2948 AC3）**:
> 1. **required は trigger filter で skip 不可（permanent pending）** — required status check に登録した context は、`branches:` / `paths:` filter で workflow ごと skip すると GitHub 側で「報告されない = pending」のまま merge がブロックされる。required context を生む job は filter で消さず、**job 内で全 lane 実行 → 観点だけ切替** する（[GitHub Docs: Troubleshooting required status checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks)）。
> 2. **lane 分岐は job 内部で観点切替（全体 skip 禁止）** — lane-aware 化した required gate は `if:` で lane による job 全体 skip をしない。lane を `actions/pr-lane`（A-1 SSOT `scripts/pr-lane.mjs`）から取得し、検証「観点」だけを切り替える（feature/hotfix=per-PR 観点 / integration=統合観点、新規 conditional job も required に自動取込される設計）。

#### lane 帰属の凡例

| lane 値 | 意味 |
|---|---|
| `feature` | 軽量レーン（→ develop PR、`pr-lane.mjs` rule 4/5）。back-merge（main→develop）も帰属 |
| `integration` | 重量レーン（統合 PR、rule 2 = `release/* → main` または `develop → main`、§3.1） |
| `hotfix` | 重量レーン（`fix/*` → main、rule 3、ADR-0002） |
| `feature+integration+hotfix`（= 全 PR lane） | `branches` 無指定 PR-scoped。全レーンで発火する軽量 gate |
| `integration+hotfix` | `branches: [main]` PR-scoped。main 向け PR（統合 / hotfix）のみ発火する重量 gate |
| `dependabot` | bot PR。`pr-lane.mjs` の `BOT_ACTORS` SSOT で exempt 判定（rule 1） |
| `N/A（非 PR）` | PR event を持たない（schedule / push / workflow_run / issues / workflow_dispatch のみ）。lane 概念の対象外 |

#### 対応表（各 workflow が生成する check context）

> **どの context を required にしているかは本表に転記しない**。required 指定の実体は GitHub の branch ruleset 設定（Settings → Rules → Rulesets）にあり、docs 側の写しは必ず腐る（#4403）。required かを知りたいときは GitHub 側を見る。本表が担うのは「どの workflow がどの context を生むか」のマッピングのみ。

| workflow | lane 帰属 | 生成する check context | lane 分岐（A-1 SSOT 経由） | 重量/軽量 |
|---|---|---|---|---|
| `ci.yml` | feature+integration（`branches:[main,develop]`） | `ci-gate` | あり（inline `base_ref=='main' && (head_ref=='develop' \|\| startsWith(head_ref,'release/'))` = `pr-lane.mjs` rule 2 SSOT。重量 job を統合 PR で保証発火、develop PR で skip） | 軽量 job=軽量 / 重量 job=重量 |
| `pr-template-gate.yml` | 全 PR lane（`branches` 無指定） | `必須セクションの存在確認` / `関連 Issue 番号の記入` / `顧客価値・目的の記入` / `変更タイプの選択` / `テスト実行結果の記入` / `closing keyword の記入 (feat/fix)`（6 job。closing keyword job は #3458 新設） | あり（`uses: ./actions/pr-lane` → 各 job が `--lane`。feature/hotfix vs integration vs dependabot=skip 相当、#2944。closing keyword は feature×feat/fix のみ検証、integration=#3423 集約側 / hotfix=main 直接 auto-close で skip、#3458） | 軽量 |
| `pr-ac-verification-check.yml` | 全 PR lane | `Verify AC map in PR body` | あり（`uses: ./actions/pr-lane`。feature/hotfix=AC マップ 4 列 / integration=マージ判定エビデンス表、#2945） | 軽量 |
| `pr-merge-gate.yml` | 全 PR lane | `PR チェックリスト完了確認` | あり（`uses: ./actions/pr-lane`。feature/hotfix=2 section / integration=統合用 section、#2945） | 軽量 |
| `pr-quality-gate.yml` | 全 PR lane | `screenshot-check` | あり（`uses: ./actions/pr-lane`。feature/hotfix=before/after 4 スロット / integration=VR 3 層委譲、#2946） | 軽量 |
| `lp-metrics.yml` | 全 PR lane（`paths:site/**`） | `Measure LP dimensions and lint forbidden terms`（`measure` job） | なし（lane 非依存。`paths` scope のみ。`cumulative-lp-metrics` は main merge 擬似累積） | 軽量 |
| `orphan-check.yml` | 全 PR lane（`paths` scope）+ push[main] | — | なし | 軽量 |
| `dependency-review.yml` | feature+integration（`branches:[main,develop]`、`paths` scope） | — | なし（develop/main 双方発火、軽量） | 軽量 |
| `pr-info.yml` | feature+integration（`branches:[main,develop]`） | — | なし（`type-label` job は dependabot exempt） | 軽量 |
| `pr-author-guard.yml` | 全 PR lane（`pull_request_target`） | `enforce-pr-author` | なし（dependabot/renovate exempt） | 軽量 |
| `labeler.yml` | 全 PR lane（`pull_request_target`） | — | なし | 軽量 |
| `pr-lane-smoke.yml` | feature+integration（`branches:[main,develop]`）+ dispatch | —（comment-only、block しない） | あり（`uses: ./actions/pr-lane` の動作実証専用、#2943 AC4） | 軽量 |
| `dependabot-auto-merge.yml` | dependabot（`pull_request`、actor=`dependabot[bot]`、**base=`develop` のみ auto-merge 武装**、#4544。base が develop 以外なら武装済みの auto-merge を解除、#5097） | — | なし（`BOT_ACTORS` SSOT を参照し inline 判定。composite action は overhead 回避で不採用、#2947） | 軽量 |
| `pr-base-change-guard.yml` | 全 PR lane（`pull_request` の `edited` のうち `changes.base` があり base=`main` に変わったもの） | —（block しない。auto-merge 解除 + CI 再評価を求めるコメント） | なし | 軽量 |
| `lp-visual-regression.yml` | integration+hotfix（`branches:[main]`）+ push[main] | — | なし（develop PR で skip＝重量レーン、VR hard-fail） | 重量 |
| `child-home-visual-regression.yml` | integration+hotfix（`branches:[main]`）+ push[main] | — | なし（develop PR で skip、VR warn） | 重量 |
| `app-visual-regression.yml` | integration+hotfix（`branches:[main]`）+ push[main] | — | なし（develop PR で skip、VR warn） | 重量 |
| `deploy-aws-staging.yml` | integration+hotfix（`branches:[main]` PR、paths filter 撤去で常時発火） | `deploy-aws-staging`（required 化の手順は [runbooks/staging-gate-required-checks.md](../runbooks/staging-gate-required-checks.md)） | なし（main 向け PR で発火、actor allowlist） | 重量 |
| `deploy-nuc-staging.yml` | integration+hotfix（`branches:[main]` PR） | — | なし（actor allowlist） | 重量 |
| `codeql.yml` | integration+hotfix（`branches:[main]` PR、paths filter なしで常時発火）+ push[main]（paths filter あり）+schedule | `CodeQL`（required にはしない方針。代替条件は下記「CodeQL の扱い」） | なし（develop PR で skip、main 経路で coverage 維持、#2931） | 重量 |
| `deploy.yml` | N/A（push[main] / tags / dispatch） | — | — | 本番 deploy |
| `deploy-nuc.yml` | N/A（push[main] / dispatch） | — | — | 本番 deploy |
| `pages.yml` | N/A（push[main] / dispatch、LP 配信 + SS 撮影） | — | — | 本番 deploy |
| `hotfix-back-merge.yml` | N/A（push[main] / dispatch、hotfix merge 契機の back-merge PR 自動発行） | — | なし（判定は `scripts/hotfix-back-merge.mjs` SSOT。発行する back-merge PR 自体は base=develop で軽量レーン = `pr-lane.mjs` rule 4） | 補助（§5 back-merge 機械強制、#2951） |
| `integration-pr.yml` | N/A（schedule 週 2 回 / dispatch、develop→main 統合 PR を release PR パターンで自動発行・常時更新） | — | なし（本文生成は `scripts/integration-pr-body.mjs` SSOT。発行する統合 PR 自体は base=main + head=develop で integration レーン = `pr-lane.mjs` rule 2、上記 ci.yml 等の lane 分岐が観点切替する） | 補助（§2 統合 PR 自動発行、#2871） |
| `integration-attest.yml` | N/A（push[main] / dispatch、統合 merge を契機に SARIF + in-toto Release predicate を Sigstore 署名し GH attestations API へ永続化） | — | なし（生成は `scripts/audit/to-sarif.mjs` / `scripts/audit/generate-release-predicate.mjs` SSOT。統合 merge でない push は no-op skip。deploy 系と needs 関係なし = 独立 job、attestation 失敗は deploy を阻害しない） | 補助（§3.5 マージ判定エビデンス永続化、#2876） |
| `ac-audit-monthly.yml` | N/A（schedule / dispatch） | — | — | 定期監査 |
| `admin-bypass-evidence.yml` | N/A（schedule hourly / dispatch） | — | — | 定期監査 |
| `cost-audit.yml` | N/A（schedule monthly / dispatch） | — | — | 定期監査 |
| `code-quality-weekly.yml` | N/A（schedule weekly / dispatch） | — | — | 定期監査 |
| `security-scan.yml` | N/A（schedule quarterly / dispatch） | — | — | 定期監査 |
| `sales-report.yml` | N/A（schedule daily / dispatch） | — | — | 定期レポート |
| `weekly-report.yml` | N/A（schedule weekly / dispatch） | — | — | 定期レポート |
| `close-leak-report.yml` | N/A（schedule weekly / dispatch、main 反映済 open issue の close漏れ候補を job summary へ report。auto-close なし = `issues: read` のみ） | — | — | 定期レポート（#3459、検出 SSOT は `scripts/audit/close-leak-report.mjs`） |

> **required 指定の SSOT は GitHub の branch ruleset 設定**（Settings → Rules → Rulesets）。件数・context 名の一覧を本表や本節に写さない。本表は「どの workflow がどの context を生むか」のマッピングであり、workflow 追加 / 削除時に同期する対象は本表と workflow file の関係だけである。
>
> **A-2〜A-5 で lane-aware 化した gate**: `pr-template-gate.yml`（6 job、#2944 / #3458）/ `pr-ac-verification-check.yml`（#2945）/ `pr-merge-gate.yml`（#2945）/ `pr-quality-gate.yml`（#2946）の 4 workflow が `actions/pr-lane` 経由で観点切替する。`dependabot-auto-merge.yml`（#2947）は `BOT_ACTORS` SSOT を参照（bot lane 判定を共通化）。`ci.yml`（#2874）は inline 式で `pr-lane.mjs` rule 2 と同一判定を行い重量 job を統合 PR で保証発火する。

#### CodeQL の扱い — required にしない方針と、その代わりに満たすべき条件（#4155）

`CodeQL` は main の branch ruleset で required に**しない**方針を採る。ただしこれは「赤でも人の判断で通してよい」という意味では**ない**。required にしない代わりに、以下を**機械条件**として課す。

| 項目 | 内容 |
|---|---|
| **required にしない理由** | 既知 alert が解消されるまで全 PR が止まる（`src/` 外の CI 補助 script 由来のものを含む）。Pre-PMF でリリース全停止に見合わない（ADR-0010） |
| **代わりに満たすべき条件** | 統合 PR の ref（`refs/pull/<N>/merge`）由来の open alert が **baseline を 1 件も超えない**こと |
| **検査主体** | `scripts/audit/check-codeql-alerts.mjs`（`ci.yml` `integration-evidence` job で実行、baseline 超過 / ledger 不正 / **未スキャン・API 取得失敗（= 検査不能）** のいずれかで exit 1） |
| **baseline ledger** | `scripts/audit/codeql-baseline.json`（`tests/e2e/a11y-baseline.json` と同型。`(rule, path)` + `count` で pin、全 entry に `resolutionTrigger` 必須 = 期限なし pin 禁止） |
| **`src/` の禁止** | **`src/` 配下（顧客経路）の alert を baseline に載せることは禁止**。ledger 検証自体が fail する。顧客経路の alert に「受容」の選択肢を作らない（PO 決裁 2026-08-01） |
| **解消トリガ** | 日付ではなく「**その file を次に触るとき**」。baseline の各 entry の `resolutionTrigger` が SSOT |
| **NG-0 条件** | 本検査は [audit-team.md](audit-team.md) §3.5 の NG 0 件条件に組み込まれる（統合 PR の merge 判定材料） |

**やってはいけないこと**: 「required でないから赤でも通す」を人が個別に判断すること。判断が必要になったらそれは baseline / ledger 側の更新（= 差分がレビューに残る形）で行う。

### 実装状況（§8 step 2、#2931 で実施済み / #2874 で重量レーン拡張）

- **`ci.yml`**: `pull_request: branches: [main, develop]` 化。重量 job（`storybook-test` / `e2e-test` / `a11y` / `e2e-cognito-dev` / `docker-build` / `e2e-demo-lambda`）は `github.base_ref != 'develop'` 条件で develop 向け PR では skip。`ci-gate` の required status check context 名は互換維持（skip job は gate を block しない）。
- **#2874 拡張**: 統合 PR（base==main && head==develop、`scripts/pr-lane.mjs` rule 2 が判定 SSOT）では重量 job 6 種を paths filter に依らず**保証発火**（inline `if:` OR）。`e2e-matrix`（mode×plan matrix 4 project）を重量レーンに新設し `ci-gate` needs へ追加。`integration-evidence` job が §3.5 #3/#4 エビデンスを artifact `integration-pr-evidence-<run_id>` として自動生成（`if: always()`、ci-gate needs 非所属 = gate ではない）。`deploy-aws-staging.yml` は paths filter を撤去し main 向け PR で常時発火（required 化前提、段階導入は [runbooks/staging-gate-required-checks.md](../runbooks/staging-gate-required-checks.md)）。
- **`codeql.yml`**: 重量レーン扱い。main 向け PR には paths filter を置かない（`integration-evidence` が未スキャンを fail にするため、絞ると対象外の file だけの release が必ず止まる）。develop 向け PR では発火せず、develop → main 統合 PR（pull_request → main）+ main push で coverage を維持する（per-PR の数分のスキャンコストを軽量レーンから排除する判断、#2931）。

## §5 hotfix 経路

`priority:critical` の本番修正は git flow 標準どおり **main 直行 hotfix branch** とする。

- **経路**: `fix/*`（main から分岐） → `main` への PR → merge → main → develop へ back-merge。
- **gate**: hotfix PR は **重量 gate を維持**する。ADR-0002 §4 の Critical 品質ゲート（E2E 回帰 / AC 全完了 / 提案全実装 / 5 年齢モード検証 / 直近 30 日重複変更チェック）を省略しない。緊急であっても gate 省略は禁止。
- **back-merge 必須**: hotfix を main に merge したら、同じ修正を develop に取り込む（main / develop の drift 防止）。この「必須」は `hotfix-back-merge.yml`（#2951）が機械強制する — main への hotfix（`fix/*` / `hotfix` / `priority:critical` label）merge を契機に main→develop の `back-merge/<ref>` PR を自動発行する（判定 SSOT = `scripts/hotfix-back-merge.mjs`）。conflict 時は強制 push せず `status:blocked` 付き PR + 通知で人手解決へ。統合 PR（develop→main）merge は同期済のため除外（無限ループ防止）。back-merge PR は `back-merge` label を持ち、B-3 統合 PR §6 が「未取込 hotfix（drift）」状態として読む。author は GitHub App ボット名義（`actions/create-github-app-token` の短命トークン経由、ADR-0022 Amendment 5、§7、#3067）。
- develop 経由で critical 修正を遅延させない目的のための例外経路であり、critical 以外は本経路を使わない。
- **例外**: CI 環境構築（workflow / runner 整備）のための main 直 PR は例外として許容し、QM がレビューする（2026-06-11 User 指示）。

## §6 役割分担

| レビュー対象 | 担当 role | cadence | gh アカウント |
|---|---|---|---|
| feature → develop PR | QM | 毎時 | `ganbariquestsupport-lab` |
| release/* → main 統合 PR（§3.1） | 外部品質監査チーム | 隔週水曜（§3.1） | `ganbariquestsupport-lab`（role 区別） |

- QM と外部品質監査チームは同一 gh アカウントを使い、**担当する PR の種別（base branch）で role を区別**する。QM = feature → develop の軽量レーン approve / merge、外部品質監査チーム = release/* → main（§3.1）の最重厚レーン発行・判定・merge。
- ADR-0022（admin bypass 禁止 / `ganbariquestsupport-lab` QM Approve 体制）との関係: 本戦略は ADR-0022 の「Takenori-Kusaka 作成 / ganbariquestsupport-lab approve」役割分離を二層に拡張する。ADR-0022 本文への amendment（base branch 別の required reviews 適用）は workflow 改修 PR と同期して別 PR で行う。

## §7 Branch Ruleset 変更（ユーザー手動）

Ruleset の確認・変更はユーザー手動作業。本 SSOT merge 後に実施する（§8）。

**設定の実体は GitHub 側にあり、その内容を本ファイルに転記しない**（required checks・承認数・保護対象などの写しは必ず腐る、#4403）。現状を知る必要があるときは実体を見る。

- **実体の在り処**: GitHub → リポジトリ Settings → Rules → Rulesets（main を対象とする `PR_Mearge`、release branch を対象とする `release-lane-freeze`）。CLI で見るなら `gh api repos/Takenori-Kusaka/ganbari-quest/rulesets`。
- **必要な変更（2 点）**:
  1. **main 向け PR の base 制限**: 「main へ PR を出せるのは develop と hotfix branch のみ」を Ruleset 単体で表現するのは困難（Branch Ruleset は head branch の base 制限を直接持たない）。**補完案**として、`main` 向け PR の base / head を workflow gate で検査し、`develop` / `fix/*` 以外を head とする main 向け PR を fail させる方式を採る — **#2931 で `ci.yml` の `main-pr-base-guard` job として実装済み**。有効化は repository variable **`BRANCH_STRATEGY_CUTOVER_AT`**（ISO 8601 UTC 日時、ユーザー手動設定）。未設定なら **head 判定は** inactive、設定後は設定日時より後に作成された main 向け PR のみ enforce（既存 open PR は grandfather 免除 = §8 step 6）。**bot（dependabot / renovate）の main 向け PR は exempt ではなく fail-close する**（#3922）。dependabot の security 更新は `dependabot.yml` の `target-branch: develop`（#3072）を無視して default branch = main に PR を作る仕様で、設定では防げないため検出して止める。この bot 判定は **`BRANCH_STRATEGY_CUTOVER_AT` の設定有無に依存しない**（variable を外すと bot の main 直行検出まで道連れで消える fail-open を #4544 で解消）。retarget（`gh pr edit <N> --base develop`）で通常レーンに載せる（#4273）。
  2. **develop 用 ruleset の分離**: `develop` を main と同じ ruleset に同居させると、main 向けの重量 gate が develop にも課され §4 の軽量レーン設計と相違する。#2931 の workflow 改修により `ci-gate` は develop 向け PR でも報告される（重量 job は skip 扱いで gate を block しない）ため同居でも詰まりはしないが、設計どおり **`develop` を target とする軽量 ruleset を分離新設**（lint-and-test / unit-test / PR テンプレ gate 等のみ required、e2e / a11y / docker は含めない）し、main 側 ruleset の対象から develop を外すことを推奨。
  3. **release/* freeze 保護 ruleset（§3.1、#3063）**: `release-lane-freeze`（target=`refs/heads/release/*`）で force-push を禁止し、cut した release branch の history 書換で audit 標的が動くのを機械的に防ぐ。deletion guard は付けない（merge 後 auto-delete を妨げないため）。release/* → main の PR 承認・required checks は main 側 ruleset が担うため、本 ruleset には付けない。

- **GitHub App 認証の設定（ユーザー手動、#3067 / ADR-0022 Amendment 5）**: `hotfix-back-merge.yml`（§5 back-merge 機械強制）と B-3 統合 PR 自動発行（#2871）は、`secrets.GITHUB_TOKEN` で PR を作ると author が `github-actions[bot]` になり `pr-author-guard.yml` に auto-close され、かつ下流 CI を発火させない。これを回避するためプロジェクト専用の **GitHub App** を作成し、その install トークン（`actions/create-github-app-token` が実行毎に短命発行・自動失効）で PR を発行する。長命個人 PAT（旧 `BACK_MERGE_PAT`）は撤廃済み（GitHub 非推奨の常駐 credential を排除）。一度きりの設定手順:
  1. **GitHub App 作成**: Organization / 個人 Settings → Developer settings → GitHub Apps → New。Repository permissions に `Contents: Read & write` + `Pull requests: Read & write` を付与（Issues は label 付与のため `Read & write`）。Webhook は不要（off）。
  2. **install + 秘密鍵**: App を本 repo に install し、App の Private key（PEM）を生成・ダウンロード。App ID を控える。
  3. **repository secret / variable 登録**（secret 値はユーザー専権、AI からは設定不可）:
     - secret `INTEGRATION_BOT_APP_ID` ← App ID
     - secret `INTEGRATION_BOT_APP_PRIVATE_KEY` ← PEM 全文
     - variable `INTEGRATION_BOT_LOGIN` ← App のボット login（`<app-slug>[bot]`、例 `ganbari-quest-integrator[bot]`）。`pr-author-guard.yml` の許可リストに合流し、自動生成 PR が auto-close されないようにする。
  - 未設定でも workflow は fail せず、hotfix merge / 統合 cron 時に「App 認証未設定で PR 未発行 = drift」を Discord（`secrets.DISCORD_WEBHOOK_URL`）+ job summary で通知し silent fail を避ける（人手 back-merge / 手動統合 PR で代替できる、急ぎではない）。本 App 認証は B-3 / B-5 で共有する（両者で 1 セット）。

## §8 無停止 cutover 手順（順序厳守）

進行中の Dev / QM チームを突然ブロックしないため、以下の順序を厳守する。

1. **本 docs PR を merge**（ルール文書を先に確定）。— ✅ 完了（#2858）
2. **workflow 改修 PR**: `branches: [main]` 4 本の develop 向け発火追加 + 軽量 / 重量の振り分け + main 向け PR の base/head 検査 gate 追加。集約 job 名（`ci-gate` 等 required status check の context 名）は互換維持する。— ✅ 完了（#2931、§4「実装状況」参照）
3. **develop branch 作成**: `main` から分岐して `develop` を作る。
4. **数 PR で実測確認**: develop 向け軽量レーン PR を数本流し、軽量 / 重量の振り分けが期待どおりかを実測する。
5. **Ruleset 変更（ユーザー手動）**: §7 の develop 用 ruleset 分離 + repository variable `BRANCH_STRATEGY_CUTOVER_AT` の設定（main 向け base 制限の有効化）。
6. **既存 open PR は retarget しない**: merge 済みになるまで現行ルール（main 向け）のまま扱い、新規 PR から develop 向けに切り替える。強制 rebase / retarget はしない。
7. **周知**: dev / po / qa session 各 doc に本 SSOT への参照を 1 行追加（本 PR で実施済み）。
8. **ロールバック**: develop を廃止する場合は **develop branch 削除 + workflow revert のみ**で戻せる。deploy 経路（main push）は一切変えないため、ロールバックも無停止。

## §9 将来オプション

- **統合 PR cadence 段階導入（#2871、現在進行中）**: `integration-pr.yml` の schedule は **週 2 回（月・木 JST 06:00 = cron `0 21 * * 0,3`）から開始**し、運用が安定したら **1 日 1 回（cron `0 21 * * *`）→ 必要なら 1 日 2 回** へ段階的に引き上げる。初期 cadence をいきなり daily にしない（drift 蓄積を防ぎつつ GitHub Actions 分の消費を抑制、ADR-0010）。cadence 変更は `integration-pr.yml` の `cron` 1 行更新で行い、運用手順は B-6 runbook に記載する。`workflow_dispatch`（手動 + `dry_run` input）は cadence と無関係に常時利用可能。
- **12 時間 cadence 化**: develop → main を 1 日 2 回に増やす（上記 daily の次段）。並行作業量が増えた段階で判断する。
- **GitHub Merge Queue（`merge_group`）**: 並行 PR が常態化した場合、統合 PR を batch full-gate するために GitHub Merge Queue の導入を検討する。
- **NUC / AWS Staging 構築 CI + ブラックボックス・仮ユーザテスト**: 重量レーンに staging 環境構築と仮ユーザテストを追加する。AWS staging は serverless 設計で idle ≈ ¥0（PO 確認済み）だが、cdk deploy の CI wall-time と stack 命名・分離設計を先に設計してから導入する。

## §10 自動化段階移管（S0→S4、tracker #3399）

develop→main 統合の運用を **手動（audit-manager が release ブランチ cut + 監査 + approve/merge）から段階的に自動化**する移管経路。#3067 で GitHub App 化を実装し、secret 設定済み環境で `integration-pr.yml` が bot 名義の standing 統合 PR を自動 upsert する経路が稼働している（初回 #3397）。#3067 は残作業のため OPEN。一気に全自動化せず、各段の gate を観測してから次段へ進む。

| 段階 | 自動化する範囲 | 残す判断（AI audit-manager / human） | 次段へ進む gate |
|---|---|---|---|
| **S0（現在）** | 統合 PR upsert のみ | release cut・audit・起票・approve/merge すべて手動 | — |
| **S1** | + standing 統合 PR を vehicle 化（手動 cut 廃止） | audit・起票・approve/merge | 自動 body / 含有 PR 列挙が N サイクル連続で正確 |
| **S2** | + audit run の自動 dispatch（schedule で audit agent 起動） | 起票(AI)・approve/merge(human) | audit agent の false-positive 率 < 閾値（M サイクル観測） |
| **S3** | + clean run（実害直結 sev3+/CRITICAL=0）は auto-approve/merge | 起票(AI)・**HOLD 時のみ human** | rules-based merge gate が安定 |
| **S4** | green は full auto。audit-manager は findings 時のみ起動 | HOLD escalation のみ | — |

**不変条件**: 各段で **merge を止めるのは rules-based 自動チェックのみ / LLM finding は advisory**（#2949・#2861 設計原則）を堅持。main = 本番（push 即 deploy）の不変条件に触れない。

**S1 frozen 標的の担保（§3.1 整合）**: S1 で手動 cut を廃し standing 統合 PR を vehicle 化しても、§3.1 の「動く標的」問題（#3063）を再導入しないため、approve→merge は **frozen な HEAD（audit 時点の commit）に対してのみ成立**させる。standing PR の HEAD が develop の進行で動いた場合は、それまでの監査結果を無効として再監査する（approve HEAD = merge HEAD の一致を必須）。vehicle 化は cut の手作業を省く範囲に留め、frozen 標的で監査する不変条件は維持する。

### no-diff 早期 exit ガード（全段共通の必須ガード、#3399）

develop と main に差分が無い日は、release cut / 統合 PR upsert / 重量 CI（audit run / staging deploy）を**一切回さず即 skip する**。無差分日に重量レーンを空回しさせないための必須ガードであり、S0〜S4 の全段・全トリガに徹底する（CI 実行時間・GitHub Actions 分・staging deploy コストの浪費防止、Pre-PMF / ADR-0010）。

- **判定条件**: `git rev-list --count origin/main..origin/develop` = 0（develop に main 未取込 commit なし）なら no-diff。job を早期 success 終了し、後続の重量 step を実行しない。
- **適用トリガ**:
  - **standing 統合 PR upsert（`integration-pr.yml`）**: `Detect develop⇔main diff` step の `has_diff=false` で後続 upsert 系 step を skip し、`No-diff early exit (no-op)` step が no-op を job summary に明示する（silent 終了させない）。
  - **audit run schedule dispatch（S2 で自動化、cloud routine）**: run 冒頭ガードで no-diff を判定し即終了する。監査 agent 起動・adversarial evidence 生成・health check を回さない。
  - **staging deploy トリガ（AWS / NUC）**: 統合対象差分が無い run では staging deploy を発火させない。
- **観測性**: no-diff 早期 exit は silent success ではなく job summary / run log に「no-diff → skip」を必ず残す（後から「なぜ回らなかったか」を追跡可能にする）。

### follow-up 起票の半自動設計

failure 時の follow-up Issue 起票は「素スクリプト自動化」を**不採用**とする（ADR-0003 issue 品質＝根本原因・AC・dedup を満たせず dup spam を生む）。代わりに **schedule 起動の AI audit-manager agent が構造化 evidence から判断起票する半自動**とする（人手でも素スクリプトでもない第 3 の自動化）。品質ガード:

- **構造化 evidence schema**（severity / policy_compliant / file:line）を起票判断の入力に強制（根拠接地）
- **policy-compliance filter** で誤起票抑制（意図的設計を弾く）
- **起票前 dedup 必須**（`gh issue list --search` で既存照合 → 既存は新規でなくエスカレーション comment 化）
- **実害直結 sev3+ は HOLD→PO escalation**（判断が重い所だけ human）

要点: S3/S4 でも「起票」は AI agent に残し、**merge 自動化と起票判断を分離**する。merge gate だけ機械化し、起票判断は止めない。

### S0 当面運用

- 手動 release ブランチ方式を継続（§3.1）。standing 統合 PR は **S0 観察として残し、各手動 run で supersede close**（自動 body / 含有 PR 列挙の正確性を S1 gate の判定材料として毎サイクル観察）。
- 各段の移行は #3399 配下の個別 sub-issue で着手する。

### S0→S1 移行 gate の観測ログ運用（AC2、#3399）

S0→S1 の移行 gate =「standing 統合 PR（#3397 系）の自動 body / 含有 PR 列挙が **N サイクル連続で正確**」を判定するため、毎手動 run（standing PR の supersede close 時）に自動 body の正確性を観察記録する。素スクリプトで正確性を機械判定せず、audit-manager が実 body と実含有 PR を突き合わせて人間 verify した結果を記録する（False accuracy claim を避ける）。

- **置き場所**: tracker Issue #3399 のコメントに 1 サイクル 1 行を追記する（累積ログ）。監査 run 全体の証跡は監査 run 証跡表（audit-team.md §3.8 step 8）に含め、そこから抽出した gate 判定行を #3399 に転記する。専用ファイル / 専用 script は新設しない（Pre-PMF、#1442）。
- **記録項目（1 サイクル分）**:

  | 項目 | 内容 |
  |---|---|
  | cycle | release の日付（`release/<YYYY-MM-DD>`。回数では採番しない、§3.1） |
  | standing PR | supersede close した standing 統合 PR 番号（#3397 系） |
  | 含有 PR 列挙 | 過不足判定（`過不足なし` / `欠落 N 件` / `余分 N 件`）— 自動 body の含有 PR 一覧 vs 実 merge 済 PR |
  | Closes 集約 | closing keyword 集約の過不足判定（over-close / under-close 有無、#3423 / #3462 整合） |
  | drift_days | 自動 body に出力された前回統合からの経過日数の妥当性 |
  | 判定 | `正確` / `不正確`（1 項目でも過不足があれば不正確） |
  | 連続カウント | 直近の `正確` 連続回数（`不正確` で 0 リセット） |
- **移行判定**: 連続カウントが gate 閾値 N（初期値 = 3 サイクル）に到達したら S1 移行 sub-issue に着手可とする。`不正確` が出たサイクルは真因を #3399 コメントに併記し、`integration-pr-body.mjs` / 検出規約の修正で潰してからカウントを再開する。
