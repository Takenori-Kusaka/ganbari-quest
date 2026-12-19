import { asChildId, type ChildId } from '#lib/domain/ids.ts';
// Demo IChildRepo implementation
// ADR-0048 §決定 §2: stateless Fake (read) + Stub (write) hybrid.

import type { ArchivedReason } from '#lib/domain/archive-types.ts';
import { getDefaultUiMode, isExplicitUiModeOverride } from '#lib/domain/validation/age-tier.ts';
import { DEMO_CHILDREN } from '#lib/server/demo/demo-data.ts';
import type { ChildProgressResetCounts } from '../interfaces/child-repo.interface';
import type { Child, InsertChildInput, UpdateChildInput } from '../types';

export async function findAllChildren(_tenantId: string): Promise<Child[]> {
	return DEMO_CHILDREN.filter((c) => c.isArchived === 0);
}

export async function findChildById(id: ChildId, _tenantId: string): Promise<Child | undefined> {
	return DEMO_CHILDREN.find((c) => c.id === id);
}

export async function findChildByUserId(
	userId: string,
	_tenantId: string,
): Promise<Child | undefined> {
	return DEMO_CHILDREN.find((c) => c.userId === userId);
}

export async function insertChild(input: InsertChildInput, _tenantId: string): Promise<Child> {
	const now = new Date().toISOString();
	const uiMode = input.uiMode ?? getDefaultUiMode(input.age);
	return {
		id: asChildId(0),
		nickname: input.nickname,
		age: input.age,
		birthDate: input.birthDate ?? null,
		theme: input.theme ?? 'blue',
		uiMode,
		// #4718 (QM): 復元は保存済みの手動フラグをそのまま渡す (導出すると誤認する)。
		uiModeManuallySet:
			input.uiModeManuallySet ?? (isExplicitUiModeOverride(input.age, input.uiMode) ? 1 : 0),
		avatarUrl: null,
		displayConfig: null,
		userId: null,
		birthdayBonusMultiplier: 1.0,
		lastBirthdayBonusYear: null,
		isArchived: 0,
		archivedReason: null,
		createdAt: now,
		updatedAt: now,
	};
}

export async function updateChild(
	id: ChildId,
	_input: UpdateChildInput,
	_tenantId: string,
): Promise<Child | undefined> {
	return DEMO_CHILDREN.find((c) => c.id === id);
}

export async function deleteChild(_id: ChildId, _tenantId: string): Promise<void> {
	// Stub: no-op
}

export async function resetChildProgressData(
	_id: ChildId,
	_tenantId: string,
): Promise<ChildProgressResetCounts> {
	// Stub: no-op (#3152)。#3184 item2: 件数は全 0 を返す (demo write は no-op)。
	return {
		activityLogs: 0,
		pointLedger: 0,
		loginBonuses: 0,
		childAchievements: 0,
		pointBalance: 0,
	};
}

// ---------- Archive / Restore ----------
// Phase 7 PR-2a (#2688): reason は ArchivedReason 型 (`ARCHIVED_REASONS` SSOT)。

export async function archiveChildren(
	_ids: ChildId[],
	_reason: ArchivedReason,
	_tenantId: string,
): Promise<void> {
	// Stub: no-op
}

export async function restoreArchivedChildren(
	_reason: ArchivedReason,
	_tenantId: string,
): Promise<void> {
	// Stub: no-op
}

export async function findArchivedChildren(_tenantId: string): Promise<Child[]> {
	return DEMO_CHILDREN.filter((c) => c.isArchived === 1);
}
