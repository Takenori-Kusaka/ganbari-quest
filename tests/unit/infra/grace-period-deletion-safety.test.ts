// tests/unit/infra/grace-period-deletion-safety.test.ts
// #4327: 顧客データ物理削除まわりの infra 側不変条件。
//
// 守る不変条件:
//   [A] 部分失敗が CloudWatch の専用 metric / alarm に乗る (観測)
//   [B] CDK の literal 検索語がアプリ側の SSOT と一致する (drift)
//   [C] 自動リトライ: 冪等な cron では維持し、物理削除は切らない限り復活させない
//   [D] kill-switch env がアプリ Lambda に配られている (呼ばれても消さない防御)
//
// [C] / [D] は「宣言したつもりで配線が無い」を防ぐため synth 済み template を見る。
// context stub パターンは tests/unit/infra/entitlement-fail-closed-alarm.test.ts を踏襲。

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as events from 'aws-cdk-lib/aws-events';
import * as eventsTargets from 'aws-cdk-lib/aws-events-targets';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import { beforeAll, describe, expect, it } from 'vitest';
import { ComputeStack } from '../../../infra/lib/compute-stack';
import { NetworkStack } from '../../../infra/lib/network-stack';
import { ALARM_NOTIFY_POLICY } from '../../../infra/lib/ops-alert-policy';
import { GRACE_PERIOD_PARTIAL_FAILURE_LOG_TERM, OpsStack } from '../../../infra/lib/ops-stack';
import { StorageStack } from '../../../infra/lib/storage-stack';
import { GRACE_PERIOD_PARTIAL_FAILURE_LOG_TERM as APP_LOG_TERM } from '../../../src/lib/server/services/grace-period-service';

// cspell:ignore TESTPOOL

const env: cdk.Environment = { account: '000000000000', region: 'us-east-1' };
const ALARM_NAME = 'ganbari-quest-grace-period-partial-failure';

function makeApp(extraContext: Record<string, unknown> = {}): cdk.App {
	return new cdk.App({
		context: {
			'hosted-zone:account=000000000000:domainName=ganbari-quest.com:region=us-east-1': {
				Id: '/hostedzone/Z00000000000000000000',
				Name: 'ganbari-quest.com.',
			},
			'ssm:account=000000000000:parameterName=/ganbari-quest/cognito/user-pool-id:region=us-east-1':
				'us-east-1_TESTPOOL',
			'ssm:account=000000000000:parameterName=/ganbari-quest/cognito/client-id:region=us-east-1':
				'test-client-id',
			'ssm:account=000000000000:parameterName=/ganbari-quest/cognito/domain:region=us-east-1':
				'auth.ganbari-quest.com',
			'ssm:account=000000000000:parameterName=/ganbari-quest/context-token-secret:region=us-east-1':
				'test-context-token-secret',
			opsSecretKey: 'test-ops-secret-key',
			parentGateCookieSecret: 'test-parent-gate-secret-do-not-use-do-not-use',
			...extraContext,
		},
	});
}

function build(extraContext: Record<string, unknown> = {}): {
	ops: Template;
	compute: Template;
} {
	const app = makeApp(extraContext);
	const storage = new StorageStack(app, 'TestStorage', { env });
	const compute = new ComputeStack(app, 'TestCompute', {
		env,
		assetsBucket: storage.assetsBucket,
		repository: storage.repository,
	});
	const network = new NetworkStack(app, 'TestNetwork', {
		env,
		functionUrl: compute.functionUrl,
		// #4280: front door shared secret (NetworkStackProps 必須)。テスト用ダミー値。
		originVerifySecret: 'test-origin-verify-secret-0000000000000000',
		domainName: 'ganbari-quest.com',
		certificateArn: 'arn:aws:acm:us-east-1:000000000000:certificate/test',
		demoFunctionUrl: compute.demoFunctionUrl,
	});
	const ops = new OpsStack(app, 'TestOps', {
		env,
		lambdaFn: compute.fn,
		distribution: network.distribution,
		functionUrl: compute.functionUrl,
		cronDispatcherFn: compute.cronDispatcherFn,
		appLogGroup: compute.appLogGroup,
		opsEmail: 'ops@example.com',
	});
	return { ops: Template.fromStack(ops), compute: Template.fromStack(compute) };
}

let opsTemplate: Template;
let computeTemplate: Template;
let computeDisabledTemplate: Template;

beforeAll(() => {
	const built = build();
	opsTemplate = built.ops;
	computeTemplate = built.compute;
	computeDisabledTemplate = build({ gracePeriodDeletionDisabled: 'true' }).compute;
}, 240_000);

describe('#4327 [A] 部分失敗が専用の metric / alarm に乗る', () => {
	it('[A1] MetricFilter が期待の pattern / metric で作られる', () => {
		opsTemplate.hasResourceProperties('AWS::Logs::MetricFilter', {
			FilterPattern: `"${GRACE_PERIOD_PARTIAL_FAILURE_LOG_TERM}"`,
			MetricTransformations: Match.arrayWith([
				Match.objectLike({
					MetricNamespace: 'GanbariQuest/Deletion',
					MetricName: 'GracePeriodPartialFailure',
					MetricValue: '1',
					DefaultValue: 0,
				}),
			]),
		});
	});

	// cron は 1 日 1 回しか走らない。継続 window を待つ設計にすると気付くまで丸 1 日以上
	// かかり、その間に翌日の実行がさらに削除を進める。1 件で即発火させること。
	it('[A2] Alarm は 1 件で即発火し、SNS topic に接続されている', () => {
		opsTemplate.hasResourceProperties('AWS::CloudWatch::Alarm', {
			AlarmName: ALARM_NAME,
			Namespace: 'GanbariQuest/Deletion',
			MetricName: 'GracePeriodPartialFailure',
			Threshold: 1,
			EvaluationPeriods: 1,
			DatapointsToAlarm: 1,
			TreatMissingData: 'notBreaching',
			AlarmActions: Match.anyValue(),
		});
	});

	it('[A3] 通知方針 (ALARM_NOTIFY_POLICY) に宣言されている', () => {
		expect(ALARM_NOTIFY_POLICY[ALARM_NAME]).toBeDefined();
		expect(ALARM_NOTIFY_POLICY[ALARM_NAME]?.reason.length).toBeGreaterThan(20);
	});
});

describe('#4327 [B] 検索語 SSOT の drift', () => {
	it('[B1] CDK の literal がアプリ側の定数と一致する', () => {
		expect(GRACE_PERIOD_PARTIAL_FAILURE_LOG_TERM).toBe(APP_LOG_TERM);
	});

	it('[B2] endpoint が実際にその定数で log を書いている', () => {
		const source = fs.readFileSync(
			path.resolve(__dirname, '../../..', 'src/routes/api/cron/grace-period-deletion/+server.ts'),
			'utf-8',
		);
		expect(source).toContain('logger.error(GRACE_PERIOD_PARTIAL_FAILURE_LOG_TERM');
	});
});

describe('#4327 [C] cron の自動リトライ', () => {
	// 失敗した cron を再試行するのは **Lambda の非同期呼び出し** (既定 2 回) であって EventBridge
	// ではない。target の RetryPolicy は「Lambda に届けられなかったとき」の再送回数でしかなく、
	// 0 にしても関数の失敗は再試行される。よって検査は Lambda 側の EventInvokeConfig を見る。
	const DELETION_JOB = 'grace-period-deletion';
	const KILL_SWITCH_ENV = 'GRACE_PERIOD_DELETION_DISABLED';
	/** Lambda 非同期呼び出しの既定の再試行回数。 */
	const LAMBDA_DEFAULT_RETRIES = 2;

	/** 関数を起動しうるもの (EventBridge Rule / EventBridge Scheduler)。名前では絞らない。 */
	interface Trigger {
		label: string;
		targets: Array<Record<string, unknown>>;
		/** target の関数の logical ID。関数そのものを指していなければ undefined。 */
		functionIds: Array<string | undefined>;
		/** 物理削除を起動すると名前か送信内容から分かるもの。 */
		isDeletion: boolean;
	}

	function toTrigger(
		logicalId: string,
		name: unknown,
		targets: Array<Record<string, unknown>>,
	): Trigger {
		return {
			label: typeof name === 'string' ? name : logicalId,
			targets,
			functionIds: targets.map((t) => {
				const getAtt = (t.Arn as { 'Fn::GetAtt'?: [string, string] } | undefined)?.['Fn::GetAtt'];
				return getAtt?.[1] === 'Arn' ? getAtt[0] : undefined;
			}),
			isDeletion: JSON.stringify([name, targets]).includes(DELETION_JOB),
		};
	}

	function triggers(template: Template): Trigger[] {
		const rules = Object.entries(template.findResources('AWS::Events::Rule')).map(([id, r]) => {
			const p = r.Properties as { Name?: unknown; Targets?: Array<Record<string, unknown>> };
			return toTrigger(id, p.Name, p.Targets ?? []);
		});
		const schedules = Object.entries(template.findResources('AWS::Scheduler::Schedule')).map(
			([id, r]) => {
				const p = r.Properties as { Name?: unknown; Target?: Record<string, unknown> };
				return toTrigger(id, p.Name, p.Target ? [p.Target] : []);
			},
		);
		return [...rules, ...schedules];
	}

	/** 物理削除が「呼ばれたら消す」状態で配られるか。停止と言い切れなければ有効とみなす。 */
	function isDeletionEnabled(template: Template): boolean {
		const values = Object.values(template.findResources('AWS::Lambda::Function'))
			.map(
				(r) =>
					(r.Properties as { Environment?: { Variables?: Record<string, unknown> } }).Environment
						?.Variables ?? {},
			)
			.filter((v) => KILL_SWITCH_ENV in v)
			.map((v) => v[KILL_SWITCH_ENV]);
		return values.length === 0 || values.some((v) => v !== 'true');
	}

	/** 関数が失敗したときに Lambda が再試行する回数。 */
	function lambdaRetries(template: Template, functionId: string): number {
		const config = Object.values(template.findResources('AWS::Lambda::EventInvokeConfig'))
			.map(
				(r) =>
					r.Properties as {
						FunctionName?: { Ref?: string };
						Qualifier?: unknown;
						MaximumRetryAttempts?: number;
					},
			)
			.find((p) => p.FunctionName?.Ref === functionId && p.Qualifier === '$LATEST');
		return config?.MaximumRetryAttempts ?? LAMBDA_DEFAULT_RETRIES;
	}

	/** 物理削除が、失敗時に自動で再走しうる理由の一覧。 */
	function deletionRetryProblems(template: Template): string[] {
		const all = triggers(template);
		const deletions = all.filter((t) => t.isDeletion);
		// 起動元の名前や種類は網羅できない。「削除は有効なのに起動元が分からない」を不合格にして、
		// 検査が何も見ないまま通るのを防ぐ。
		if (deletions.length === 0) {
			return isDeletionEnabled(template) ? ['削除が有効なのに、起動元を特定できない'] : [];
		}
		return deletions.flatMap((deletion) => {
			if (deletion.functionIds.length === 0) return ['target が無い'];
			return deletion.functionIds.flatMap((id) => {
				if (!id) return ['target の関数を特定できない (関数を直接 target にする)'];
				const problems: string[] = [];
				if (lambdaRetries(template, id) !== 0) {
					problems.push('Lambda 側の MaximumRetryAttempts が 0 でない');
				}
				const sharedWith = all.filter((t) => !t.isDeletion && t.functionIds.includes(id));
				if (sharedWith.length > 0) {
					problems.push(
						`他の起動元と関数を共有している: ${sharedWith.map((t) => t.label).join(', ')}`,
					);
				}
				return problems;
			});
		});
	}

	// #4304 back-merge: grace-period-deletion の EventBridge Rule は監査 revert + PO 決裁により
	// **作られていない**。復活にはオーナーの承認が要るため「起動元が無いこと」を固定する。
	// 承認を得て復活させる PR では本 test を書き換える。その場合も [C4] は残すこと。
	it('[C1] 物理削除を起動するものは作られていない (監査 revert + PO 決裁 2026-08-06)', () => {
		expect(
			triggers(computeTemplate)
				.filter((t) => t.isDeletion)
				.map((t) => t.label),
			'物理削除の起動元が復活している。戻す条件: docs/runbooks/grace-period-deletion-operations.md §4',
		).toEqual([]);
	});

	// 一律 0 にすると「1 回の失敗で取りこぼす」方向に倒れる。とくに deletion-warning-emails は
	// 送信済フラグで冪等であり、retry を切ると 1 度の失敗で **予告のないまま削除される**
	// (#4327 が塞ごうとしている状態そのもの)。pmf-survey は年 2 回起動で 1 失敗 = 6 ヶ月欠測。
	it.each([
		'deletion-warning-emails',
		'pmf-survey',
		'export-build',
		'retention-cleanup',
	])('[C2] 冪等な cron (%s) は Lambda の既定のリトライを維持する', (jobName) => {
		const rule = triggers(computeTemplate).find((t) => t.label === `ganbari-quest-cron-${jobName}`);
		expect(rule?.functionIds.length, `cron rule ${jobName} の target が無い`).toBeGreaterThan(0);
		for (const id of rule?.functionIds ?? []) {
			expect(id, `${jobName} の target の関数を特定できない`).toBeDefined();
			expect(lambdaRetries(computeTemplate, String(id))).toBe(LAMBDA_DEFAULT_RETRIES);
		}
	});

	// 効かない設定が「再試行は切ってある」という誤解を生むため、置くこと自体を禁じる。
	it('[C3] EventBridge target の RetryPolicy を使っている cron は無い (関数の失敗には効かない)', () => {
		const all = triggers(computeTemplate);
		// gate 自身の故障検出 (抽出が壊れて 0 件になると全部素通りする)
		expect(all.length).toBeGreaterThanOrEqual(5);
		expect(
			all.filter((t) => t.targets.some((x) => x.RetryPolicy !== undefined)).map((t) => t.label),
		).toEqual([]);
	});

	it('[C4] 物理削除が有効なら、自動で再走しない専用の関数から起動される', () => {
		expect(deletionRetryProblems(computeTemplate)).toEqual([]);
	});

	// 削除が停止している間 [C4] は必ず通る。復活させたときに本当に落ちるかを、小さな stack で確かめる。
	describe('[C4b] 判定そのものの検査', () => {
		const NOT_ZERO = 'Lambda 側の MaximumRetryAttempts が 0 でない';
		const UNKNOWN = '削除が有効なのに、起動元を特定できない';

		/** 関数 1 つの stack を作り、`wire` で起動元を足す。 */
		function problems(
			opts: { lambdaRetries?: number; disabled?: string },
			wire: (stack: cdk.Stack, fn: lambda.Function) => void,
		): string[] {
			const stack = new cdk.Stack(new cdk.App(), 'Probe');
			const fn = new lambda.Function(stack, 'Fn', {
				runtime: lambda.Runtime.NODEJS_22_X,
				handler: 'index.handler',
				code: lambda.Code.fromInline('exports.handler = async () => {};'),
				retryAttempts: opts.lambdaRetries,
				environment: { [KILL_SWITCH_ENV]: opts.disabled ?? 'false' },
			});
			wire(stack, fn);
			return deletionRetryProblems(Template.fromStack(stack));
		}

		function addRule(
			stack: cdk.Stack,
			fn: lambda.Function,
			opts: { id?: string; ruleName?: string; cronJob?: string; targetRetries?: number },
		): void {
			new events.Rule(stack, opts.id ?? 'Rule', {
				ruleName: opts.ruleName,
				schedule: events.Schedule.expression('cron(0 17 * * ? *)'),
				targets: [
					new eventsTargets.LambdaFunction(fn, {
						retryAttempts: opts.targetRetries,
						...(opts.cronJob
							? { event: events.RuleTargetInput.fromObject({ cronJob: opts.cronJob }) }
							: {}),
					}),
				],
			});
		}

		it('EventBridge 側だけ 0 にしても不合格', () => {
			expect(
				problems({}, (s, fn) => addRule(s, fn, { cronJob: DELETION_JOB, targetRetries: 0 })),
			).toEqual([NOT_ZERO]);
		});

		it('名前なし / 別名の Rule でも、送信内容から見つけて不合格にする', () => {
			expect(problems({}, (s, fn) => addRule(s, fn, { cronJob: DELETION_JOB }))).toEqual([
				NOT_ZERO,
			]);
			expect(
				problems({}, (s, fn) =>
					addRule(s, fn, {
						ruleName: 'ganbari-quest-cron-physical-deletion',
						cronJob: DELETION_JOB,
					}),
				),
			).toEqual([NOT_ZERO]);
		});

		it('EventBridge Scheduler からの起動も不合格にする', () => {
			expect(
				problems({}, (s, fn) => {
					new scheduler.CfnSchedule(s, 'Schedule', {
						flexibleTimeWindow: { mode: 'OFF' },
						scheduleExpression: 'cron(0 17 * * ? *)',
						target: {
							arn: fn.functionArn,
							roleArn: 'arn:aws:iam::000000000000:role/test',
							input: JSON.stringify({ cronJob: DELETION_JOB }),
						},
					});
				}),
			).toEqual([NOT_ZERO]);
		});

		it('削除が有効なのに起動元が分からなければ不合格 / 停止中なら合格', () => {
			const wire = (s: cdk.Stack, fn: lambda.Function) => addRule(s, fn, { ruleName: 'nightly' });
			expect(problems({ lambdaRetries: 0 }, wire)).toEqual([UNKNOWN]);
			expect(problems({ lambdaRetries: 0, disabled: 'true' }, wire)).toEqual([]);
		});

		it('関数を共有していれば、相手の名前によらず不合格 (相手の再試行まで止まる)', () => {
			expect(
				problems({ lambdaRetries: 0 }, (s, fn) => {
					addRule(s, fn, { cronJob: DELETION_JOB });
					addRule(s, fn, { id: 'Other', ruleName: 'nightly-report' });
				}),
			).toEqual(['他の起動元と関数を共有している: nightly-report']);
		});

		it('専用の関数で Lambda 側が 0 なら合格', () => {
			expect(
				problems({ lambdaRetries: 0 }, (s, fn) => addRule(s, fn, { cronJob: DELETION_JOB })),
			).toEqual([]);
		});
	});
});

describe('#4327 [D] kill-switch env がアプリ Lambda に配られている', () => {
	// #4721: **既定値は「Rule があるか」から導出する**（context 未指定 = 'false' ではない）。
	//
	// 旧契約は context 未指定なら 'false'（= 削除有効）だった。しかし CRON_JOBS に
	// grace-period-deletion が無い現状では物理削除は起きず、env だけ「有効」と言っていた。
	// その結果「削除は止まっているのに削除予定日を告げる予告メールだけが届く」非対称が生まれた。
	// env を「物理削除が走るか」の唯一の真実にすることで、予告メールの文面が追従できる。
	it('[D1] 既定は Rule の有無から導出する — Rule が無い現状は "true" (#4721)', () => {
		computeTemplate.hasResourceProperties('AWS::Lambda::Function', {
			Environment: Match.objectLike({
				Variables: Match.objectLike({ GRACE_PERIOD_DELETION_DISABLED: 'true' }),
			}),
		});
	});

	// 対照: 導出の入力 (Rule の有無) が実際にそうなっていることを同じ template で確認する。
	// これが無いと [D1] は「常に true を返すだけの検査」と区別がつかない。
	it('[D1b] 実際に grace-period-deletion の EventBridge Rule が作られていない', () => {
		const rules = computeTemplate.findResources('AWS::Events::Rule');
		const names = Object.values(rules).map((r) => (r.Properties as { Name?: string }).Name ?? '');
		expect(names).not.toContain('ganbari-quest-cron-grace-period-deletion');
	});

	it('[D2] context で "true" を渡すと停止状態で deploy できる', () => {
		computeDisabledTemplate.hasResourceProperties('AWS::Lambda::Function', {
			Environment: Match.objectLike({
				Variables: Match.objectLike({ GRACE_PERIOD_DELETION_DISABLED: 'true' }),
			}),
		});
	});

	it('[D3] deploy workflow が context を渡している (配布経路が繋がっている)', () => {
		const workflow = fs.readFileSync(
			path.resolve(__dirname, '../../..', '.github/workflows/deploy.yml'),
			'utf-8',
		);
		expect(workflow).toContain('-c gracePeriodDeletionDisabled=');
	});
});
