// src/lib/server/services/trial-notification-service.ts
// #737: トライアル終了時の通知フロー
// - 終了3日前 / 1日前 / 当日のメール通知
// - トライアル終了後の初回ログイン時モーダルフラグ管理

import { getPlanLabel, TRIAL_EMAIL_LABELS } from '#lib/domain/labels.ts';
import { PLAN_FULL_TERMS } from '#lib/domain/terms.ts';
import { resolveTenantEntitlement } from '#lib/server/auth/tenant-entitlement.ts';
import { getRepos } from '#lib/server/db/factory.ts';
import { logger } from '#lib/server/logger.ts';
import { getPlanLimits } from '#lib/server/services/plan-limit-service.ts';
import { type HtmlSafe, html } from './email-html';
import { sendEmail } from './email-service';
import type { TrialTier } from './trial-service';
import { getTrialStatus } from './trial-service';

// ============================================================
// Types
// ============================================================

export interface TrialNotificationSchedule {
	tenantId: string;
	daysRemaining: number;
	trialEndDate: string;
	trialTier: TrialTier;
	notifications: TrialNotificationType[];
}

export type TrialNotificationType =
	| 'trial_ending_3days'
	| 'trial_ending_1day'
	| 'trial_ended_today'
	| 'trial_expired_login';

/**
 * トライアル通知の送信済マーカー key (#4721)。
 *
 * 通知種別ごとに 1 key。値は「そのトライアルの終了日」で、
 * 同じ契約の同じ通知は 1 通・新しいトライアルなら再送される、を両立する。
 * 種別は 4 つで固定なので key が無限に増えることはない。
 */
export function trialNotificationSentKey(notifType: TrialNotificationType): string {
	return `trial_notif_sent_${notifType}`;
}

export interface TrialExpirationInfo {
	isExpired: boolean;
	wasTrialUsed: boolean;
	showExpirationModal: boolean;
	trialTier: TrialTier | null;
	archivedResourceCount: number;
}

// ============================================================
// Constants
// ============================================================

const _NOTIFICATION_THRESHOLDS = [3, 1, 0] as const;

// ============================================================
// Notification schedule
// ============================================================

/**
 * テナントのトライアル状態に応じて送信すべき通知の種類を判定する。
 *
 * cron ジョブ / scheduled task から日次で呼び出される想定。
 */
export async function getNotificationSchedule(
	tenantId: string,
): Promise<TrialNotificationSchedule | null> {
	// #4707: 有料契約中 (licenseStatus=ACTIVE) のテナントはトライアル中ではない。トライアル中に
	// 本契約した顧客へ「トライアル本日終了」メールを送らないよう、契約状態を AND で掛ける
	// (`findActiveTrials` の移行済み除外と独立した第 2 防御)。
	const { licenseStatus } = await resolveTenantEntitlement(tenantId);
	const status = await getTrialStatus(tenantId, licenseStatus);

	// #4628: `isTrialActive` で narrowing すれば trialEndDate / trialTier は具体値に確定する
	// (旧実装の `|| !status.trialEndDate || !status.trialTier` は、型が保証しない分を
	// 実行時に手で埋め合わせていたもの)。
	if (!status.isTrialActive) {
		return null;
	}

	const notifications: TrialNotificationType[] = [];

	if (status.daysRemaining === 3) {
		notifications.push('trial_ending_3days');
	}
	if (status.daysRemaining === 1) {
		notifications.push('trial_ending_1day');
	}
	if (status.daysRemaining === 0) {
		notifications.push('trial_ended_today');
	}

	if (notifications.length === 0) return null;

	return {
		tenantId,
		daysRemaining: status.daysRemaining,
		trialEndDate: status.trialEndDate,
		trialTier: status.trialTier,
		notifications,
	};
}

// ============================================================
// Email notifications
// ============================================================

/**
 * トライアル終了3日前のメール通知を送信する。
 */
export async function sendTrialEnding3DaysEmail(
	email: string,
	trialEndDate: string,
	trialTier: TrialTier,
): Promise<boolean> {
	const tierLabel = getPlanLabel(trialTier);
	const freeLimits = getPlanLimits('free');
	const retentionDays = freeLimits.historyRetentionDays;
	return sendEmail({
		to: email,
		subject: '【がんばりクエスト】トライアル期間が残り3日です',
		htmlBody: wrapTrialEmailTemplate(html`
      <h2>トライアル期間が残り3日です</h2>
      <p>現在ご利用中の<strong>${tierLabel}</strong>のトライアル期間は <strong>${trialEndDate}</strong> に終了します。</p>
      <p>トライアル終了後は、${PLAN_FULL_TERMS.free}に切り替わります。${PLAN_FULL_TERMS.free}では以下の制限があります:</p>
      <ul>
        <li>登録できる子供の数: ${freeLimits.maxChildren}人まで</li>
        <li>カスタム活動数: ${freeLimits.maxActivities}個まで</li>
        <li>${TRIAL_EMAIL_LABELS.freeRetentionLine(retentionDays)}</li>
      </ul>
      <p><strong>${TRIAL_EMAIL_LABELS.retentionIrreversibleLine(retentionDays)}</strong></p>
      <p>引き続きすべての機能をご利用いただくには、本契約へのお申し込みをお願いいたします。</p>
      <p style="text-align: center; margin: 24px 0;">
        <a href="https://ganbari-quest.com/admin/subscription" class="button">プランを確認する</a>
      </p>
    `),
		textBody: `トライアル期間が残り3日です\n\n${tierLabel}のトライアル期間は ${trialEndDate} に終了します。\n終了後は${PLAN_FULL_TERMS.free}に切り替わります。\n${TRIAL_EMAIL_LABELS.freeRetentionLine(retentionDays)}\n${TRIAL_EMAIL_LABELS.retentionIrreversibleLine(retentionDays)}\n\n引き続きご利用いただくには、本契約へのお申し込みをお願いいたします。\n\nプラン確認: https://ganbari-quest.com/admin/subscription`,
	});
}

/**
 * トライアル終了1日前のメール通知を送信する。
 */
export async function sendTrialEnding1DayEmail(
	email: string,
	trialEndDate: string,
	trialTier: TrialTier,
): Promise<boolean> {
	const tierLabel = getPlanLabel(trialTier);
	const retentionDays = getPlanLimits('free').historyRetentionDays;
	return sendEmail({
		to: email,
		subject: '【がんばりクエスト】トライアルが明日終了します',
		htmlBody: wrapTrialEmailTemplate(html`
      <h2>トライアルが明日終了します</h2>
      <p><strong>${tierLabel}</strong>のトライアル期間は <strong>明日（${trialEndDate}）</strong> に終了します。終了後は${PLAN_FULL_TERMS.free}に切り替わります。</p>
      <p>${TRIAL_EMAIL_LABELS.archiveRestorableLine(PLAN_FULL_TERMS.free)}</p>
      <p><strong>${TRIAL_EMAIL_LABELS.retentionIrreversibleLine(retentionDays)}</strong></p>
      <p style="text-align: center; margin: 24px 0;">
        <a href="https://ganbari-quest.com/admin/subscription" class="button">プランを確認する</a>
      </p>
    `),
		textBody: `トライアルが明日終了します\n\n${tierLabel}のトライアル期間は明日（${trialEndDate}）に終了します。\n終了後は${PLAN_FULL_TERMS.free}に切り替わります。\n${TRIAL_EMAIL_LABELS.archiveRestorableLine(PLAN_FULL_TERMS.free)}\n${TRIAL_EMAIL_LABELS.retentionIrreversibleLine(retentionDays)}\n\nプラン確認: https://ganbari-quest.com/admin/subscription`,
	});
}

/**
 * トライアル終了当日のメール通知を送信する。
 */
export async function sendTrialEndedTodayEmail(
	email: string,
	trialTier: TrialTier,
): Promise<boolean> {
	const tierLabel = getPlanLabel(trialTier);
	const retentionDays = getPlanLimits('free').historyRetentionDays;
	return sendEmail({
		to: email,
		subject: '【がんばりクエスト】トライアル期間が終了しました',
		htmlBody: wrapTrialEmailTemplate(html`
      <h2>トライアル期間が終了しました</h2>
      <p><strong>${tierLabel}</strong>のトライアル期間が終了しました。現在は${PLAN_FULL_TERMS.free}でご利用いただいています。</p>
      <p>${TRIAL_EMAIL_LABELS.archiveRestorableLine(PLAN_FULL_TERMS.free)}</p>
      <p><strong>${TRIAL_EMAIL_LABELS.retentionIrreversibleLine(retentionDays)}</strong></p>
      <p style="text-align: center; margin: 24px 0;">
        <a href="https://ganbari-quest.com/admin/subscription" class="button">プランを確認する</a>
      </p>
    `),
		textBody: `トライアル期間が終了しました\n\n${tierLabel}のトライアル期間が終了しました。\n現在は${PLAN_FULL_TERMS.free}でのご利用となります。\n${TRIAL_EMAIL_LABELS.archiveRestorableLine(PLAN_FULL_TERMS.free)}\n${TRIAL_EMAIL_LABELS.retentionIrreversibleLine(retentionDays)}\n\nプラン確認: https://ganbari-quest.com/admin/subscription`,
	});
}

// ============================================================
// Trial expiration check (for login-time modal)
// ============================================================

/**
 * トライアル終了後の初回ログイン時に表示すべきモーダル情報を返す。
 *
 * 条件:
 * - トライアルを使用済み (trialUsed=true)
 * - 現在アクティブでない (isTrialActive=false)
 * - 有料プランでない (licenseStatus != 'active')
 * - まだモーダルを表示していない (settings の trial_expiration_modal_shown が false)
 */
export async function getTrialExpirationInfo(
	tenantId: string,
	licenseStatus: string,
): Promise<TrialExpirationInfo> {
	const status = await getTrialStatus(tenantId, licenseStatus);

	const isExpired = status.trialUsed && !status.isTrialActive;
	const isNotPaid = licenseStatus !== 'active';

	if (!isExpired || !isNotPaid) {
		return {
			isExpired: false,
			wasTrialUsed: status.trialUsed,
			showExpirationModal: false,
			trialTier: null,
			archivedResourceCount: 0,
		};
	}

	// モーダル表示済みフラグをチェック
	const repos = getRepos();
	const settings = await repos.settings.getSettings(['trial_expiration_modal_shown'], tenantId);
	const alreadyShown = settings.trial_expiration_modal_shown === 'true';

	// アーカイブ済みリソース数を取得
	const archivedChildren = await repos.child.findArchivedChildren(tenantId);

	return {
		isExpired: true,
		wasTrialUsed: true,
		showExpirationModal: !alreadyShown,
		trialTier: status.trialTier,
		archivedResourceCount: archivedChildren.length,
	};
}

/**
 * トライアル終了モーダルを表示済みとしてマークする。
 */
export async function markTrialExpirationModalShown(tenantId: string): Promise<void> {
	const repos = getRepos();
	await repos.settings.setSetting('trial_expiration_modal_shown', 'true', tenantId);
	logger.info('[trial-notification] Trial expiration modal marked as shown', {
		context: { tenantId },
	});
}

/**
 * 1 テナント × 1 通知種別を送る (#4721)。
 *
 * **送信済マーカーで冪等化する。** cron-dispatcher の Lambda 非同期 retry
 * (Function URL 30 秒 timeout で発火しうる) や手動再実行で、同じトライアルの同じ通知が
 * 2 通届いていた。値をトライアル終了日にすることで「同じ契約の同じ通知は 1 通」かつ
 * 「新しいトライアルなら再送される」を両立する (値を日付にすると、同じ日の再実行は
 * 防げても翌日にもう 1 通出てしまう)。
 */
async function sendTrialNotificationOnce(
	tenantId: string,
	email: string,
	schedule: TrialNotificationSchedule,
	notifType: TrialNotificationType,
): Promise<'sent' | 'skipped' | 'error'> {
	const repos = getRepos();
	const sentKey = trialNotificationSentKey(notifType);
	if ((await repos.settings.getSetting(sentKey, tenantId)) === schedule.trialEndDate) {
		return 'skipped';
	}

	let success = false;
	switch (notifType) {
		case 'trial_ending_3days':
			success = await sendTrialEnding3DaysEmail(email, schedule.trialEndDate, schedule.trialTier);
			break;
		case 'trial_ending_1day':
			success = await sendTrialEnding1DayEmail(email, schedule.trialEndDate, schedule.trialTier);
			break;
		case 'trial_ended_today':
			success = await sendTrialEndedTodayEmail(email, schedule.trialTier);
			break;
		default:
			return 'skipped';
	}

	if (!success) return 'error';
	// 送信できたときだけマーカーを立てる (失敗した回は次回実行で再試行される)
	await repos.settings.setSetting(sentKey, schedule.trialEndDate, tenantId);
	return 'sent';
}

/**
 * トライアル通知を一括処理する（cron ジョブ用）。
 *
 * 各テナントのオーナーメールアドレスを取得し、
 * 通知スケジュールに応じてメールを送信する。
 */
export async function processTrialNotifications(
	tenantIds: string[],
): Promise<{ sent: number; skipped: number; errors: number }> {
	let sent = 0;
	let skipped = 0;
	let errors = 0;

	for (const tenantId of tenantIds) {
		try {
			const schedule = await getNotificationSchedule(tenantId);
			if (!schedule) {
				skipped++;
				continue;
			}

			// テナントオーナーのメールアドレスを取得
			const repos = getRepos();
			const tenant = await repos.auth.findTenantById(tenantId);
			if (!tenant) {
				skipped++;
				continue;
			}

			const members = await repos.auth.findTenantMembers(tenantId);
			const owner = members.find((m) => m.role === 'owner');
			if (!owner) {
				skipped++;
				continue;
			}

			const user = await repos.auth.findUserById(owner.userId);
			if (!user?.email) {
				skipped++;
				continue;
			}

			for (const notifType of schedule.notifications) {
				const outcome = await sendTrialNotificationOnce(tenantId, user.email, schedule, notifType);
				if (outcome === 'sent') sent++;
				else if (outcome === 'skipped') skipped++;
				else errors++;
			}
		} catch (err) {
			logger.error('[trial-notification] Failed to process tenant', {
				error: String(err),
				context: { tenantId },
			});
			errors++;
		}
	}

	return { sent, skipped, errors };
}

// ============================================================
// Email template helper
// ============================================================

function wrapTrialEmailTemplate(content: HtmlSafe): string {
	return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 0; padding: 0; background: #f5f5f5; }
  .container { max-width: 600px; margin: 0 auto; background: #ffffff; }
  .header { background: linear-gradient(135deg, #f59e0b, #d97706); padding: 24px; text-align: center; }
  .header h1 { color: #ffffff; font-size: 20px; margin: 0; }
  .content { padding: 32px 24px; color: #333333; line-height: 1.7; }
  .content h2 { color: #d97706; font-size: 18px; margin-top: 0; }
  .footer { padding: 16px 24px; background: #f9fafb; text-align: center; font-size: 12px; color: #9ca3af; border-top: 1px solid #e5e7eb; }
  .button { display: inline-block; padding: 12px 24px; background: #f59e0b; color: #ffffff !important; text-decoration: none; border-radius: 8px; font-weight: bold; }
  ul { padding-left: 20px; }
  li { margin-bottom: 4px; }
</style>
</head>
<body>
<div class="container">
  <div class="header">
    <h1>がんばりクエスト</h1>
  </div>
  <div class="content">
    ${content}
  </div>
  <div class="footer">
    <p>このメールは「がんばりクエスト」から自動送信されています。</p>
    <p>&copy; 2026 がんばりクエスト</p>
  </div>
</div>
</body>
</html>`;
}
