# 外部品質監査チーム — 役割定義 SSOT

> **このファイルの位置づけ**: develop → main 統合 PR を客観的第三者視点で監査する「外部品質監査チーム」のロール・責務・境界の SSOT。マネージャ orchestrator + 8 チーム + ポリシー準拠判定 agent の役割、skill 再利用マップ、QM との 2 段 gate 境界、マージ判定エビデンス基準、棄却運用 flow を定める。
>
> **SSOT**: [チーム憲章](README.md)（ロール境界・決定権）
>
> **関連 Issue**: EPIC #2861 ｜ A1 = #2862 ｜ **関連 ADR**: ADR-0056（QM Orchestrator role drift の構造的対処）/ ADR-0022（QM Approve 体制・admin bypass 禁止）/ ADR-0010（Pre-PMF scope）
>
> **上流 SSOT**: ブランチ運用・gate 二層・merge 責任分担は [branch-strategy.md](branch-strategy.md)。QM の lead + subagent 構造は [qm-session.md](qm-session.md)。本ファイルはこの 2 つを継承し、develop → main レーンの監査チーム側のみを定義する。
>
> **本ファイルの守備範囲**: 役割定義 SSOT。daily cron 自動化 / NUC・AWS staging 構築 / 最重厚テスト束ね / 判定エビデンス自動生成などの**実装**は EPIC #2861 の各 sub-issue（B 系 / C 系 / D 系 / E 系）が担う。本ファイルでは「誰が・何を・どの境界で判定するか」のみを確定する。

## §0 セッション起動時の必須手順: mailbox cron を作る

**SSOT**: [label-mailbox.md](label-mailbox.md)

監査セッションも別クローン・別セッションで動くため、**起動直後に mailbox を polling する cron を 1 本作る**。

```
CronCreate(cron: "47 * * * *", recurring: true, prompt: <label-mailbox.md §4「監査セッション用」テンプレート>)
```

監査が拾うのは **`state:needs-audit`**（**監査チームに用がある** Issue / PR。release cut 依頼だけでなく、仕様の問い合わせ / 見解確認を含む。**付与者は誰でも**、#4180）、**`release/* → main` の open PR**（§3.8 の 9 ステップに入る）、**`main..develop` の commit 数**。

- **`state:needs-audit` は cut 依頼専用ではない**（#4180 で定義を緩和）。**宛先 label は「誰に用があるか」だけを表し、用件を含意しない**（label-mailbox.md §3.1）。用件は Issue / PR の本文を読む。**cut 依頼と問い合わせを label で区別しない** — 区別のために語彙を増やさない
- **監査から他ロールへ渡す経路**: QM に用があれば **`state:needs-qm`**、Dev に着手を渡すなら **`state:needs-dev`**（#4180 以前は監査発の横方向が空いており、`needs-po` 経由で PO がボトルネックになっていた）
- **release cut の依頼も `state:needs-audit`** で受け取る（2026-07-31 追加）。当初は「PO からの明示依頼」で label 不要としていたが、**`@mention` / コメントは通知経路ではない**（label-mailbox.md §3.1.1）ため、Dev レーンで実際に起きたのと同じ取りこぼしが成立する。ただし **label は「PO が依頼した」状態を表すだけ**で、cut の実行判断と不可逆 action は引き続き audit-manager 専権（§3.3 / §3.8 step 6）。**label が付いたことを cut の自動起動として扱わない**
- 統合 PR 自体は branch 名（`base:main` / `head:release/*`）で判別できるため、**対象 PR の識別に label は使わない**（label-mailbox.md §3.2）
- 判断を仰ぐときは **`state:needs-po`**（不可逆 4 操作以外）/ **`state:needs-owner`**（4 操作）を付ける。**`state:*` を外すときは必ず次の state を付ける**
- **`main..develop` が 50 commits を超えたら PO に release cut を提案する。** #3995 は develop が動き続けて凍結できず、4 日間実査不能のまま棄却された
- **release cut と統合 PR 発行・merge は audit-manager の不可逆 action**（§3.3）。cron は「対象があること」を知らせるだけで、cut を自動起動させない
- **per-PR の AC は再判定しない**（QM の領域、§3.4 二重判定回避）
- **CronCreate はセッション内メモリのみ**（Claude 終了で消滅 / 7 日で失効）。次のセッションでもう一度作る

### §0.1 Agent Teams（1 ロール内の並列化）

**SSOT**: [agent-teams.md](agent-teams.md)

**監査は Agent Teams と最も相性がよい。** §3.1 の 8 チーム構成は元々「独立した観点が並列に調べ、結果を集約する」形であり、teammate への割り当てがそのまま対応する。

さらに §3.6 の全件発露原則に対して、**competing hypotheses（互いの仮説を反証させる）**が効く。単一 agent の逐次調査は anchoring に弱く、最初に見つけた説明で止まる。teammate 同士が直接メッセージを送れるため、**A の仮説を B が潰す往復**が起きる。

**ただし不可逆 action は audit-manager 専権のまま**（§3.3）。teammate に許すのは evidence 生成まで。以下は lead が直接実行する。

- release cut / 統合 PR の発行
- approve / merge
- Issue 起票の実行

**adversarial reviewer を teammate 型として spawn できる**（`.claude/skills/adversarial-reviewer`）。ただし subagent 定義の `skills` / `mcpServers` frontmatter は teammate では適用されないため、**spawn prompt に必要な skill 名を明記する**。

**重い検証を並列化しても速くならない** — `heavy` lock はマシン全体で 1 本（[agent-concurrency.md](agent-concurrency.md) §3.1）。最重厚レーンの CI は GitHub Actions 側で走るため teammate 数と無関係。

## §1 設計背景

main = 本番（push 即 deploy、不変条件）であるにもかかわらず、現状の品質ゲートは「Dev 自己レビュー + QM 毎時レビュー（per-PR の機能正しさ判定）」までで止まっている。

- **統合前に CUJ（Critical User Journey）を横断する第三者監査層が存在しない**: QM は feature → develop PR 単位で「その PR の機能が AC どおりか」を毎時判定するが、複数 PR が develop に積み上がった後の「統合状態で顧客体験が崩れていないか」を横断検査する役割が不在だった。個別 PR が全て緑でも、統合後に画面間の整合・CUJ 通し体験が崩れる事故は per-PR review では原理的に捕捉できない。
- **この役割定義がないと困ること**: 監査チームが「何を判定し、何を判定しないか」が曖昧だと、(1) 毎時 QM レビューと判定が衝突して二重判定になる（EPIC 失敗シナリオ⑤）、(2) self-review が形骸化したまま統合 merge される（同①、ADR-0056 が実証した QM drift 42 回再発の延長）、(3) 検出問題を 1 件で即棄却して残りを発露させず triage 不能に陥る（同⑥）。役割・境界・エビデンス基準を SSOT として固定して初めて、これらの構造的失敗を防げる。
- **既存の `docs/sessions/` 同型**: PO / Dev / QM のロール定義が `docs/sessions/` 配下にあるのと同じく、監査チームのロール定義もここに置く。QM の lead + subagent 構造（[qm-session.md](qm-session.md) §「アーキテクチャ：subagent ループで 1 PR を閉じ切る」）と ADR-0056 §E（subagent ≠ orchestrator の役割分離）を継承し、独自の構造を増やさない。

## §2 設計原則

- **マネージャ orchestrator 専権 + subagent は evidence 生成まで（ADR-0056 §E 継承）**: 不可逆 side-effect（統合 PR の approve / merge、Issue 起票の実行）は audit-manager orchestrator が直接実行する。8 チーム・ポリシー準拠判定の各 agent は finding（structured JSON evidence）を生成・報告するまでが責務で、approve / merge / 起票 action を肩代わりしない。これは QM lead 本体の専権（[qm-session.md](qm-session.md) §「全手順 Pass → approve & merge」）と同型。
- **self-report 単独信頼の禁止（PO 判断 5）**: 各 agent の「問題なし」自己申告だけでは merge しない。merge 判定は、各領域 agent の structured JSON evidence（finding）を audit-manager が verify し、§3.5 のエビデンス表に集約して行う。Adversarial Reviewer の反対理由（Echoing（arXiv:2511.09710）と Persona Drift の抑制）は判断材料として使うが、**merge の前提条件ではない**（ADR-0068。approve を物理的に止める hook は外してあり、手順はロール定義の遵守で保つ）。例外は §3.8.1 禁則 3（自分が append した修正を承認するとき）。
- **2 段 gate の責務分離（PO 判断 6）**: QM = feature → develop（per-PR の機能正、毎時）、監査チーム = release/* → main（統合前の CUJ 横断、隔週水曜。release ブランチ方式 = branch-strategy.md §3.1）。両者は同一 gh アカウント `ganbariquestsupport-lab` を base branch（= レビュー対象 PR の種別）で role 区別する（[branch-strategy.md](branch-strategy.md) §6 継承）。二重判定が起きないよう §3.4 の境界表で「監査チームが判定しないこと」を明示する。
- **全件発露 → filter → 起票/棄却（PO 判断 7）**: 問題は 1 件で即棄却せず、まず全件を発露させる。その後 (1) 重複統合、(2) severity 閾値、(3) ポリシー準拠判定 filter を順に通し、残ったものを Issue 起票 + 棄却判定する。「あえてそうしている」プロダクトポリシー由来の挙動を誤起票しないことが filter の主目的。
- **Pre-PMF 整合（ADR-0010）**: 監査体制は Bucket A（顧客品質の構造的担保）。ただし staging stack / 最重厚テスト束ねは過剰防衛にならぬよう各 sub-issue で個別 bucket 判断する（本ファイルは役割定義のみで AWS コスト影響なし）。

## §3 仕様

### §3.1 チーム構成（マネージャ + 8 チーム + ポリシー準拠判定）

| role | 責務 | 不可逆 action | evidence 形式 |
|---|---|---|---|
| **audit-manager（orchestrator）** | 統合 PR 単位で 8 チーム + ポリシー準拠判定を dispatch → evidence 集約 → 重複統合・severity filter → Issue 起票 + approve/merge を実行 | **可**（approve / merge / 起票は orchestrator 専権） | 集約 evidence + マージ判定エビデンス表（§3.5） |
| 競合調査 | 競合プロダクトの機能・体験・価格を一次情報で調査し、本プロダクトの相対 gap を finding 化 | 不可 | structured JSON（一次情報 URL 必須） |
| 技術調査 | 統合差分の影響範囲（rename / モデル変更 / 大規模リファクタリング）を 4 layer で網羅検査 | 不可 | structured JSON |
| プロダクト実装調査 | 統合状態の実装一貫性・AC 充足・並行実装同期を横断検査 | 不可 | structured JSON |
| ユーザビリティ・a11y | CUJ を仮ユーザ persona で通し、NN/G 観点 + WCAG 2.2 AA の体験品質を検査 | 不可 | structured JSON |
| セキュリティ | 認可境界 / 依存脆弱性 / コードスキャン結果を集約し OWASP 観点で finding 化 | 不可 | structured JSON |
| パフォーマンス | アプリ perf budget + LP メトリクス + visual regression の劣化を検査 | 不可 | structured JSON |
| テスト品質 | テストカバレッジ ratchet・flaky・assertion 弱体化（ADR-0005 / ADR-0006）を検査 | 不可 | structured JSON |
| 問題起票 | filter 通過 finding を Issue 草稿に整形（起票の**実行**は audit-manager） | 不可（草稿まで） | Issue 草稿 JSON |
| **ポリシー準拠判定** | 各 finding が「プロダクトポリシーであえてそうしている」挙動でないかを判定し、誤起票を filter | 不可 | filter 判定 JSON（採否 + 根拠 ADR/docs） |

- 各 agent の evidence は audit-manager が物理 verify する。evidence 不在・schema 不充足の agent finding は採用しない（self-report 単独信頼の禁止、§2）。
- 競合調査 finding は一次情報 URL を必須とし、URL 欠落 finding は audit-manager が自動棄却する（EPIC 失敗シナリオ⑦の幻覚 finding 防止）。

### §3.1.1 差分の性質 → 起動する領域（8 領域を毎回全部は起動しない、#4210 AC2）

**統合差分に存在しない領域を起動しない。** docs だけの統合に a11y / パフォーマンス / 競合調査を走らせても、読む対象が無いまま context を消費するだけで finding は出ない。トークンは有限で、枯渇すればリリース自体が止まる（#4210）。

**起動判定は変更 path の集合から機械的に導く。** 「念のため全部」でも「勘で絞る」でもない。

| 統合差分に含まれる path | 起動する領域 |
|---|---|
| `docs/**` / `*.md` のみ | プロダクト実装調査（記述と実装の乖離）+ ポリシー準拠判定 |
| `.github/**` / `scripts/**` / `.husky/**` / `tests/unit/architecture/**` | テスト品質 + 技術調査 |
| `src/routes/**` / `src/lib/ui/**` / `src/lib/features/**` | ユーザビリティ・a11y + パフォーマンス + プロダクト実装調査 |
| `src/lib/server/**` / `src/lib/domain/**` | セキュリティ + プロダクト実装調査 + テスト品質 |
| `infra/**` / `deploy*.yml` | セキュリティ + 技術調査 |
| `package.json` / `package-lock.json` | セキュリティ（deps 供給線、§3.5.1） |
| `site/**` | パフォーマンス（LP メトリクス）+ ユーザビリティ |

**常に起動する**: 技術調査（影響範囲）/ 問題起票 / ポリシー準拠判定。**run 単位では起動しない**: 競合調査（週次。`competitive-research` skill の定義どおり統合 run の依存ではない）。

**迷ったら起動する側に倒す。** 削るのは「差分がゼロの領域」だけで、「差分はあるが軽そうな領域」は削らない。**削った領域は統合 PR の判定エビデンス表に「差分なしのため未起動」と明記する**（§3.5）— 書かないと「見たが問題なし」と区別がつかず、監査の空白が silent になる。

### §3.2 既存 skill / 機構 再利用マップ（重複新設禁止）

EPIC #2861「既存資産再利用マップ」を本ファイルに正本化する。新設は **competitive-research / policy-compliance / audit-manager の 3 点に限定**し、残りは既存 skill / workflow を再利用する。

| チーム | 実装方針 | 再利用元（実在する SSOT を文言で参照） |
|---|---|---|
| audit-manager orchestrator | 新設 | qm-session.md の lead + subagent 構造を継承 |
| 競合調査 | 新設（薄い skill、WebSearch ベース） | issue-triage skill の prior art 手順 |
| 技術調査 | 再利用 | impact-analysis skill / regression-check skill |
| プロダクト実装調査 | 再利用 | pr-review skill / regression-check skill |
| ユーザビリティ・a11y | 再利用 | cognitive-walkthrough skill / customer-voice skill / age-mode-check skill / a11y job（axe-core） |
| セキュリティ | 再利用 | security-scan workflow / codeql workflow / dependency-review workflow |
| パフォーマンス | 一部新設（アプリ perf budget） | lp-metrics workflow / visual regression 3 層 / cost-audit workflow（コストの方針は docs/design/35-コスト管理計画書.md） |
| テスト品質 | 再利用 | flake-hunt skill / ADR-0005 テスト品質 ratchet |
| 問題起票 | 再利用 | issue-triage skill |
| ポリシー準拠判定 | 新設 | pre-pmf-check skill + brand-check skill + adversarial-reviewer skill を統合した判定 |

- 仮ユーザテスト基盤は `scripts/ai-evaluation/`（Stagehand + axe-core + persona の POC、EPIC #2861 D4）の本格化で賄う。本ファイルは役割定義のみで、基盤実装は D 系 sub-issue が担う。
- a11y の `@axe-core/playwright` 採用根拠は ADR インベントリ（[../decisions/README.md](../decisions/README.md) §OSS 採用記録）を参照。
- ユーザビリティ・a11y チームの UX レビュー手順（4 層自動化モデル + NN/G 観点 + A〜D 課題一般化）の SSOT は [webui-review-process.md](webui-review-process.md)。CUJ 横断検査で見つけた UX 問題も同 §4 の A〜D 仕分けで還元先まで finding 化する。

### §3.3 ADR-0056 §E 継承（不可逆 side-effect = orchestrator 専権）

ADR-0056 §E が定義する「subagent ≠ QM（役割分離 SSOT）」を、監査チームにそのまま適用する。

- **subagent（8 チーム + ポリシー準拠判定）**: evidence 生成（finding を structured JSON で出力）が責務。approve / merge / Issue 起票の action 不可。
- **audit-manager（orchestrator）**: subagent 起動 → evidence 物理 verify → filter → 不可逆 action 実行が責務。evidence 生成（finding 自体の捏造）は不可（Echoing 抑制のため自分で finding を作って自分で採用しない）。
- **evidence 配置 SSOT**: structured JSON evidence は main repo 直下の規定ディレクトリに置く（subagent worktree 内のみは NG）。audit-manager は dispatch 後に evidence の物理存在を verify し、不在なら fallback（自筆ではなく再 dispatch ではなく、§3.4 の境界に従い該当 agent を再起動 or BLOCK）する。これは ADR-0056 §E の「evidence 流通 / action 接続点での drift」対策の継承。
- **adversarial evidence の位置づけ（ADR-0068）**: Adversarial Reviewer の反対理由（structured JSON、`must_object_count` を満たす。`tmp/adversarial-evidence/<pr>.json`）は、統合 PR の **merge の前提条件ではない**。作った場合は §3.5 のエビデンス表に添える判断材料とし、反対理由は §3.6 の filter で blocking / Issue / accepted-residual に分ける（blocking が残れば §3.5 の残 NG として merge しない）。**例外は、audit-manager が release branch に自分の修正を append したとき**で、approve の前に adversarial-reviewer へその修正を疑い対象として渡す（§3.8.1 禁則 3。修正の作成者と承認者が同じになる構図を独立検証で補う）。

両者を混同すると drift が再発する（subagent が approve を肩代わり / orchestrator が finding を肩代わりで bias）ため、役割境界を越える動作は禁止する。

### §3.4 2 段 gate 境界（QM vs 監査チーム）

「誰が・いつ・何を判定し・何を判定しないか」を表で固定し、二重判定を防ぐ。

| 項目 | QM（毎時 gate） | 外部品質監査チーム（隔週水曜 gate） |
|---|---|---|
| レビュー対象 PR | feature/fix/docs/* → develop | release/* → main 統合 PR（§3.1） |
| cadence | 毎時 | 隔週水曜 13:00〜17:00 JST、merge は 16:30 まで（[branch-strategy.md §3.1](branch-strategy.md)） |
| gate レーン | 軽量レーン（[branch-strategy.md](branch-strategy.md) §4） | 最重厚レーン（同 §4） |
| 判定の主眼 | per-PR の機能正しさ（AC 充足 / SS / CI 緑 / 場当たり対応検出） | 統合状態の CUJ 横断品質（画面間整合 / 第三者 CUJ 通し体験 / 8 領域監査） |
| **判定すること** | その PR の AC・実装・テスト・UI の正しさ | 統合後の顧客体験・8 領域 finding・competitive gap・マージ判定エビデンス表 |
| **判定しないこと** | 統合後の CUJ 横断品質（= 監査チームの領域） | per-PR 単位の AC 再判定（= QM が develop 取込時点で済ませた領域。監査チームは再判定せず統合状態のみを見る） |
| 不可逆 action 主体 | QM lead 本体（[qm-session.md](qm-session.md) §「④ 承認・merge（lead）」） | audit-manager orchestrator |
| gh アカウント | `ganbariquestsupport-lab`（QM role） | `ganbariquestsupport-lab`（監査 role、base branch で区別） |

- **二重判定の回避原則**: 監査チームは QM が develop 取込時に確定済みの per-PR AC を再判定しない。監査チームは「develop に積み上がった統合状態」を新しい検査対象として扱い、QM が見られない横断品質のみを担う。逆に QM は統合後の CUJ 横断を判定しない。
- **統合 PR の作成者 ≠ 承認者**: 手動統合 PR は Takenori-Kusaka 名義（監査マネージャ session）で、自動発行の統合 / back-merge PR は GitHub App ボット名義（`integration-pr.yml` / `hotfix-back-merge.yml`、ADR-0022 Amendment 5、#3067）で作成し、いずれも `ganbariquestsupport-lab`（監査 role）が approve + merge する。ボットは approve 不能のため作成者 ≠ 承認者分離は承認側で担保される（PO 判断 3 / [branch-strategy.md](branch-strategy.md) §6）。

### §3.5 マージ判定エビデンス基準

audit-manager が統合 PR の merge を判定する際に揃えるべき人間可読エビデンス。E 系 sub-issue でこの形式を自動生成するが、ここでは判定に使う仕様を定義する。

**必須エビデンス（4 点 + NG 0 件条件 + CodeQL new-alert 0 件条件）**:

1. **新機能・修正一覧**: 統合 PR に含まれる develop 上の全変更（feature / fix）を 1 行ずつ列挙（出典 PR 番号 / 変更概要 / 対象領域）。
2. **対応テストケース一覧**: 各変更に対応する unit / integration / E2E / Storybook テストケースを紐付け（変更 × テストの突合表）。
3. **テスト結果表**: 上記テストの実行結果（pass / fail / skip）を最重厚レーン（[branch-strategy.md](branch-strategy.md) §4）の全 job 横断で集約。
4. **自動テストカバレッジ**: カバレッジ値 + ratchet 閾値割れがないこと（ADR-0005 整合）。
5. **NG 0 件エビデンス**: 8 領域 finding のうち severity 閾値以上（§3.6）の未解決 NG が **0 件**であること。残 NG があれば merge しない。
6. **CodeQL new-alert 0 件エビデンス（#4155）**: `ref=refs/pull/<N>/merge` の open code-scanning alert が baseline（`scripts/audit/codeql-baseline.json`）を **1 件も超えない**こと。`CodeQL` check は main の branch ruleset で required にしない方針（[branch-strategy.md](branch-strategy.md) §4「CodeQL の扱い」）であり、**その代替として本条件を NG-0 に含める**。「required でないから赤でも通す」を audit-manager が個別判断することを禁じる（外形が admin bypass と区別できないため、ADR-0022 同型）。

   ```bash
   # 機械取得（CI では ci.yml integration-evidence job が自動実行し evidence.json / job summary に載せる）
   node scripts/audit/check-codeql-alerts.mjs --pr <N>
   gh api "repos/Takenori-Kusaka/ganbari-quest/code-scanning/alerts?state=open&ref=refs/pull/<N>/merge"
   ```

   - 新規 alert 1 件 / baseline ledger 不正（`src/` 混入・`resolutionTrigger` 欠落）/ **未スキャン・API 取得失敗（= 検査不能）** のいずれでも fail する。「検査できなかった」を pass に倒さない
   - baseline は「受容の記録」であって免罪符ではない。各 entry の `resolutionTrigger`（例: その file を次に触るとき）が解消条件の SSOT

判定可読仕様（表イメージ）:

| 変更（出典 PR） | 対象領域 | 対応テストケース | 結果 | カバレッジ影響 | 残 NG |
|---|---|---|---|---|---|
| 例: 機能 A（#NNNN） | admin/activities | unit×N / e2e×M | pass | 閾値内 | 0 |
| 例: 修正 B（#NNNN） | child-home | unit×N / e2e×M | pass | 閾値内 | 0 |

- 全行が pass + 残 NG 合計 0 + CodeQL new-alert 0 件 + カバレッジ閾値割れなし、を満たして初めて audit-manager が merge を実行する。adversarial evidence は前提条件ではない（§3.3）。作った場合、その反対理由のうち §3.6 で blocking に分けたものは残 NG に数える。
- 1 行でも fail / 残 NG > 0 の場合は merge せず、該当を §3.6 の起票/棄却 flow に送る。
- **#3 / #4 は CI artifact `integration-pr-evidence-<run_id>` が自動生成する**（`ci.yml` `integration-evidence` job、#2874。テスト結果表 = toJSON(needs) 横断 + カバレッジ gap map + API 設計書突合）。**#1 / #2 は B-1（#2950）領域**で、artifact 内 placeholder 行を audit-manager run が記入する。
- **finding の SARIF 2.1.0 化 + advisory 評価（#2876）**: 各領域 finding は `scripts/audit/to-sarif.mjs` で SARIF 2.1.0 document に変換され、`integration-evidence` job が「NG-0（severity 3-4 + policy_compliant=false が 0）+ カバレッジ ratchet 達成 + 全 job 緑」を **advisory（非 block）** で評価し evidence.md §5 に出す。advisory は merge を block しない（required_status_checks 未登録、continue-on-error）。**NG の最終確定は本表の audit-manager 人間判定が正本**であり、advisory は CI が機械集約できるスナップショットに限る（EPIC 設計原則 1）。
- **merge commit への attestation 永続化（#2876）**: 統合 PR の merge（main push）を契機に `integration-attest.yml` が SARIF + in-toto Release predicate v0.2（`scripts/audit/generate-release-predicate.mjs`、subject = merge commit SHA / predicate = 含有 PR 一覧 + テスト結果 + NG-0 宣言）を生成し、`actions/attest` で Sigstore 署名 → GH attestations API へ永続化する。これにより `tmp/audit-evidence/` の揮発に依らず、merge 後も attestation（subject = merge commit、digest = `sha1:<merge sha>`）で audit trail（含有 PR 群 × テスト結果 × NG-0 宣言）を改ざん検知付きで遡れる。subject が git commit のため `gh attestation verify`（file / oci:// image 専用）は使えず、GH attestations API を subject digest で照会する: `gh api repos/Takenori-Kusaka/ganbari-quest/attestations/sha1:<merge sha> --jq '.attestations[].bundle.dsseEnvelope.payload' | base64 -d | jq .`。attestation 発行失敗は deploy を阻害せず（独立 job）、predicate / SARIF は artifact `integration-attestation-<run_id>` に degrade backup として残る。
- **merge 方式（#2938 / [branch-strategy.md](branch-strategy.md) §3.1）**: 統合 PR の merge は **merge commit 必須（`gh pr merge --merge`）・squash 禁止**（根拠 SSOT = [branch-strategy.md](branch-strategy.md) §2「統合 PR の自動発行 + merge 戦略 = merge commit（#2871）」）。develop は恒久 branch のため merge 後も削除しない（[qm-session.md](qm-session.md) §レビュー対象レーン と同一規定）。

#### §3.5.1 deps 供給線の監査 scope（#3191、#3190 SIGSEGV 教訓）

8 領域監査の diff scope は原則 `main...release`（統合 PR 自身の差分）だが、これは **「main に既存だが本番未 deploy の deps」を評価対象外にする盲点**を持つ。#3190 では dependabot が `better-sqlite3 12.11.1` を **main 直行 bump**（#3158）したため、release を develop から再カットしても main merge で再流入し、`main...release` diff には現れないまま統合監査で SIGSEGV crash した。

監査チームは deps 起因の本番 crash を見逃さないため、統合 PR 監査時に以下を追加評価する:

1. **deps diff の基準を「前回 deploy 済 main commit」に取る**: `git diff <last-deployed-main-sha>..<release-head> -- package.json package-lock.json infra/package*.json` で、**本番に未反映の deps 変更**（main 直行 bump 含む）を漏れなく洗い出す。`last-deployed-main-sha` は `deploy.yml` / `deploy-nuc.yml` の最新成功 run の commit。
2. **native dep bump の重点監視**: `better-sqlite3` / `sharp` / `bcrypt` / `canvas-confetti` 等 native module の version 変更があれば、最重厚 gate の `deps-supply-chain-check`（`ci.yml`、native-dep-smoke）+ e2e-matrix(demo-free) + deploy-staging health の green を NG-0 条件に必ず含める。
3. **dependabot 直行残骸の検出**: `check-dependabot-target-branch.mjs`（#3072 実効性 gate）が green でも、設定適用前の main 直行残骸 deps が release に残りうる。上記 1 の基準差分で検出する。

これは ADR-0061（band-aid 打破 / shift-left 機械化）の監査側適用であり、機械 gate（`ci.yml deps-supply-chain-check` = #3191 AC1/AC3）+ Dev 着手時チェック（[parallel-implementations.md](../design/parallel-implementations.md) §重量 e2e 敏感領域）+ 本監査 scope の三段で deps 供給線の監査すり抜けを塞ぐ。

### §3.6 棄却運用 flow（全件発露 → filter → 起票/棄却）

問題を 1 件で即棄却せず、全件発露 → 3 段 filter → 起票/棄却 の手順で処理する（PO 判断 7 / EPIC 失敗シナリオ②⑥⑦）。

```
[1] 全件発露
    8 チーム + ポリシー準拠判定が finding を structured JSON で全件出力
    （この時点では棄却しない。固定時間 box 内で発露を完了する）
        │
        ▼
[2] 重複統合
    audit-manager が同一原因・同一箇所の finding をマージし重複を 1 件化
        │
        ▼
[3] severity 閾値
    severity 1-2（軽微）= accepted-residual（PR 本文記録、起票せず）※[5b] へ
    severity 3-4（重大）= 次段の filter へ
        │
        ▼
[4] ポリシー準拠判定 filter
    「あえてそうしているプロダクトポリシー」由来の挙動か判定
      ├─ ポリシー由来（誤検出）→ 棄却（採否 + 根拠 ADR/docs を記録）
      └─ 真の問題         → 次段へ
        │
        ▼
[5] 受容/起票/棄却 の 3 区分（accepted-residual gate、#3487 / ADR-0061 原則 5）
    残った真の問題を {blocking / class-lock 対象 / accepted-residual} に強制分類する。
      ├─ blocking          → 統合 PR を止め、その場で修正 or 即 Issue（severity≥3 必須）
      ├─ class-lock 対象   → 同 root class が 2 instance 目（同 run 内含む）→ instance Issue を
      │                       repeat せず **class 全体を 1 件の fitness function/property test で lock**
      │                       （ADR-0061 原則 2 shift-left。class-lock Issue は class 単位で 1 件まで）
      └─ accepted-residual → Pre-PMF で受容する marginal な残課題。**Issue 化せず** [5b] へ
[5b] accepted-residual の記録
    統合 PR 本文「Accepted residual (Pre-PMF)」section に {finding / severity / 受容理由 / 関連 class}
    を記録（trail は残るが open issue カウントを汚さない）。棄却分は従来通り evidence に記録。
```

- **accepted-residual gate（#3487、最重要）**: adversarial は echoing 抑止（arXiv:2511.09710）のため 3 件の反対理由を**必ず生産**するが、「**生産**」と「**Issue 化**」を分離する。filter 通過 finding のうち Pre-PMF で受容可能な marginal は Issue 化せず PR 本文に記録する。これにより「1 PR ≈ 1 follow-up」の比例（merge 行為が generator）を発生源で断つ。**ガード**: severity ≥ high（3-4）は accepted-residual 化禁止（必ず blocking か Issue）。誤って genuine bug を residual に落とすのを防ぐ。根拠: ISTQB pesticide-paradox / absence-of-errors-fallacy、Bach 停止ヒューリスティクス、Lehman Law VI（open 増は正常、brake 不在が病理）。
- **class-lock 優先（#3487）**: 同 root class（TOCTOU / import 値検証 / reset 完全性 / supply-chain pin 等）が 2 回目に露見したら、instance Issue を N 件起票せず class 全体を 1 件の機械 guard で lock する（ADR-0061 原則 2）。
- **無限棄却ループの回避**: severity 閾値で打ち切り、閾値未満は accepted-residual（記録のみ）。各 run は固定時間 box で完了する（EPIC 失敗シナリオ⑥）。
- **起票の実行主体**: Issue 起票の**実行**は audit-manager（不可逆 action）。問題起票チームは草稿生成まで（§3.1 / §3.3）。
- **誤起票防止**: ポリシー準拠判定 filter（pre-pmf-check / brand-check / adversarial-reviewer 統合）で、Anti-engagement（ADR-0012）・Pre-PMF scope（ADR-0010）・ブランド規約に基づく意図的挙動を Issue 化しない。

### §3.7 初回事前準備ゲート（baseline run 着手前に充足必須）

監査 run（特に初回 baseline）を着手する前に、以下 5 項目を audit-manager が検証する。1 項目でも未整備なら、その項目を最初の finding として扱い（無視して run を始めない）、対応 sub-issue へ紐付ける。各項目は最重厚レーン（[branch-strategy.md](branch-strategy.md) §4）が main 取込を保証するための前提。

| # | 事前準備項目 | 充足条件 | 検証方法 |
|---|---|---|---|
| 1 | ブランチ戦略整合 | cutover 済（`BRANCH_STRATEGY_CUTOVER_AT` 設定）/ main・develop ruleset active / lane 判定 SSOT 稼働 | `gh api .../rulesets` + `gh api .../actions/variables` + lane gate の実 PR 通過実績 |
| 2 | staging 環境構築 | develop→main 取込**前**に検証できる staging stack（AWS / NUC）が起動し、本番と同一構成で疎通する | staging deploy workflow の存在 + 疎通 health（本番 deploy workflow とは別系統であること） |
| 3 | 統合 PR 発行準備 | 統合 PR 専用 template（含有 PR 一覧 + §3.5 エビデンス表 + 監査 run リンク）と lane-aware gate が揃い、feature 観点で誤 fail しない | 統合 PR template の存在 + `pr-lane` 判定が integration レーンへ正しく分類 |
| 4 | main 取込最終品質 CI | 最重厚レーン全 job が release/* → main（および develop → main）で trigger し、AC/template gate が統合観点に切替わる | `ci.yml` heavy job の base_ref filter（`head_ref==develop \|\| release/*`）+ pr-merge/ac gate の lane-aware 化状態 |
| 5 | 実機 e2e（AWS + NUC、マイグレ込み起動） | 本番 deploy 後、AWS 版・ローカル NUC 版の両方で **過去状態からマイグレーション込みで正常起動** し、post-deploy e2e/smoke が緑 | deploy workflow 内の migration step + post-deploy e2e/health（self-hosted runner 含む） |

- **未整備項目の扱い**: §3.6 の起票/棄却 flow に乗せ、対応 sub-issue（EPIC #2861 の A/B/C/D/E 系）へ紐付ける。前提未整備で実施できない検査領域は「実施不能」と run 結果に明記し（無言 skip しない）、充足後に再実施する。
- **段階導入**: 全 5 項目が揃うまでは、充足済み項目に対応する検査領域のみで部分 run を回し、残りは finding として可視化する。

### §3.8 毎回 run の標準 9 ステップ（release/* → main 統合監査サイクル、branch-strategy.md §3.1）

事前準備ゲート（§3.7）充足後、各 run（隔週水曜 gate）は以下 9 ステップを実行する。audit-manager が orchestrate し、deep research / テスト追加 / 起票は subagent へ dispatch、不可逆 action（PR 発行 / merge / 起票実行）は orchestrator 専権（§3.3）。

> **step 番号は依存関係であって実行順ではない（#4171）。** step N は「step N-1 の**出力を必要とする**」ことだけを意味する。依存が無いものは**並列に起動してよい**。
>
> **特に cut（step 6）直後は、統合 PR の CI 待ちと領域監査を並列で走らせる。** 領域監査は release HEAD の **コード**を読むのであって CI の**結果**を必要としない。CI 結果が要るのは step 7 の fail triage だけ。
>
> 第 19 回 run の実測（#4171）: **CI 待ち 4 回 × 15〜20 分**のうち、CI 結果を見てから領域監査を始めた場面があった。**この待ちは削れる**。

| step | 内容 | 主体 | 不可逆 |
|---|---|---|---|
| 1 | develop→main の変更差分を整理（含有 feature/fix を §3.5 一覧化） | audit-manager | — |
| 2 | 差分に対し実施すべきテスト範囲を洗い出す（影響領域 × テスト種別） | 技術調査 / テスト品質 | — |
| 3 | テスト範囲・方針・影響範囲見積もりを deep research し抜け漏れを確認 | 技術調査（deep-research） | — |
| 4 | テストケース一覧 + 自動テスト追加（E2E / Storybook / API）。**develop に既存のテストとの網羅性マッピング**を行い冗長を排除 | テスト品質 | — |
| 5 | 追加テスト一式を **develop ブランチへ PR** として提出 | audit-manager（PR 発行） | **可** |
| 6 | テスト取込後の develop の**特定コミットを凍結**し `release/<YYYY-MM-DD>` を cut → **release/* → main 統合 PR を発行**（題名は `[統合] release/<YYYY-MM-DD> → main`、回数は入れない。branch-strategy.md §3.1。以後 develop が動いても release HEAD 不変＝frozen 標的で監査が無効化されない） | audit-manager（PR 発行） | **可** |
| 7 | 統合 PR の全 CI 成功を確認。fail は **1 件で止めず全件洗い出し**、各々 deep research で真因特定・なぜなぜ分析・横展開（影響範囲）まで行い **Issue 起票**。監査中の修正は release branch への commit（append）で対応するが、**approve 後に append したら、append 後の HEAD を監査し直してから再 approve する**（自分の修正なら §3.8.1 禁則 3 の独立検証を経る。`PR_Mearge` は `dismiss_stale_reviews_on_push=false` のため stale approval が残り未監査差分が merge され得る。approve HEAD = merge HEAD を一致させる） | audit-manager（起票） + 各領域 agent | **可** |
| 8 | 全緑なら統合 PR を **merge commit（`gh pr merge --merge`、squash 禁止、§3.5 / branch-strategy.md §3.1）** で merge → 本番 deploy actions を watch し成功確認 → **main → develop back-merge sync PR** で main の merge commit を develop へ取り込む（§5 / #2951・#3061） | audit-manager（merge） | **可** |
| 9 | deploy 完了後、本番 **AWS 版・ローカル NUC 版の両方へ health check** | audit-manager + deploy-verify skill | — |

- **全件発露原則（step 7）**: CI fail は最初の 1 件で止めず、固定時間 box 内で全 fail を発露させてから triage する（§3.6 / EPIC 失敗シナリオ⑥）。起票 Issue には真因・なぜなぜ・横展開（同種 defect の他箇所）を必須記載する（ADR-0003 Issue 品質）。
- **adversarial evidence を作るなら「処置が全部終わってから 1 回」に寄せる（#4171）**: evidence は merge の前提ではない（§3.3）が、`scripts/verify-adversarial-output.mjs` で verify する場合は **TTL 30 分**で判定されるため、`生成 → 指摘を処置 → 本文更新 → 再生成` のループを回すと切れる。**処置を要する指摘を先に集めきってから最後に 1 回生成する。**
  - 第 19 回 run の実測: **4 世代生成したうち 1 世代は「TTL が切れたから作り直しただけ」**で、監査上の価値はゼロだった
  - **ただし release branch に append したら、append 前に作った evidence は判断材料に使わない**（append 後の差分を見ていない）。**寄せてよいのは「処置前の先取り生成」であって、append 後の独立検証（§3.8.1 禁則 3）を省くことではない**。省くと stale approval で未監査差分が merge される
- **冗長テスト回避（step 4）**: develop 取込時点で feature PR が追加済みのテストと突合し、同一観点の二重追加を避ける。監査チームが足すのは「統合状態でしか検出できない CUJ 横断テスト」に限る（§3.4 二重判定回避と同型）。
- **健全性確認（step 9）**: AWS / NUC の health check は deploy-verify skill を再利用する。NUC 版は self-hosted runner（`local_nuc`）経由で実機起動を確認する（§3.7 #5 と対）。NUC 側 health の実体は **NUC staging の post-deploy health**（`deploy-nuc-staging.yml` の `localhost:3100/api/health` 200 + `schema.schemaValid=true` assert、#2872 AC8）、AWS 側 health の実体は **AWS staging の post-deploy health**（`deploy-aws-staging.yml` の `<StagingFunctionUrl>api/health` 200、#2873。DSQL backend は lazy migration を呼ばず、schema は前段の `Provision DSQL schema` step（`dsql:migrate`）が適用するため、health step では schema を assert しない）であり、統合 PR の 1 run で両系統を確認する。各 endpoint / schema 検証は [../../.claude/skills/deploy-verify/SKILL.md](../../.claude/skills/deploy-verify/SKILL.md) §「§3.8 step 9」が SSOT。

### §3.8.1 merge 判断の 3 禁則

#### 禁則 1: 時刻・環境が変わって緑になったことを、修正の証拠にしない

**再実行で緑になっても、それを修正が効いた根拠にしない。** 時刻依存 / 環境依存のテストは、欠陥を残したまま条件が変われば緑になる。

- **根拠にしてよいのは、失敗条件を再現した状態での緑**。TZ 依存なら `TZ=UTC` / `TZ=Asia/Tokyo` の双方をローカル実測する
- 「re-run したら通ったので flake」で流さない。**次の同じ条件で必ず再発する**

#### 禁則 2: gate を修正する PR が、その gate に検査されないまま merge されない

**gate を直す変更ほど、その gate 自身の検査を通す。** 直した gate が走らないまま入ると、「直したつもり」が本番まで届く。**Draft の間は required check が `skipping` になる**ため、gate を再武装する PR ほどこの形に落ちやすい。

#### 禁則 3: 自分が append した修正を、独立検証なしに自分で承認しない

§3.8 step 7 は「監査中の修正は release branch への append」を認めるが、**append した本人が承認者でもある構図**になる。

- **append 後は adversarial-reviewer を dispatch し直し**、**自分の修正を明示的な疑い対象として渡す**（adversarial evidence は一般には merge の前提ではない（ADR-0068）が、自分の修正を自分で承認するこの構図では、これが独立検証の手段になる）
- 特に「assertion を実質的に弱めていないか」「『製品は正常』判定が環境からの推論に依存していないか」を渡す
- **approve は最後に置く**（`dismiss_stale_reviews_on_push=false` のため approve 後の append は stale approval を残す）

### §3.5.2 `Closes` 集約の限界と over-close の防止

**`integration-pr-body.mjs` は PR 単位の closing keyword しか見ない。** 「同一 release 内で複数 PR が 1 Issue の AC を分担し、各 PR が partial として `no-issue-close` を宣言する」ケースを原理的に検出できない。

**集約 `Closes #N` に追加する前に、Issue 本文の AC を実測する。**

```bash
gh issue view <N> --json body --jq '.body' | grep -c '^- \[ \]'
```

- **未チェックが残っていれば集約しない**
- **AC に運用行為（実機確認 / 退避の記録 / Dashboard 設定確認）が含まれる Issue は集約しない。** コードの merge では充足しないため over-close になる
- EPIC の着手順先頭にある **唯一の open tracker** を auto-close しない。追跡者が消える

#### 集約を「書いたつもり」で終わらせない — 下書きの着地確認（#4170 AC2）

同じ `#4129` の一件で、監査は「`Closes #4129` を追加した」と PO に報告したが、**編集したのはローカル下書きだけで実 PR body には存在しなかった**。他のずれ（本文が古い）と違い、`Closes` の欠落は **GitHub の auto-close が発火しない**という副作用を伴い、merge されると main 上の恒久記録になる。

**運用**: 統合 PR body の下書きを **`tmp/pr-bodies/<PR 番号>.md`** に置く。下書きと実 body の close 宣言の照合は `.claude/hooks/gate-approve.mjs` が持っていたが、**ADR-0068 / #4571 で hook の呼び出しを外したため自動照合は走らない**。手で確認する:

```bash
node scripts/check-pr-body.mjs --pr <N> --verify-closes-landed tmp/pr-bodies/<N>.md
```

**`grep` で代替しない。** `grep -c "Closes #4129"` は撤回経緯の言及にもヒットする（PR #4152 の実 body で実測 4 件、実際の close 宣言は 0 件）。判定は行頭一致 SSOT（`integration-pr-body.mjs` の `extractClosedIssues`）に委譲されている。

本 gate は **required CI にしない**（本文修正のたびに最重厚レーンを回すと CI 待ちが伸びるため）。本文の state / label 一致・件数照合（#4170 AC1 / AC3 / AC4）は本 gate の対象外で、依然として §3.8 step 7 の目視と adversarial に委ねられている。

### §3.9 非 critical PR サンプリング監査（complacency 対策、#3862）

`po-decision:required` label（[pr-review SKILL.md](../../.claude/skills/pr-review/SKILL.md) §Step 0 の triage）が付かない非 critical PR は、PO 決裁ブリーフを経由せず QM / 監査チームの判定のみで merge される。この経路を放置すると **PO がプロダクトの実態を知る機会を失う** + **AI レビューへの追認（automation complacency / rubber-stamping）が検知不能になる**ため、抜き取り監査を運用に組み込む。

**運用定義**:

1. **抽出**: 統合 PR 監査 run（§3.8）ごとに、含有 feature/fix PR のうち `po-decision:required` 非該当のものから **無作為に 1〜2 件**を audit-manager が抽出する（run 内に非該当 PR が無ければ skip し evidence に明記）。
2. **提示**: 抽出 PR について audit-manager が「変更概要 / 顧客面の変化（実機挙動）/ AI（QM・監査）の判定結果」を 5 分読了以内の人間可読サマリで PO に提示し、**PO が直接レビュー**する（ブリーフ一枚絵 (#3918) のうち ①リスク / ④顧客面の変化 / ⑤判断依頼 相当の縮約版で足りる）。
   - **一枚絵の可読性も評価軸に含める** (#3918 AC4): 抽出 PR が `po-decision:required` ブリーフを持つ場合、「PO が図 1 枚 + SS だけで判断できたか / 補足を開かざるを得なかったか」を evidence に記録し、不可読なら様式改善を #3918 系 follow-up に乗せる。
3. **complacency 指標**: PO 判定と AI 判定の一致 / 不一致を run ごとに evidence へ記録する。**高一致の継続は good performance ではなく complacency の兆候**として扱う（LLM review 追認バイアスの実証研究、#3862 deep research）。不一致 0 が続く場合は「AI が正しい」と結論せず、(a) 抽出件数を増やす、(b) triage パス表（`.github/labeler.yml` `po-decision:required`）と Step 0-2 判断層 checklist を見直す、のいずれかを実施する。
4. **不一致時**: PO 指摘は §3.6 の起票/棄却 flow に乗せる。triage の false negative（本来 `po-decision:required` であるべきだった）と判明した場合は、labeler glob + `tests/unit/github/po-decision-labeler.test.ts` の代表パスを同一 PR で追加し class を lock する（ADR-0061 原則 2）。

## §4 関連参照

| 参照先 | 役割 |
|---|---|
| [branch-strategy.md](branch-strategy.md) | ブランチ運用・gate 二層・merge 責任分担の上流 SSOT（§6 役割分担を継承）。全 workflow の gate × lane 帰属・required context は [branch-strategy.md §4「全 workflow の gate × lane 対応表」](branch-strategy.md) を参照（#2948、本ファイルには workflow 一覧を置かない） |
| [qm-session.md](qm-session.md) | QM の lead + subagent 構造（audit-manager がこれを継承） |
| [../decisions/0056-qm-drift-prevention-by-structural-agent-constraint.md](../decisions/0056-qm-drift-prevention-by-structural-agent-constraint.md) | §E 役割分離 SSOT（不可逆 side-effect = orchestrator 専権） |
| [../decisions/0022-admin-bypass-disable-qm-approve.md](../decisions/0022-admin-bypass-disable-qm-approve.md) | 作成者 ≠ 承認者分離・admin bypass 禁止 |
| [../decisions/0010-pre-pmf-scope-judgment.md](../decisions/0010-pre-pmf-scope-judgment.md) | Pre-PMF scope 判断（監査体制の bucket A 整合） |
| EPIC #2861 | 5 phase 実装計画（本ファイルは A1、実装は B/C/D/E 系 sub-issue が担う） |
