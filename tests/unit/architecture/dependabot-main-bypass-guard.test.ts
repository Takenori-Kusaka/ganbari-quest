// tests/unit/architecture/dependabot-main-bypass-guard.test.ts
// #4544 — dependabot の main 直行を止める装置に fail-open を作らない。
//
// ## 何を守る test か
//
// dependabot の **security 更新** は `.github/dependabot.yml` の `target-branch: develop` を
// 無視して default branch (= main) に PR を作る（GitHub 仕様。設定では直せない）。
// #3190 / #3920 / #4251 / #4271 / #4272 / #4422 / #4532 と再発し続けている class で、
// 止める装置は #3922（fail-close）/ #4273（retarget コマンドの案内）で既に入っている。
//
// 本 test が固定するのは、その装置に残っていた **2 つの fail-open** である:
//
//   [G1] `main-pr-base-guard` の bot 分岐が repository variable `BRANCH_STRATEGY_CUTOVER_AT` の
//        早期 exit より **前** にあること。旧実装は後ろにあり、variable が未設定 / 改名 / typo に
//        なった瞬間に bot の main 直行検出まで道連れで黙って消えていた。cutover の grandfather は
//        「人が作った既存 open PR を止めない」ための経過措置であり、bot の main 直行とは無関係。
//   [G2] `dependabot-auto-merge.yml` の auto-merge 起動が base=develop に限定されていること。
//        main 向け PR に auto-merge を武装したまま置くと、guard の条件が変わった瞬間に監査を
//        通らないまま main へ merge = 本番 deploy が走る（PR #4532 で武装しなかったのは
//        「人の commit を検出した」偶然の副作用であり、base を見た結果ではない）。
//   [G3] base が後から main に変わったとき、**既に有効な auto-merge を解除する**こと (#5097)。
//        GitHub は base 変更で auto-merge を解除せず、ci.yml は `edited` を購読しない (#4171) ため、
//        develop レーンの緑のまま main へ auto-merge された。base 変更単体 (edited) は
//        pr-base-change-guard.yml、作り直し (synchronize) は dependabot-auto-merge.yml が受ける。
//
// ## なぜ workflow の文字列を test で見るのか
//
// この 2 つの条件は **bot が main 向け PR を作ったときにしか評価されない**。通常の PR では
// 1 度も通らないため、条件が緩んでも誰も気づかない。静的に固定しておく
// （`main-pr-base-guard-message.test.ts`（#4273）と同じ理由。あちらは「fail メッセージが
// 直し方を出しているか」、本 test は「そもそも fail に到達するか」で観点が異なる）。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const CI_WORKFLOW = '.github/workflows/ci.yml';
const AUTO_MERGE_WORKFLOW = '.github/workflows/dependabot-auto-merge.yml';
const BASE_CHANGE_WORKFLOW = '.github/workflows/pr-base-change-guard.yml';

type Step = { name?: string; if?: string; run?: string };
type Workflow = {
	on: { pull_request?: { types?: string[] } };
	jobs: Record<string, { if?: string; steps: Step[] }>;
};

function loadWorkflow(file: string): Workflow {
	return parse(readFileSync(file, 'utf-8')) as Workflow;
}

/** `main-pr-base-guard` job の本文（次の job 定義までを job の範囲とする）。 */
function guardJobBody(): string {
	const workflow = readFileSync(CI_WORKFLOW, 'utf-8');
	const start = workflow.indexOf('  main-pr-base-guard:');
	expect(start, `${CI_WORKFLOW} に main-pr-base-guard job が無い`).toBeGreaterThan(-1);
	const rest = workflow.slice(start + 1);
	const nextJob = rest.search(/\n {2}(?:#|[a-z][a-z0-9-]*:)/);
	return nextJob < 0 ? rest : rest.slice(0, nextJob);
}

describe('#4544 dependabot の main 直行 guard に fail-open を作らない', () => {
	it('[G1] bot 分岐は CUTOVER_AT の早期 exit より前にある（variable 未設定でも bot を止める）', () => {
		const body = guardJobBody();

		const botBranch = body.indexOf('dependabot\\[bot\\]|renovate\\[bot\\]');
		expect(botBranch, 'bot 分岐が無い（#3922 の fail-close が消えている）').toBeGreaterThan(-1);

		// CUTOVER_AT 未設定時に早期 exit する箇所（`if [ -z "$CUTOVER_AT" ]`）。
		const cutoverEarlyExit = body.indexOf('-z "$CUTOVER_AT"');
		expect(cutoverEarlyExit, 'CUTOVER_AT の早期 exit が見つからない').toBeGreaterThan(-1);

		expect(
			botBranch,
			'bot 分岐が CUTOVER_AT 早期 exit より後ろにある = repository variable を外すだけで ' +
				'dependabot の main 直行検出が黙って無効化される（#4544 が塞いだ fail-open の再混入）',
		).toBeLessThan(cutoverEarlyExit);
	});

	it('[G1] bot 分岐は grandfather（PR 作成日時比較）より前にある', () => {
		const body = guardJobBody();
		const botBranch = body.indexOf('dependabot\\[bot\\]|renovate\\[bot\\]');
		const grandfather = body.indexOf('$PR_CREATED_AT');
		expect(grandfather, 'grandfather 判定が見つからない').toBeGreaterThan(-1);
		expect(
			botBranch,
			'bot 分岐が grandfather より後ろにある = cutover 前に作られた bot PR が免除される',
		).toBeLessThan(grandfather);
	});

	it('[G2] auto-merge の起動は base=develop に限定されている', () => {
		const workflow = readFileSync(AUTO_MERGE_WORKFLOW, 'utf-8');
		const enableStep = workflow.indexOf('Enable auto-merge');
		expect(enableStep, `${AUTO_MERGE_WORKFLOW} に auto-merge 起動 step が無い`).toBeGreaterThan(-1);

		// step 名から `gh pr merge --auto` までが起動 step の条件範囲。
		const mergeCall = workflow.indexOf('gh pr merge --auto', enableStep);
		expect(mergeCall, 'auto-merge を起動する `gh pr merge --auto` が無い').toBeGreaterThan(-1);
		const stepBody = workflow.slice(enableStep, mergeCall);

		expect(
			stepBody,
			'auto-merge 起動 step が base を判定していない = main 向け dependabot PR に auto-merge が ' +
				'武装し、guard の条件が変わった瞬間に監査を通らず main へ merge されうる（#4544）',
		).toMatch(/github\.event\.pull_request\.base\.ref\s*==\s*'develop'/);
	});

	it('[G3] base が main に変わった edited で auto-merge を解除する (#5097)', () => {
		const wf = loadWorkflow(BASE_CHANGE_WORKFLOW);
		expect(wf.on.pull_request?.types, 'base 変更は edited にしか載らない').toContain('edited');

		const jobs = Object.values(wf.jobs);
		expect(jobs).toHaveLength(1);
		const [job] = jobs;
		if (!job) throw new Error(`${BASE_CHANGE_WORKFLOW} に job が無い`);
		// 本文編集では起動しない (changes.base で絞る) / main に変わったときだけ動く。
		expect(job.if).toMatch(/github\.event\.changes\.base\s*!=\s*null/);
		expect(job.if).toMatch(/github\.event\.pull_request\.base\.ref\s*==\s*'main'/);
		const runs = job.steps.map((s) => s.run ?? '').join('\n');
		expect(runs, 'auto-merge を解除していない').toMatch(/gh pr merge\b[^\n]*--disable-auto/);
		// payload の auto_merge は古いことがある (#5097: 別 run が 2 分後に有効化した)。実行時点の値を見る。
		expect(runs, '実行時点の auto-merge 状態を取り直していない').toMatch(
			/gh pr view\b[^\n]*autoMergeRequest/,
		);
		expect(
			JSON.stringify(job.steps),
			'payload の pull_request.auto_merge で解除を判定している (#5136 Platform レビュー)',
		).not.toMatch(/pull_request\.auto_merge/);
	});

	it('[G3] dependabot-auto-merge.yml は job の先頭で、実行時点の base が develop 以外なら auto-merge を解除する (#5097)', () => {
		const wf = loadWorkflow(AUTO_MERGE_WORKFLOW);
		const [job] = Object.values(wf.jobs);
		if (!job) throw new Error(`${AUTO_MERGE_WORKFLOW} に job が無い`);
		const [first] = job.steps;
		// 先頭に置くのは、後続 step (fetch-metadata 等) の失敗で解除が飛ばないため。
		expect(first?.run ?? '', '先頭 step が auto-merge を解除していない').toMatch(
			/gh pr merge\b[^\n]*--disable-auto/,
		);
		expect(first?.if, '解除 step を payload の条件で絞っている').toBeUndefined();
		expect(first?.run ?? '', '実行時点の base を取り直していない').toMatch(
			/gh pr view\b[^\n]*baseRefName/,
		);
	});

	it('[G3] auto-merge の有効化は直前に実行時点の base を取り直す (#5097)', () => {
		const wf = loadWorkflow(AUTO_MERGE_WORKFLOW);
		const steps = Object.values(wf.jobs).flatMap((j) => j.steps);
		const enable = steps.find((s) => /gh pr merge\b[^\n]*--auto\b/.test(s.run ?? ''));
		if (!enable?.run) throw new Error('auto-merge を有効化する step が無い');
		// #5097: payload の base=develop の run が、実際の base が main になった 2 分後に有効化した。
		const view = enable.run.search(/gh pr view\b[^\n]*baseRefName/);
		const arm = enable.run.search(/gh pr merge\b[^\n]*--auto\b/);
		expect(view, '有効化の前に現在の base を取り直していない').toBeGreaterThanOrEqual(0);
		expect(view).toBeLessThan(arm);
	});
});
