import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import type * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cw_actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as events from 'aws-cdk-lib/aws-events';
import * as events_targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import {
	OPS_ALERT_FORWARD_FAILED_LOG_TERM,
	OPS_ALERT_FORWARD_SUCCEEDED_LOG_TERM,
} from './ops-alert-log-terms';

/**
 * 転送そのものの観測 metric の namespace (#4399 follow-up)。
 *
 * アプリ由来の `GanbariQuest/Auth` などとは層が違う (通知経路の健全性であって、
 * アプリの挙動ではない) ため分ける。
 */
const OPS_ALERT_FORWARD_METRIC_NAMESPACE = 'GanbariQuest/Ops';

/**
 * SLO の目標値 (#4978)。dashboard の SLO 行の見出しに出す。
 *
 * 目標の意味と根拠は docs/design/32-SLI-SLO定義書.md。可用性は公開 SLA
 * (docs/operations/sla.md §3.2 = site/sla.html) が顧客に約束している値と同じ。
 */
export const SLO_TARGETS = {
	availabilityPercent: 99.5,
	latencyMs: { p50: 200, p95: 1_000, p99: 3_000 },
} as const;

/** SLO を集計する窓。閲覧者が dashboard の時間範囲を変えても月次の値が読めるよう固定する */
const SLO_WINDOW = '-P30D';

export interface OpsStackProps extends cdk.StackProps {
	lambdaFn: lambda.Function;
	distribution: cloudfront.Distribution;
	/**
	 * #1214: health-check Lambda が叩くターゲット URL を Function URL に直結するため。
	 * CloudFront 経由だと geoRestriction('JP') で us-east-1 Lambda からは 403 になる。
	 */
	functionUrl: lambda.FunctionUrl;
	/**
	 * #1376 AC6: cron dispatcher Lambda のエラーを CloudWatch Alarm で通知するため。
	 */
	cronDispatcherFn?: lambda.Function;
	/**
	 * #3998: アプリ Lambda の LogGroup (ComputeStack が生成)。
	 * 指定時のみ log 由来 MetricFilter + Alarm を作成する (未指定 = 監視 cost ゼロ)。
	 */
	appLogGroup?: logs.ILogGroup;
	opsEmail?: string;
	discordWebhookHealth?: string;
	/**
	 * #4189: CloudWatch アラームの転送先 Discord webhook。
	 * 空だと転送 Lambda が error log を残す（deploy 側の gate で空を落とす）。
	 */
	discordWebhookIncident?: string;
}

/**
 * #3998: entitlement fail-closed が 503 として表面化したことを表す log の検索語。
 *
 * SSOT は `TenantEntitlementUnavailableError.ALERT_KIND`
 * (`src/lib/server/auth/tenant-entitlement.ts`) と `src/hooks.server.ts` の
 * `[auth-alert] ${kind}` prefix。CDK の tsconfig rootDir は infra/ 固定でアプリ側 src を
 * import できないため literal で持つが、
 * `tests/unit/infra/entitlement-fail-closed-alarm.test.ts` が両者の drift を機械検証する
 * (CRON_JOBS ↔ schedule-registry と同じ構図)。
 */
export const ENTITLEMENT_FAIL_CLOSED_LOG_TERM = '[auth-alert] auth-entitlement-db-unavailable';

/**
 * #4363 T4: `/ops` へのアクセス拒否を数えるための log 用語 (SSOT)。
 *
 * `docs/design/14-セキュリティ設計書.md` §5.2.9 の再評価トリガー T4 は
 * 「ops アカウントの認証失敗・不審ログインを 1 件でも観測したら MFA を戻す」だが、
 * **その観測をする経路が無かった** (#4368 merge 時点)。MFA 要求を外した現在、
 * `/ops` の防御は Cognito 認証 + ops group 所属の 2 つだけであり、
 * 対象は全顧客の売上・コホート・コスト・PL である。
 *
 * `requireOpsAccess()` が拒否したときにこの用語を含む log を 1 行出し、
 * ここで metric 化する。**値は載せない** — 誰が / どの identity かは
 * 一切含めず「拒否が起きた」ことだけを数える (`alert.ts` の既存規約と同じ)。
 */
export const OPS_ACCESS_DENIED_LOG_TERM = '[auth-alert] ops-access-denied';

/**
 * #4327: 顧客データの物理削除 (grace-period-deletion cron) が**部分的に失敗**したことを表す
 * log の検索語。
 *
 * SSOT は `GRACE_PERIOD_PARTIAL_FAILURE_LOG_TERM`
 * (`src/lib/server/services/grace-period-service.ts`)。上記 entitlement 版と同じく rootDir
 * 制約で import できないため literal で持ち、
 * `tests/unit/infra/grace-period-deletion-safety.test.ts` が drift を機械検証する。
 *
 * この失敗は「途中まで消えたテナント」を意味し、放置すると顧客データが中途半端な状態で
 * 残り続ける。dispatcher の Errors metric (endpoint が 500 を返すため発火する) だけでは
 * どの cron が失敗したのか分からないため、専用の metric で切り分け可能にする。
 */
export const GRACE_PERIOD_PARTIAL_FAILURE_LOG_TERM = '[grace-period-deletion] partial failure';

/**
 * #4375 follow-up (オーナー決裁 2026-08-07): AI provider が使えない状態にあることを表す log の検索語。
 *
 * SSOT は `AI_PROVIDER_UNAVAILABLE_LOG_TERM` (`src/lib/server/ai/availability.ts`)。
 * 上記 2 件と同じく rootDir 制約で import できないため literal で持ち、
 * `tests/unit/infra/ai-provider-unavailable-alarm.test.ts` が drift を機械検証する。
 *
 * AI が使えない間、顧客は領収書の手入力に落ちる (有料機能が事実上死んでいる)。この経路が
 * 無いと運営はそれに気付けない — #4366 merge 時点は log を 1 行も出さない完全な silent だった。
 * log には理由の分類 (`not-configured` / `latched`) しか載せない — 識別子や例外本文は載せない。
 */
export const AI_PROVIDER_UNAVAILABLE_LOG_TERM = '[ai-alert] ai-provider-unavailable';

/**
 * #4726: AI 呼び出しが失敗して fallback に落ちたことを表す log の検索語 (分子)。
 *
 * SSOT は `AI_CALL_FAILED_LOG_TERM` (`src/lib/server/ai/availability.ts`)。rootDir 制約で
 * import できないため literal で持ち、`tests/unit/infra/ai-fallback-rate-metric.test.ts` が
 * drift を機械検証する。
 *
 * 上の `AI_PROVIDER_UNAVAILABLE_LOG_TERM` は **可用性クラスの失敗** (権限 / 資格情報 /
 * モデル未存在) でしか出ない。#4726 の本番障害は `ValidationException` (base model ID を
 * on-demand で呼べない) で、全リクエストが 100% fallback していたのにあちらの alarm は
 * 1 度も鳴らなかった。ValidationException を可用性クラスに足すと入力起因の失敗で AI 全停止に
 * 倒れるため、latch ではなく **fallback 率**を観測する。
 */
export const AI_CALL_FAILED_LOG_TERM = '[ai-alert] ai-call-failed';

/** #4726: AI 呼び出しの成功を表す log の検索語 (fallback 率の分母)。SSOT は同上。 */
export const AI_CALL_SUCCEEDED_LOG_TERM = '[ai-alert] ai-call-succeeded';

/**
 * #4706: 保護者向け push を送れなかったことを表す log の検索語。
 *
 * SSOT は `PUSH_VAPID_MISSING_LOG_TERM` / `PUSH_SEND_FAILED_LOG_TERM`
 * (`src/lib/server/services/notification-service.ts`)。上記と同じく rootDir 制約で import できないため
 * literal で持ち、`tests/unit/infra/push-notification-alarm.test.ts` が drift を機械検証する。
 *
 * push の失敗は保護者の画面にも cron の応答にも出ない。鍵が無ければ `sent: 0` を返すだけで
 * cron は 200 のまま (本番ログ 2026-09-13〜23 の送信判定 1,710 回が鍵なしで止まっていたのに、
 * 誰も気付けなかった)。保護者は「届くはずの通知が届いていない」ことに自分では気付けない。
 */
export const PUSH_VAPID_MISSING_LOG_TERM = '[push-alert] vapid-missing';

/** #4706: push サービスが送信を受け付けなかった (401/403 = 鍵の組違い、timeout、5xx 等)。SSOT は同上。 */
export const PUSH_SEND_FAILED_LOG_TERM = '[push-alert] send-failed';

/** push 不達の metric の namespace。通知の配信はアプリ由来の Auth / Ai / Deletion とも別の関心として分ける。 */
const NOTIFICATION_METRIC_NAMESPACE = 'GanbariQuest/Notification';

export class OpsStack extends cdk.Stack {
	constructor(scope: Construct, id: string, props: OpsStackProps) {
		super(scope, id, props);

		const opsEmail = props.opsEmail ?? (this.node.tryGetContext('opsEmail') as string | undefined);

		// ================================================================
		// 1. SNS Topic — all alarms send here
		// ================================================================
		const opsTopic = new sns.Topic(this, 'OpsAlerts', {
			topicName: 'ganbari-quest-ops-alerts',
			displayName: 'がんばりクエスト 運用通知',
		});

		// EventBridge の SnsTopic target が topic policy を作ると、同一アカウントからの送信を許す
		// SNS 既定の policy が置き換わる。CloudWatch Alarms も明示しないと alarm は 1 通も届かない。
		opsTopic.addToResourcePolicy(
			new iam.PolicyStatement({
				sid: 'AllowCloudWatchAlarms',
				principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
				actions: ['sns:Publish'],
				resources: [opsTopic.topicArn],
				conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
			}),
		);

		// 宛先は 2 系統。
		//   - メール (`opsEmail`): 運用 AI ボットが受信して処理する。SNS の原文がそのまま届き、
		//     `ops-alert-policy.ts` の抑止は掛からない
		//   - Discord (#4189): 人が読む。下記 OpsAlertForwarder が転送し、alarm ごとに出す /
		//     出さないを `ops-alert-policy.ts` で判定する（**既定は出す**）
		// メールは受信者が AWS の確認リンクを開くまで配信されない（PendingConfirmation）。
		// EmailSubscription は使わない。アドレス由来の論理 ID が cdk diff / deploy の公開ログに出て、
		// secret と完全一致しないため GitHub の伏せ字も効かない。
		if (opsEmail) {
			new sns.Subscription(this, 'OpsEmailSubscription', {
				topic: opsTopic,
				protocol: sns.SubscriptionProtocol.EMAIL,
				endpoint: opsEmail,
			});
		}

		const discordWebhookIncident =
			props.discordWebhookIncident ??
			(this.node.tryGetContext('discordWebhookIncident') as string | undefined) ??
			'';

		const opsAlertForwarderLogGroup = new logs.LogGroup(this, 'OpsAlertForwarderLogGroup', {
			logGroupName: '/aws/lambda/ganbari-quest-ops-alert-forwarder',
			retention: logs.RetentionDays.TWO_WEEKS,
			removalPolicy: cdk.RemovalPolicy.DESTROY,
		});

		const opsAlertForwarder = new lambdaNode.NodejsFunction(this, 'OpsAlertForwarder', {
			functionName: 'ganbari-quest-ops-alert-forwarder',
			entry: path.join(__dirname, '..', 'lambda', 'ops-alert-forwarder', 'index.ts'),
			handler: 'handler',
			runtime: lambda.Runtime.NODEJS_22_X,
			architecture: lambda.Architecture.ARM_64,
			memorySize: 128,
			timeout: cdk.Duration.seconds(15),
			environment: {
				// 未設定なら Lambda 側が error log を残す (silent skip しない、ADR-0024 ルール 1)。
				// deploy 側は `.github/workflows/deploy.yml` が空を検出して落とす。
				...(discordWebhookIncident ? { DISCORD_WEBHOOK_INCIDENT: discordWebhookIncident } : {}),
			},
			bundling: { minify: true, sourceMap: false },
		});
		opsAlertForwarder.node.addDependency(opsAlertForwarderLogGroup);

		opsTopic.addSubscription(new subscriptions.LambdaSubscription(opsAlertForwarder));

		const alarmAction = new cw_actions.SnsAction(opsTopic);

		// ================================================================
		// 1.1 転送そのものの観測 (#4399 follow-up)
		// ================================================================
		//
		// #4399 で全 alarm の既定が「届ける」になったが、通知は SNS → 転送 Lambda → Discord
		// webhook の一本道を通り、**その末端が失敗しても誰にも分からない**状態が残っていた:
		//
		//   - 転送 Lambda は失敗を例外にしない (上記 index.ts の判断) ため Errors metric に乗らない
		//   - 転送 Lambda 自身を監視する alarm も無かった
		//   - Discord webhook は channel 単位の rate limit を持つため、**多数の alarm が同時に鳴る
		//     「最も通知が必要な瞬間」に 429 が返り、その通知だけが黙って捨てられる**
		//
		// = #4119 / #4174 の「経路はあるのに 0 通」と同じ欠陥。log 本文を唯一の情報源として
		// metric 化する (entitlement fail-closed #3998 / ops-access-denied #4363 と同じ手口)。
		const forwardSucceeded = new logs.MetricFilter(this, 'OpsAlertForwardSucceededFilter', {
			logGroup: opsAlertForwarderLogGroup,
			filterPattern: logs.FilterPattern.literal(`"${OPS_ALERT_FORWARD_SUCCEEDED_LOG_TERM}"`),
			metricNamespace: OPS_ALERT_FORWARD_METRIC_NAMESPACE,
			metricName: 'AlertForwardSucceeded',
			metricValue: '1',
			defaultValue: 0,
		});
		// 成功側に alarm は付けない。これは**流入量の実測**のための metric で、
		// オーナー決裁 2026-08-07 が一斉 ON の条件にした「初回 deploy 後 1 週間の流入量」は
		// この metric の Sum (1 週間) で読める。dashboard も集計 script も作らない。
		void forwardSucceeded;

		const forwardFailed = new logs.MetricFilter(this, 'OpsAlertForwardFailedFilter', {
			logGroup: opsAlertForwarderLogGroup,
			filterPattern: logs.FilterPattern.literal(`"${OPS_ALERT_FORWARD_FAILED_LOG_TERM}"`),
			metricNamespace: OPS_ALERT_FORWARD_METRIC_NAMESPACE,
			metricName: 'AlertForwardFailed',
			metricValue: '1',
			defaultValue: 0,
		});
		// 失敗側にも alarm は付けない (#5109: alarm は無料枠の 10 本に絞った)。
		// 転送の成否は GanbariQuest/Ops の AlertForwardFailed / AlertForwardSucceeded の Sum で読める。
		void forwardFailed;

		// ================================================================
		// 2. CloudWatch Alarms — 無料枠の 10 本以内に保つ (#5109)
		// ================================================================
		//
		// alarm は ActionsEnabled=false でも課金される (無料枠 10 alarm-metric を超えた分は
		// $0.10/月/metric。metric math は使う metric の数だけ数える)。残すのはお金・データ・
		// 全面障害に直結するものだけで、本 stack に 9 本 + DsqlStack (本番) の TotalDPU 1 本 = 10 本。
		// 追加するときは同じ PR で 1 本減らす (件数は tests/unit/infra/cloudwatch-alarm-budget.test.ts が固定)。
		// 削った alarm の metric (Throttles / Duration / ConcurrentExecutions / Url4xxCount) は
		// ダッシュボードで見られる。

		// P0: Lambda Errors
		const lambdaErrors = props.lambdaFn
			.metricErrors({ period: cdk.Duration.minutes(5) })
			.createAlarm(this, 'LambdaErrors', {
				alarmName: 'ganbari-quest-lambda-errors',
				alarmDescription: 'Lambda エラー: 5分間に3回以上',
				threshold: 3,
				evaluationPeriods: 1,
				comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
				treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
			});
		lambdaErrors.addAlarmAction(alarmAction);
		lambdaErrors.addOkAction(alarmAction);

		// #3438 (EPIC #3424): DynamoDB alarms (Throttles / SystemErrors / ConsumedCapacity) を撤去。
		// DB backend は Aurora DSQL に一本化済で DynamoDB table は存在しない (metric の TableName が
		// 指す table が無く常時 empty)。DSQL の監視は DsqlStack が担う。

		// P0: Lambda Function URL 5xx (used as API Gateway proxy)
		const lambdaUrl5xx = new cloudwatch.Alarm(this, 'LambdaUrl5xx', {
			alarmName: 'ganbari-quest-lambda-url-5xx',
			alarmDescription: 'Lambda Function URL 5xx: 5分間に5回以上',
			metric: new cloudwatch.Metric({
				namespace: 'AWS/Lambda',
				metricName: 'Url5xxCount',
				dimensionsMap: { FunctionName: props.lambdaFn.functionName },
				period: cdk.Duration.minutes(5),
				statistic: 'Sum',
			}),
			threshold: 5,
			evaluationPeriods: 1,
			comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
			treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
		});
		lambdaUrl5xx.addAlarmAction(alarmAction);
		lambdaUrl5xx.addOkAction(alarmAction);

		// P0: CloudFront 5xx Error Rate (> 5%)
		const cf5xx = new cloudwatch.Alarm(this, 'CloudFront5xx', {
			alarmName: 'ganbari-quest-cloudfront-5xx',
			alarmDescription: 'CloudFront 5xxエラー率 > 5%',
			metric: new cloudwatch.Metric({
				namespace: 'AWS/CloudFront',
				metricName: '5xxErrorRate',
				dimensionsMap: {
					DistributionId: props.distribution.distributionId,
					Region: 'Global',
				},
				period: cdk.Duration.minutes(5),
				statistic: 'Average',
			}),
			threshold: 5,
			evaluationPeriods: 1,
			comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
			treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
		});
		cf5xx.addAlarmAction(alarmAction);
		cf5xx.addOkAction(alarmAction);

		// P0: entitlement 解決 fail-closed (#3998)
		//
		// #3963 で `resolveContext` は課金状態を毎リクエスト DB から引くようになり、解決に
		// 失敗したら context を発行しない (fail-closed)。この副作用として DB 障害中は有効な
		// Cookie を持つユーザーが軒並み 503 になる。PO はこの trade-off を承認したが、
		// **承認の前提は「起きたら気付けること」**である。
		//
		// 既存 alarm では拾えない:
		//   - Lambda Errors …… hooks.server.ts が例外を握って 503 Response を返すため invocation error にならない
		//   - Url5xx ………… 拾える可能性はあるが「DB 由来の権限剥奪」と他の 5xx を区別できず、
		//                     原因の切り分け (= incident 対応の最初の分岐) ができない
		//   - Url4xx spike … 3xx / 4xx ではないため乗らない
		// そのため log 本文を唯一の情報源として MetricFilter で metric 化する。
		if (props.appLogGroup) {
			const entitlementFailClosed = new logs.MetricFilter(this, 'EntitlementFailClosedFilter', {
				logGroup: props.appLogGroup,
				filterPattern: logs.FilterPattern.literal(`"${ENTITLEMENT_FAIL_CLOSED_LOG_TERM}"`),
				metricNamespace: 'GanbariQuest/Auth',
				metricName: 'EntitlementDbUnavailable',
				metricValue: '1',
				defaultValue: 0,
			});

			// 閾値の根拠 (#3998 AC3):
			//   1 件 = 1 リクエストが 503 になった、という単位になるように filter は
			//   hooks.server.ts の 503 応答 1 行だけを数える (DB 解決失敗そのものの log 行は
			//   `auth-entitlement-db-unavailable` で Logs Insights から追えるが metric には数えない)。
			//
			//   **一過性かどうかは「件数」ではなく「継続時間」で判定する**。
			//   件数で引く (例: 5 分 5 件) と、契約世帯が数戸という現在の規模では夜間・早朝の障害中に
			//   閾値へ到達せず、全員が終夜 503 のまま誰も気付けない (既存 lambda-url-5xx と粒度を
			//   揃えたくなるが、あちらはトラフィック量に比例する metric、こちらは 1 件出た時点で
			//   「DB が読めていない」を意味する全ユーザー同時被弾型で、性質が異なる)。
			//   そこで 1 件を閾値としつつ、15 分 (5 分 × 3) のうち 2 window で発生したときに鳴らす。
			//   DSQL の OCC 競合 / 瞬断による単発失敗は 1 window で収まるため鳴らず、
			//   5 分以上継続する障害は低トラフィックでも捕捉できる。
			//   metric は該当 log が無い間データ点を持たないため treatMissingData=NOT_BREACHING。
			const entitlementFailClosedAlarm = new cloudwatch.Alarm(this, 'EntitlementFailClosed', {
				alarmName: 'ganbari-quest-auth-entitlement-db-unavailable',
				alarmDescription:
					'課金状態を DB から解決できず 503 になったリクエスト: 15分内の2つの5分window で発生 (#3998 fail-closed)',
				metric: entitlementFailClosed.metric({
					period: cdk.Duration.minutes(5),
					statistic: 'Sum',
				}),
				threshold: 1,
				evaluationPeriods: 3,
				datapointsToAlarm: 2,
				comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
				treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
			});
			entitlementFailClosedAlarm.addAlarmAction(alarmAction);
			entitlementFailClosedAlarm.addOkAction(alarmAction);

			// #4363 T4: `/ops` アクセス拒否の観測。
			//
			// 設計書 §5.2.9 の T4 は「認証失敗・不審ログインを 1 件でも観測したら MFA を戻す」
			// だが、#4368 で MFA 要求を外した時点では **観測経路そのものが無かった**。
			// トリガーは発火しようが無く、記載だけが残る状態だった。
			//
			// 閾値の根拠:
			//   `/ops` は運営者しか触らない画面で、正常運用では拒否は起きない。
			//   1 件でも「入れない誰か」が居ることは、パスワード試行か group 設定の
			//   取り違えのどちらかを意味する。どちらも T4 が想定する「実害の兆候」である。
			//   そこで entitlement fail-closed と同じ形 (5 分 window / 1 件閾値) を使うが、
			//   **datapointsToAlarm は 1** にする — あちらは「継続したら障害」だが、
			//   こちらは単発でも見に行く価値がある (誤検知しても運営者 1 人が確認するだけ)。
			const opsAccessDenied = new logs.MetricFilter(this, 'OpsAccessDeniedFilter', {
				logGroup: props.appLogGroup,
				filterPattern: logs.FilterPattern.literal(`"${OPS_ACCESS_DENIED_LOG_TERM}"`),
				metricNamespace: 'GanbariQuest/Auth',
				metricName: 'OpsAccessDenied',
				metricValue: '1',
				defaultValue: 0,
			});

			const opsAccessDeniedAlarm = new cloudwatch.Alarm(this, 'OpsAccessDenied', {
				alarmName: 'ganbari-quest-ops-access-denied',
				alarmDescription:
					'/ops へのアクセスが拒否された: 5分内に1件以上 (#4363 T4 再評価トリガーの観測経路)',
				metric: opsAccessDenied.metric({
					period: cdk.Duration.minutes(5),
					statistic: 'Sum',
				}),
				threshold: 1,
				evaluationPeriods: 1,
				datapointsToAlarm: 1,
				comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
				treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
			});
			opsAccessDeniedAlarm.addAlarmAction(alarmAction);
			opsAccessDeniedAlarm.addOkAction(alarmAction);

			// #4375 follow-up: AI provider が使えない状態の観測。
			//
			// 顧客には「写真ではなくシステム側の不具合で、運営が検知済み」と出す。その「検知済み」を
			// 事実にするのがこの経路で、Discord の障害通知まで届く (オーナー決裁 2026-08-07)。
			//
			// 閾値の根拠:
			//   この log は **プロセス内で理由ごとに 1 回**しか出ない (per-request で出すと
			//   本物の異常が埋もれるため、#4366 害 c)。つまり「障害が続くほど件数が増える」
			//   metric ではなく、Lambda コンテナが新しく立つたびに 1 件出るだけの疎な系列になる。
			//   そのため entitlement fail-closed 側の「15 分のうち 2 window で継続」型は使えない
			//   (低トラフィック時は 2 window 埋まらず、終日 AI が死んでいても鳴らない)。
			//   ops-access-denied と同じ **1 件 / 1 window で即発火** (datapointsToAlarm: 1) にする。
			//   1 件 = 少なくとも 1 世帯が「AI 読み取りが使えない」画面を見た状態であり、
			//   単発でも見に行く価値がある。
			//   誤検知しても運営者 1 人が CloudWatch を確認するだけで済む。
			//   log が無い間はデータ点自体が無いため treatMissingData=NOT_BREACHING。
			const aiProviderUnavailable = new logs.MetricFilter(this, 'AiProviderUnavailableFilter', {
				logGroup: props.appLogGroup,
				filterPattern: logs.FilterPattern.literal(`"${AI_PROVIDER_UNAVAILABLE_LOG_TERM}"`),
				metricNamespace: 'GanbariQuest/Ai',
				metricName: 'AiProviderUnavailable',
				metricValue: '1',
				defaultValue: 0,
			});

			const aiProviderUnavailableAlarm = new cloudwatch.Alarm(this, 'AiProviderUnavailable', {
				alarmName: 'ganbari-quest-ai-provider-unavailable',
				alarmDescription:
					'AI provider が使えない状態 (未設定 / 権限なし / キー不正): 5分内に1件以上。顧客は領収書の手入力に落ちている',
				metric: aiProviderUnavailable.metric({
					period: cdk.Duration.minutes(5),
					statistic: 'Sum',
				}),
				threshold: 1,
				evaluationPeriods: 1,
				datapointsToAlarm: 1,
				comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
				treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
			});
			aiProviderUnavailableAlarm.addAlarmAction(alarmAction);
			// **OK action は付けない。** この信号からは復旧を推定できないため。
			// log は latch により理由ごとにプロセス内 1 回しか出ない疎な系列で、AI が終日
			// 死んだままでも 2 window 目以降はデータ点が無い。treatMissingData=NOT_BREACHING と
			// 合わさると alarm は自動的に OK へ戻るので、OK action を付ければ「復旧しました」に
			// 等しい通知が Discord に飛ぶ。運営は直ったと誤認して手を止め、顧客は使えないまま
			// 放置される (沈黙より悪い)。しかも顧客には「運営が検知済み」と表示しているため、
			// その約束を自ら裏切ることになる。
			// 復旧を鳴らしたいなら、OK 遷移を流用せず **復旧を表す信号** (例: AI 呼び出しの
			// 成功 metric) を作って別 alarm にすること。
			// 固定: tests/unit/infra/ai-provider-unavailable-alarm.test.ts [A2b]

			// #4726: AI 呼び出しの成功 / 失敗の件数 (fallback 率の分子・分母)。
			//
			// ai-provider-unavailable は「可用性クラスの失敗」しか拾わず、#4726 の本番障害
			// (全リクエスト ValidationException で 100% fallback) では鳴らなかった。その率を見るための
			// metric。#5109 で率の alarm (metric math で 3 metric 分の課金) は撤去し、metric だけ残す。
			const aiCallFailed = new logs.MetricFilter(this, 'AiCallFailedFilter', {
				logGroup: props.appLogGroup,
				filterPattern: logs.FilterPattern.literal(`"${AI_CALL_FAILED_LOG_TERM}"`),
				metricNamespace: 'GanbariQuest/Ai',
				metricName: 'AiCallFailed',
				metricValue: '1',
				defaultValue: 0,
			});
			const aiCallSucceeded = new logs.MetricFilter(this, 'AiCallSucceededFilter', {
				logGroup: props.appLogGroup,
				filterPattern: logs.FilterPattern.literal(`"${AI_CALL_SUCCEEDED_LOG_TERM}"`),
				metricNamespace: 'GanbariQuest/Ai',
				metricName: 'AiCallSucceeded',
				metricValue: '1',
				defaultValue: 0,
			});

			// #5109: fallback 率の alarm は撤去した。率は 2 つの metric の Sum から読める。
			void aiCallFailed;
			void aiCallSucceeded;

			// P0: 顧客データ物理削除の部分失敗 (#4327)
			//
			// grace-period-deletion cron は「消したら戻せない」処理を 1 日 1 回走らせる。
			// 部分失敗 (tenantsFailed > 0) は「途中まで消えたテナント」が生まれた合図であり、
			// 気付くのが遅れるほど回復の選択肢が減る (単一テナントの復旧手段は無い —
			// docs/runbooks/grace-period-deletion-operations.md §復旧の限界)。
			//
			// endpoint が 500 を返すため dispatcher の Errors metric にも乗るが、
			// あちらは「どれかの cron が失敗した」までしか分からない。切り分けのために
			// log 本文を情報源とする専用 metric を持つ。
			//
			// 閾値: 1 件で即発火。cron は 1 日 1 回のためデータ点が密には出ず、
			// 「複数 window で継続」を待つと丸 1 日以上気付けない。log が無い間は
			// データ点自体が無いため treatMissingData=NOT_BREACHING。
			const gracePeriodPartialFailure = new logs.MetricFilter(
				this,
				'GracePeriodPartialFailureFilter',
				{
					logGroup: props.appLogGroup,
					filterPattern: logs.FilterPattern.literal(`"${GRACE_PERIOD_PARTIAL_FAILURE_LOG_TERM}"`),
					metricNamespace: 'GanbariQuest/Deletion',
					metricName: 'GracePeriodPartialFailure',
					metricValue: '1',
					defaultValue: 0,
				},
			);

			const gracePeriodPartialFailureAlarm = new cloudwatch.Alarm(
				this,
				'GracePeriodPartialFailure',
				{
					alarmName: 'ganbari-quest-grace-period-partial-failure',
					alarmDescription:
						'顧客データの物理削除が途中で失敗した (途中まで消えたテナントが存在する可能性) (#4327)',
					metric: gracePeriodPartialFailure.metric({
						period: cdk.Duration.hours(1),
						statistic: 'Sum',
					}),
					threshold: 1,
					evaluationPeriods: 1,
					datapointsToAlarm: 1,
					comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
					treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
				},
			);
			gracePeriodPartialFailureAlarm.addAlarmAction(alarmAction);
			gracePeriodPartialFailureAlarm.addOkAction(alarmAction);

			// #4706: 保護者向け push が送れていないことの観測 (ADR-0024 alarm)。
			//
			// 鍵の欠落: 本番は CDK synth と deploy 時の検査 (#5015) が鍵の組を確かめるため、正常運用では
			// 起きない。#5109 で alarm は外し、metric (PushVapidMissing) だけ残す。
			//
			// 送信失敗: push サービスの拒否 (401/403 = 鍵の組違いで全送信が失敗する) と timeout / 5xx。
			// 送信は 1 家庭 1 日 3 通までなので失敗の系列は疎になる。1 件で鳴らすと push サービスの
			// 単発 timeout で鳴り、長い window で件数を積むと組違いでも気付くのが翌日以降になる。
			// 1 時間に 2 件 = 「単発ではない」の最小で切る。
			//
			// **OK action は付けない** (ai-provider-unavailable と同じ理由)。push の log は
			// 「送ろうとしたとき」にしか出ないため、送信が無い window はデータ点が無く、
			// treatMissingData=NOT_BREACHING で alarm は OK に戻る。OK 遷移は「直った」ではなく
			// 「その間に誰にも送ろうとしなかった」でも起きるので、OK action は偽の復旧通知になる。
			// 固定: tests/unit/infra/push-notification-alarm.test.ts [A4]
			const pushVapidMissing = new logs.MetricFilter(this, 'PushVapidMissingFilter', {
				logGroup: props.appLogGroup,
				filterPattern: logs.FilterPattern.literal(`"${PUSH_VAPID_MISSING_LOG_TERM}"`),
				metricNamespace: NOTIFICATION_METRIC_NAMESPACE,
				metricName: 'PushVapidMissing',
				metricValue: '1',
				defaultValue: 0,
			});
			// #5109: 鍵欠落の alarm は撤去した。本番 deploy は VAPID 鍵の組を検査してから進むため
			// (#5015)、Lambda env を手で壊さない限り起きない。metric は件数の確認用に残す。
			void pushVapidMissing;

			const pushSendFailed = new logs.MetricFilter(this, 'PushSendFailedFilter', {
				logGroup: props.appLogGroup,
				filterPattern: logs.FilterPattern.literal(`"${PUSH_SEND_FAILED_LOG_TERM}"`),
				metricNamespace: NOTIFICATION_METRIC_NAMESPACE,
				metricName: 'PushSendFailed',
				metricValue: '1',
				defaultValue: 0,
			});
			const pushSendFailedAlarm = new cloudwatch.Alarm(this, 'PushSendFailed', {
				alarmName: 'ganbari-quest-push-send-failed',
				alarmDescription:
					'push サービスが保護者向け push を受け付けなかった: 1時間に2件以上 (401/403 = 鍵の組違い / timeout / 5xx。status はアプリ log に出る) (#4706)',
				metric: pushSendFailed.metric({
					period: cdk.Duration.hours(1),
					statistic: 'Sum',
				}),
				threshold: 2,
				evaluationPeriods: 1,
				datapointsToAlarm: 1,
				comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
				treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
			});
			pushSendFailedAlarm.addAlarmAction(alarmAction);
		}

		// P0: Cron Dispatcher Lambda Errors (#1376 AC6)
		// CronDispatcherFn が prop として渡された場合のみアラームを作成する（最小構成）
		//
		// Errors ではなく AsyncEventsDropped を見る。EventBridge からの非同期呼び出しは、失敗すると
		// Lambda が 1 分後と 2 分後に自動で再試行する。Errors は 1 回目の失敗で増えるため、再試行で
		// 回復した一時的な失敗でも鳴る (2026-12-23 / 12-27 の 2 件とも回復済みだった)。
		// AsyncEventsDropped は再試行を使い切った分だけ増える = その回の cron が実行できなかった。
		if (props.cronDispatcherFn) {
			const cronDispatcherErrors = props.cronDispatcherFn
				.metric('AsyncEventsDropped', { period: cdk.Duration.minutes(5), statistic: 'Sum' })
				.createAlarm(this, 'CronDispatcherErrors', {
					alarmName: 'ganbari-quest-cron-dispatcher-errors',
					alarmDescription: 'Cron が自動の再試行を使い切っても失敗した: 5分間に1回以上 (#1376)',
					threshold: 1,
					evaluationPeriods: 1,
					comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
					treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
				});
			cronDispatcherErrors.addAlarmAction(alarmAction);
			cronDispatcherErrors.addOkAction(alarmAction);
		}

		// ================================================================
		// 3. CloudWatch Dashboard
		// ================================================================
		new cloudwatch.Dashboard(this, 'OpsDashboard', {
			dashboardName: 'ganbari-quest-ops',
			widgets: [
				[
					new cloudwatch.GraphWidget({
						title: 'Lambda — Invocations & Errors',
						left: [
							props.lambdaFn.metricInvocations({ period: cdk.Duration.minutes(5) }),
							props.lambdaFn.metricErrors({ period: cdk.Duration.minutes(5) }),
						],
						width: 12,
					}),
					new cloudwatch.GraphWidget({
						title: 'Lambda — Duration (p50/p99)',
						left: [
							props.lambdaFn.metricDuration({
								period: cdk.Duration.minutes(5),
								statistic: 'p50',
								label: 'p50',
							}),
							props.lambdaFn.metricDuration({
								period: cdk.Duration.minutes(5),
								statistic: 'p99',
								label: 'p99',
							}),
						],
						width: 12,
					}),
				],
				[
					new cloudwatch.GraphWidget({
						title: 'Lambda — Throttles & Concurrent',
						left: [
							props.lambdaFn.metricThrottles({ period: cdk.Duration.minutes(5) }),
							props.lambdaFn.metric('ConcurrentExecutions', {
								period: cdk.Duration.minutes(5),
								statistic: 'Maximum',
							}),
						],
						width: 12,
					}),
				],
				// #4978: SLO (docs/design/32) を直近 30 日で計算する。計測元は Function URL の
				// 標準メトリクスで、3 日で消える CloudFront アクセスログには依存しない。
				// Function URL を通るのは CloudFront が Lambda に回したリクエストだけなので、
				// S3 から配る静的アセットと CloudFront 自体の障害は含まない (後者は CloudFront5xx alarm)。
				[
					new cloudwatch.SingleValueWidget({
						title: `SLO (30d) — Availability % (target ${SLO_TARGETS.availabilityPercent})`,
						metrics: [
							new cloudwatch.MathExpression({
								// 5xx が 0 件の期間は Url5xxCount が欠損するため FILL で 0 に埋める
								expression: '100 * (1 - FILL(e5xx, 0) / requests)',
								usingMetrics: {
									requests: new cloudwatch.Metric({
										namespace: 'AWS/Lambda',
										metricName: 'UrlRequestCount',
										dimensionsMap: { FunctionName: props.lambdaFn.functionName },
										statistic: 'Sum',
									}),
									e5xx: new cloudwatch.Metric({
										namespace: 'AWS/Lambda',
										metricName: 'Url5xxCount',
										dimensionsMap: { FunctionName: props.lambdaFn.functionName },
										statistic: 'Sum',
									}),
								},
								label: 'availability %',
							}),
						],
						start: SLO_WINDOW,
						setPeriodToTimeRange: true,
						fullPrecision: true,
						width: 12,
					}),
					new cloudwatch.SingleValueWidget({
						title: `SLO (30d) — Latency ms (p50 < ${SLO_TARGETS.latencyMs.p50} / p95 < ${SLO_TARGETS.latencyMs.p95} / p99 < ${SLO_TARGETS.latencyMs.p99})`,
						// UrlRequestLatency は Function URL の受信から応答までで、コールドスタートを含む
						// (Lambda の Duration は初期化時間を含まない)
						metrics: (['p50', 'p95', 'p99'] as const).map(
							(stat) =>
								new cloudwatch.Metric({
									namespace: 'AWS/Lambda',
									metricName: 'UrlRequestLatency',
									dimensionsMap: { FunctionName: props.lambdaFn.functionName },
									statistic: stat,
									label: stat,
								}),
						),
						start: SLO_WINDOW,
						setPeriodToTimeRange: true,
						width: 12,
					}),
				],
				[
					new cloudwatch.SingleValueWidget({
						title: 'Alarm Status',
						// #3438: DynamoDB — Read/Write Capacity widget + dynamoSystemErrors metric を撤去
						// (DB backend は DSQL に一本化、DynamoDB table 無し)。
						metrics: [lambdaErrors.metric, lambdaUrl5xx.metric],
						width: 24,
					}),
				],
			],
		});

		// ================================================================
		// 4. AWS Budgets — $5/month with 3-tier alerts
		// ================================================================
		new budgets.CfnBudget(this, 'MonthlyBudget', {
			budget: {
				// budgetName は固定しない。通知先の変更は CloudFormation では置換になり、
				// 固定名だと新旧が同名で衝突して deploy が失敗する。
				budgetLimit: { amount: 5, unit: 'USD' },
				budgetType: 'COST',
				timeUnit: 'MONTHLY',
			},
			notificationsWithSubscribers: opsEmail
				? [
						{
							notification: {
								comparisonOperator: 'GREATER_THAN',
								notificationType: 'ACTUAL',
								threshold: 50,
								thresholdType: 'PERCENTAGE',
							},
							subscribers: [{ subscriptionType: 'EMAIL', address: opsEmail }],
						},
						{
							notification: {
								comparisonOperator: 'GREATER_THAN',
								notificationType: 'ACTUAL',
								threshold: 80,
								thresholdType: 'PERCENTAGE',
							},
							subscribers: [{ subscriptionType: 'EMAIL', address: opsEmail }],
						},
						{
							notification: {
								comparisonOperator: 'GREATER_THAN',
								notificationType: 'FORECASTED',
								threshold: 100,
								thresholdType: 'PERCENTAGE',
							},
							subscribers: [{ subscriptionType: 'EMAIL', address: opsEmail }],
						},
					]
				: [],
		});

		// 5. Cost Anomaly Detection
		// AWS アカウントのデフォルト "Default-Services-Monitor" を使用
		// （カスタムモニター作成はアカウント上限との競合で AlreadyExists エラーが発生するため削除）

		// ================================================================
		// 6. AWS Health → EventBridge → SNS (AWS障害の自動通知)
		// ================================================================
		new events.Rule(this, 'AwsHealthAlert', {
			ruleName: 'ganbari-quest-aws-health',
			description: 'AWS Health: 使用中サービスの障害・計画メンテナンス通知',
			eventPattern: {
				source: ['aws.health'],
				detailType: ['AWS Health Event'],
				detail: {
					// #3438: DYNAMODB を除去 (DB backend は DSQL に一本化)。
					service: ['LAMBDA', 'CLOUDFRONT', 'COGNITO', 'S3'],
					eventTypeCategory: ['issue', 'scheduledChange'],
				},
			},
			targets: [new events_targets.SnsTopic(opsTopic)],
		});

		// ================================================================
		// 7. External Health Check Prober (#1121)
		// Separate Lambda that pings /api/health every 1 hour.
		// Reports failures/degradation to Discord webhook.
		// ================================================================
		const discordWebhookHealth =
			props.discordWebhookHealth ??
			(this.node.tryGetContext('discordWebhookHealth') as string | undefined) ??
			'';

		const healthCheckLogGroup = new logs.LogGroup(this, 'HealthCheckLogGroup', {
			logGroupName: '/aws/lambda/ganbari-quest-health-check',
			retention: logs.RetentionDays.THREE_DAYS,
			removalPolicy: cdk.RemovalPolicy.DESTROY,
		});

		// #1214: CloudFront は geoRestriction('JP') を掛けているため、us-east-1 Lambda
		// からは常時 403 になる。Function URL (authType: NONE) を直叩きして Lambda/DB の
		// 生存確認をする。公開 URL は EDGE_CHECK_URL で別に確認し、403 を「DNS / TLS / CloudFront は
		// 生きている」と読む。
		// #1469: 週次実行統計を保持する SSM パラメータ
		const weeklyStatsParam = new ssm.StringParameter(this, 'HealthCheckWeeklyStats', {
			parameterName: '/ganbari-quest/health-check/weekly-stats',
			stringValue: '{}',
			description: 'Health check Lambda の週次実行統計（ハートビート通知用）',
			tier: ssm.ParameterTier.STANDARD,
		});

		// #1828: AWS Lambda Node.js 20.x EOL (2026-04-30) 対応で 22.x へ migration
		const healthCheckFn = new lambdaNode.NodejsFunction(this, 'HealthCheckFn', {
			functionName: 'ganbari-quest-health-check',
			entry: path.join(__dirname, '..', 'lambda', 'health-check', 'index.ts'),
			handler: 'handler',
			runtime: lambda.Runtime.NODEJS_22_X,
			architecture: lambda.Architecture.ARM_64,
			memorySize: 128,
			// 確認 10s + 待ち 10s + 再確認 10s + 通知。30s だと全断時に通知前に打ち切られる。
			timeout: cdk.Duration.seconds(60),
			environment: {
				HEALTH_CHECK_URL: props.functionUrl.url,
				EDGE_CHECK_URL: 'https://ganbari-quest.com/',
				OPS_TOPIC_ARN: opsTopic.topicArn,
				SSM_WEEKLY_STATS_PARAM: weeklyStatsParam.parameterName,
				...(discordWebhookHealth ? { DISCORD_WEBHOOK_HEALTH: discordWebhookHealth } : {}),
			},
			bundling: {
				minify: true,
				sourceMap: false,
			},
		});
		healthCheckFn.node.addDependency(healthCheckLogGroup);
		opsTopic.grantPublish(healthCheckFn);

		// #1470: 前回通知ステータス永続化用 SSM パラメータ（初期値 "normal"）
		const lastNotifiedStatusParam = new ssm.StringParameter(this, 'HealthCheckLastNotifiedStatus', {
			parameterName: '/ganbari-quest/health-check/last-notified-status',
			stringValue: 'normal',
			description: 'Health check Lambda が最後に Discord 通知したステータス（復旧通知判定用）',
			tier: ssm.ParameterTier.STANDARD,
		});

		// #1470 + #1469: SSM GetParameter / PutParameter 権限を付与（2 パラメータ）
		healthCheckFn.addToRolePolicy(
			new iam.PolicyStatement({
				actions: ['ssm:GetParameter', 'ssm:PutParameter'],
				resources: [lastNotifiedStatusParam.parameterArn, weeklyStatsParam.parameterArn],
			}),
		);

		// EventBridge Rule: trigger every 1 hour
		new events.Rule(this, 'HealthCheckSchedule', {
			ruleName: 'ganbari-quest-health-check',
			description: 'External health check prober: 1時間ごとに /api/health を確認',
			schedule: events.Schedule.rate(cdk.Duration.hours(1)),
			targets: [new events_targets.LambdaFunction(healthCheckFn)],
		});

		// ================================================================
		// Outputs
		// ================================================================
		new cdk.CfnOutput(this, 'OpsTopicArn', { value: opsTopic.topicArn });
		new cdk.CfnOutput(this, 'DashboardUrl', {
			value: `https://${this.region}.console.aws.amazon.com/cloudwatch/home?region=${this.region}#dashboards:name=ganbari-quest-ops`,
		});
		new cdk.CfnOutput(this, 'HealthCheckFunctionArn', {
			value: healthCheckFn.functionArn,
		});
	}
}
