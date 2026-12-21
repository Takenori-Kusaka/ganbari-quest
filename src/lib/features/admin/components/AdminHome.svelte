<script lang="ts">
import type { ChildId } from '#lib/domain/ids.ts';
import { ADMIN_HOME_LABELS, DEMO_LABELS, USAGE_TIME_LABELS } from '#lib/domain/labels.ts';
import type { PointSettings } from '#lib/domain/point-display.ts';
import { formatPointValue, getUnitLabel } from '#lib/domain/point-display.ts';
import WeeklyUsageChart from '#lib/features/usage/WeeklyUsageChart.svelte';
import MonthlyValuePreview from '#lib/features/value-preview/MonthlyValuePreview.svelte';
import type { OnboardingProgress } from '#lib/server/services/onboarding-service.ts';
import type { TenantValuePreview } from '#lib/server/services/value-preview-service.ts';
import Card from '#lib/ui/primitives/Card.svelte';
import ChildListCard from './ChildListCard.svelte';
import NotificationPermissionBanner from './NotificationPermissionBanner.svelte';
import OnboardingChecklist from './OnboardingChecklist.svelte';
import PremiumWelcome from './PremiumWelcome.svelte';
import SetupResumeBanner from './SetupResumeBanner.svelte';

interface ChildSummary {
	id: ChildId;
	nickname: string;
	age: number;
	uiMode: string;
	theme: string;
	balance: number;
	avatarUrl?: string | null;
	birthDate?: string | null;
	level?: number;
	levelTitle?: string;
}

interface MonthSummaryData {
	totalActivities: number;
	currentLevel: number;
	newAchievements: number;
}

// #2295 (EPIC #2294 ①): SeasonEventInfo / MemoryTicketInfo 削除済 (2026-05-19)
// #3033: PlanStats / TrialStatusProp は PlanStatusCard 撤去 (subscription ページ一本化) に伴い削除

interface Props {
	children: ChildSummary[];
	pointSettings: PointSettings;
	onboarding?: OnboardingProgress | null;
	mode: 'live' | 'demo';
	basePath: string;
	monthlySummaries?: Record<string, MonthSummaryData>;
	currentMonth?: string;
	planTier?: 'free' | 'standard' | 'family';
	showPremiumWelcome?: boolean;
	// #2295 (EPIC #2294 ①): seasonalInfo 削除済 (2026-05-19)
	/** #1292: 本日の子供ごとの使用時間サマリー */
	todayUsage?: { childId: ChildId; childName: string; durationMin: number }[];
	/** #1576: 週次使用時間サマリー（子供ごとの日別使用時間） */
	weeklyUsage?: {
		childId: ChildId;
		childName: string;
		dailySummary: { date: string; durationMin: number }[];
	}[];
	/** #1600: 初月価値プレビュー（マイルストーン + 30 日後親レポート） */
	valuePreview?: TenantValuePreview | null;
}

let {
	children,
	pointSettings,
	onboarding = null,
	mode,
	basePath,
	monthlySummaries = {},
	currentMonth = '',
	planTier = 'free',
	showPremiumWelcome = false,
	todayUsage = [],
	weeklyUsage = [],
	valuePreview = null,
}: Props = $props();

// svelte-ignore state_referenced_locally
let welcomeVisible = $state(showPremiumWelcome);

async function handleDismissWelcome() {
	welcomeVisible = false;
	try {
		const formData = new FormData();
		formData.append('', '');
		await fetch('?/dismissPremiumWelcome', { method: 'POST', body: formData });
	} catch {
		// Dismissal UI already hidden; server persist failure is non-critical
	}
}

const isDemo = $derived(mode === 'demo');
// #4868 adversarial round 5: **ウィザードを歩いている間は admin の checklist を出さない**。
// required 5 項目は step 1〜4 と `/switch` で埋まるので、印が立っている世帯にはこのカードが
// 「6/6 完了 (100%)」と出る。しかも「非表示にする」は `allCompleted` の側にしか無いので
// **消せない**。その間の案内は `admin/+layout.svelte` が出す `SetupResumeBanner`
// (variant=context) が担う — 案内は 1 つにする。
const showOnboarding = $derived(
	!isDemo &&
		onboarding &&
		!onboarding.dismissed &&
		!onboarding.allCompleted &&
		!onboarding.wizardInProgress,
);
const onboardingComplete = $derived(!isDemo && onboarding?.allCompleted && !onboarding?.dismissed);
// #4868 adversarial round 6: **`/admin` に直接着地したときに案内が全消灯していた**。
//
// round 5 で `showOnboarding` から `wizardInProgress` を外したが、その受け皿と書いた
// `admin/+layout.svelte` の `SetupResumeBanner` は `?from=setup` かつ `pathname !== '/admin'`
// のときにしか出ない (`+layout.server.ts` の `fromSetup`)。`/admin` は AdminLayout の
// 「🏠 ホーム」タブと `/switch` の「🔒 ご家族の見守り画面」の遷移先そのものなので、
// **この PR が新設した「あとでやる」の 1 手先が行き止まり**になっていた (実測: SSR payload で
// `setupOnboarding: null` / `wizardInProgress: true`、onboarding 系 testid 0 件)。
//
// ここは `onboarding` を既に受け取っているので、追加の I/O なしに同じバナーを出せる。
// layout 側は `/admin` を除外したままなので二重には出ない。
const showWizardResume = $derived(
	!isDemo && onboarding && !onboarding.dismissed && onboarding.wizardInProgress,
);

// #3033: ワンクリックアップグレード (#767) は /admin/subscription (SaasLicensePanel) に一本化

const ps = $derived(pointSettings);
const fmtBal = (pts: number) => formatPointValue(pts, ps.mode, ps.currency, ps.rate);
const unit = $derived(getUnitLabel(ps.mode, ps.currency));

function childLink(child: ChildSummary): string {
	if (isDemo) {
		return `/demo/${child.uiMode}/home?childId=${child.id}`;
	}
	return `${basePath}/children?id=${child.id}`;
}
</script>

<svelte:head>
	<title>{ADMIN_HOME_LABELS.pageTitle}{isDemo ? ADMIN_HOME_LABELS.pageTitleDemoSuffix : ''}</title>
</svelte:head>

{#if welcomeVisible && (planTier === 'standard' || planTier === 'family')}
	<PremiumWelcome planTier={planTier} onDismiss={handleDismissWelcome} />
{/if}

<div class="space-y-6">
	<!-- Page heading (visually compact, semantically correct) -->
	<h1 class="dashboard-heading">{ADMIN_HOME_LABELS.heading}{isDemo ? ADMIN_HOME_LABELS.headingDemoSuffix : ''}</h1>

	<!-- Onboarding Checklist (replaces tutorial banner for new users) -->
	{#if showWizardResume && onboarding}
		<!-- #4868 round 6: ウィザード中断中の `/admin` 着地。checklist は「6/6 完了」と出て
		     しかも消せないので出さない。代わりにウィザードへ戻す 1 本の導線を出す -->
		<SetupResumeBanner {onboarding} variant="context" />
	{:else if showOnboarding && onboarding}
		<OnboardingChecklist {onboarding} />
	{:else if onboardingComplete && onboarding}
		<div class="onboarding-complete-card" data-testid="onboarding-complete">
			<span class="text-2xl">🎉</span>
			<p class="font-bold text-[var(--color-feedback-success-text)]">{ADMIN_HOME_LABELS.onboardingCompleteText}</p>
			<form method="POST" action="?/dismissOnboarding">
				<button type="submit" class="dismiss-complete-btn">{ADMIN_HOME_LABELS.onboardingDismissButton}</button>
			</form>
		</div>
	{/if}

	<!-- 通知許可バナー -->
	{#if !isDemo}
		<NotificationPermissionBanner />
	{/if}

	<!-- #3033: PlanStatusCard / plan-quick-link は撤去。プラン情報は header (AdminLayout) と
	     /admin/subscription (SaasLicensePanel) に一本化 (body 常設プランカードは業界慣行外) -->

	<!-- Summary Cards -->
	<div class="grid grid-cols-2 gap-3" data-tutorial="summary-cards">
		<Card variant="elevated" class="text-center" role="group" aria-label={ADMIN_HOME_LABELS.summaryChildrenAria}>
			<p class="text-2xl font-bold text-[var(--color-action-primary)]">{children.length}</p>
			<p class="text-xs text-[var(--color-text-tertiary)] mt-1">{ADMIN_HOME_LABELS.summaryChildrenLabel}</p>
		</Card>
		<Card variant="elevated" class="text-center" role="group" aria-label={ADMIN_HOME_LABELS.summaryPointsAria}>
			<p class="text-2xl font-bold text-[var(--color-text-gold)]">
				{fmtBal(children.reduce((sum, c) => sum + c.balance, 0))}
			</p>
			<p class="text-xs text-[var(--color-text-tertiary)] mt-1">{ADMIN_HOME_LABELS.summaryPointsTotalPrefix}{unit}</p>
		</Card>
	</div>

	<!-- Monthly Summary -->
	{#if currentMonth && children.length > 0}
		{@const monthMatch = currentMonth.match(/^(\d{4})-0?(\d{1,2})$/)}
		{@const monthLabel = monthMatch && monthMatch[1] && monthMatch[2] ? ADMIN_HOME_LABELS.monthLabel(monthMatch[1], monthMatch[2]) : currentMonth}
		<section>
			<div class="flex items-center justify-between mb-3">
				<h2 class="text-lg font-bold text-[var(--color-text)]" data-tutorial="monthly-summary">{ADMIN_HOME_LABELS.monthlyHeadingPrefix}{monthLabel}{ADMIN_HOME_LABELS.monthlyHeadingSuffix}</h2>
				<a href="{basePath}/reports" class="text-xs text-[var(--color-brand-500)] hover:underline">{ADMIN_HOME_LABELS.monthlyDetailsLink}</a>
			</div>
			<div class="grid gap-3">
				{#each children as child}
					{@const summary = monthlySummaries[child.id]}
					{#if summary}
						<div class="bg-[var(--color-surface-card)] rounded-xl p-4 shadow-sm">
							<p class="text-sm font-bold text-[var(--color-text)] mb-2">{child.nickname}</p>
							<div class="flex gap-3">
								<div class="monthly-stat monthly-stat--blue" role="group" aria-label={ADMIN_HOME_LABELS.monthlyChildActivitiesAria(child.nickname)}>
									<p class="monthly-stat__heading">{ADMIN_HOME_LABELS.monthlyActivitiesHeading}</p>
									<p class="monthly-stat__value">{summary.totalActivities}</p>
									<p class="monthly-stat__unit">{ADMIN_HOME_LABELS.monthlyActivitiesUnit}</p>
								</div>
								<div class="monthly-stat monthly-stat--purple" role="group" aria-label={ADMIN_HOME_LABELS.monthlyChildLevelAria(child.nickname)}>
									<p class="monthly-stat__heading">{ADMIN_HOME_LABELS.monthlyLevelHeading}</p>
									<p class="monthly-stat__value">{summary.currentLevel}</p>
								</div>
								<div class="monthly-stat monthly-stat--amber" role="group" aria-label={ADMIN_HOME_LABELS.monthlyChildAchievementsAria(child.nickname)}>
									<p class="monthly-stat__heading">{ADMIN_HOME_LABELS.monthlyAchievementsHeading}</p>
									<p class="monthly-stat__value">{summary.newAchievements}</p>
									<p class="monthly-stat__unit">{ADMIN_HOME_LABELS.monthlyAchievementsUnit}</p>
								</div>
							</div>
						</div>
					{/if}
				{/each}
			</div>
		</section>
	{/if}

	<!-- #1600 ADR-0023 I9: 初月価値プレビュー（マイルストーン + 30 日プレビュー） -->
	{#if !isDemo && valuePreview}
		<MonthlyValuePreview preview={valuePreview} />
	{/if}

	<!-- #1292: 本日の使用時間 -->
	{#if !isDemo && todayUsage.length > 0}
		<section data-testid="today-usage-section">
			<h2 class="text-lg font-bold text-[var(--color-text)]" aria-label={USAGE_TIME_LABELS.todayUsage}>{ADMIN_HOME_LABELS.todayUsageHeading}{USAGE_TIME_LABELS.todayUsage}</h2>
			<div class="usage-grid mt-3">
				{#each todayUsage as usage}
					<Card variant="elevated" class="p-3" role="group" aria-label={USAGE_TIME_LABELS.todayUsageOf(usage.childName)}>
						<p class="usage-card__name">{usage.childName}</p>
						<div class="usage-bar-wrap" role="progressbar" aria-valuenow={usage.durationMin} aria-valuemin={0} aria-valuemax={15} aria-label={USAGE_TIME_LABELS.minutesUsed(usage.durationMin)}>
							<div
								class="usage-bar"
								style:width="{Math.min(100, (usage.durationMin / 15) * 100)}%"
							></div>
						</div>
						<p class="usage-card__time">{USAGE_TIME_LABELS.minutesOf15(usage.durationMin)}</p>
					</Card>
				{/each}
			</div>
		</section>
	{/if}

	<!-- #1576: 今週の使用時間 bar chart -->
	{#if !isDemo && weeklyUsage.length > 0}
		<section data-testid="weekly-usage-section">
			<h2 class="text-lg font-bold text-[var(--color-text)] mb-3">{ADMIN_HOME_LABELS.weeklyUsageHeading}{USAGE_TIME_LABELS.weeklyUsage}</h2>
			<Card variant="elevated" class="p-4">
				<WeeklyUsageChart data={weeklyUsage} />
			</Card>
		</section>
	{/if}

	<!-- Children Overview -->
	<section>
		<h2 class="text-lg font-bold text-[var(--color-text-primary)] mb-3">{ADMIN_HOME_LABELS.childrenSectionTitle}</h2>
		{#if children.length === 0}
			<Card class="p-8 text-center text-[var(--color-text-tertiary)]">
				<p>{ADMIN_HOME_LABELS.childrenEmpty}</p>
			</Card>
		{:else}
			<div class="grid gap-3">
				{#each children as child, i}
					<ChildListCard
						child={{
							...child,
							theme: child.theme,
							level: child.level ?? 1,
						}}
						isSelected={false}
						href={childLink(child)}
						dataTutorial={i === 0 ? 'child-card-first' : undefined}
						formatBalance={fmtBal}
					/>
				{/each}
			</div>
		{/if}
	</section>

	<!-- Demo CTA (demo only) -->
	{#if isDemo}
		<div class="bg-gradient-to-r from-[var(--color-feedback-warning-bg)] to-[var(--color-orange-50)] border border-[var(--color-feedback-warning-border)] rounded-xl p-4 text-center">			<p class="text-sm font-bold text-[var(--color-text)] mb-1">{ADMIN_HOME_LABELS.demoCtaTitle}</p>			<p class="text-xs text-[var(--color-text-muted)] mb-3">
				{ADMIN_HOME_LABELS.demoCtaHint}
			</p>
			<a
				href={DEMO_LABELS.signupHref}
				class="inline-block w-full py-2.5 bg-gradient-to-r from-[var(--color-warning)] to-[var(--color-orange-500)] text-white font-bold rounded-xl text-center text-sm"			>				{ADMIN_HOME_LABELS.demoCtaButton}
			</a>
		</div>
	{/if}
</div>

<style>
	/* #508: Page heading */
	.dashboard-heading {
		font-size: 1.25rem;
		font-weight: 700;
		color: var(--color-text-primary, #1f2937);
		margin: 0;
	}

	/* #503 + #508: Monthly stat cards */
	.monthly-stat {
		flex: 1;
		border-radius: 0.5rem;
		padding: 0.5rem;
		text-align: center;
	}

	.monthly-stat--blue {
		background: var(--color-info-50, #eff6ff);
	}

	.monthly-stat--purple {
		background: var(--color-stat-purple-bg, #f5f3ff);
	}

	.monthly-stat--amber {
		background: var(--color-warning-50, #fffbeb);
	}

	.monthly-stat__heading {
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--color-text-secondary, #4b5563);
	}

	.monthly-stat__value {
		font-size: 1.125rem;
		font-weight: 700;
		color: var(--color-text-primary, #1f2937);
	}

	.monthly-stat__unit {
		font-size: 0.6875rem;
		color: var(--color-text-tertiary, #6b7280);
	}

	.onboarding-complete-card {
		display: flex;
		align-items: center;
		gap: 12px;
		background: linear-gradient(135deg, var(--color-success-50, #f0fdf4), var(--color-surface-card));
		border: 1px solid var(--color-success-300, #86efac);
		border-radius: var(--radius-lg, 12px);
		padding: 16px;
	}

	.dismiss-complete-btn {
		margin-left: auto;
		background: none;
		border: none;
		color: var(--color-text-tertiary);
		font-size: 0.75rem;
		cursor: pointer;
		text-decoration: underline;
	}

	/* #1292: Today's usage time */
	.usage-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
		gap: 0.75rem;
	}

	.usage-card__name {
		font-size: 0.8rem;
		font-weight: 700;
		color: var(--color-text-primary);
		margin-bottom: 0.4rem;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.usage-bar-wrap {
		height: 6px;
		background: var(--color-surface-muted);
		border-radius: 9999px;
		overflow: hidden;
		margin-bottom: 0.35rem;
	}

	.usage-bar {
		height: 100%;
		background: var(--color-action-primary);
		border-radius: 9999px;
		transition: width 0.4s ease;
		min-width: 4px;
	}

	.usage-card__time {
		font-size: 0.7rem;
		color: var(--color-text-tertiary);
	}
</style>
