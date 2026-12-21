// tests/unit/routes/activities-import-merge-quota-gate.test.ts
// #3759: #3740 (#3753) の gate 完全性残余 — api/v1/activities/import mode=merge の
// checkActivityLimit gate 欠落を塞ぐ回帰 lock。
//
// 背景 (QM Tier2 レビュー V-2 横展開):
//   #3753 は api/v1 POST / copyFromChild に checkActivityLimit gate を追加したが、
//   api/v1/activities/import mode=merge (dispatchImport 経由) は gate 未通過で実行され、
//   admin importPack (#2894 で gate 済) と非対称だった。free tenant が上限到達後も import で
//   活動を増やせる (取込活動は seed source で quota 集計対象外だが、上限自体の enforce が漏れる)。
//
// 修正 (failing-test-first、ADR-0061): mode=merge の dispatchImport 前に
// checkActivityLimit gate を追加し、5 producer 全経路で gate 対称化。
// 設計判断: admin importPack (#2894) と同型 (source は import strategy が seed を付与するため
// 上書きしない。本 endpoint は client 供給 source 欄を持たないため #3753 POST の source 強制は N/A)。

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FREE_PLAN_QUOTA } from '#lib/domain/constants/plan-quota.ts';
import { PLAN_GATE_LABELS } from '#lib/domain/labels.ts';
import { ACTIVITY_QUOTA_TERMS } from '#lib/domain/terms.ts';

const mockCheckActivityLimit = vi.fn();
const mockDispatchImport = vi.fn();
const mockRegistryGet = vi.fn();

vi.mock('#lib/server/services/plan-limit-service.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/services/plan-limit-service.ts')>(
		'#lib/server/services/plan-limit-service.ts',
	);
	return { ...actual, checkActivityLimit: mockCheckActivityLimit };
});

vi.mock('#lib/marketplace/index.ts', () => ({
	dispatchImport: (...args: unknown[]) => mockDispatchImport(...args),
	marketplaceRegistry: { get: (...args: unknown[]) => mockRegistryGet(...args) },
}));

// #4692: 取込先 child を明示注入するため handler が getAllChildren を呼ぶ
// (旧: service 内で「tenant 最初の child」に silent bind していた)。
const mockGetAllChildren = vi.fn();
vi.mock('#lib/server/services/child-service.ts', () => ({
	getAllChildren: (...args: unknown[]) => mockGetAllChildren(...args),
}));

const { POST } = await import('../../../src/routes/api/v1/activities/import/+server');

function makeEvent(mode: string, activities: unknown[]) {
	return {
		url: new URL(`https://x/api/v1/activities/import?mode=${mode}`),
		request: new Request('https://x/api/v1/activities/import', {
			method: 'POST',
			body: JSON.stringify({ activities }),
		}),
		// develop の #3334 で本 endpoint に requireRole(['owner','parent']) が入ったため、
		// gate 検証には認証済 parent context (role 付き) を与える。
		locals: { context: { tenantId: 't1', licenseStatus: 'none', role: 'parent' } },
		// biome-ignore lint/suspicious/noExplicitAny: minimal RequestEvent stub for handler unit test
	} as any;
}

const validActivity = { name: '宿題をする', categoryCode: 'benkyou' };

beforeEach(() => {
	vi.clearAllMocks();
	// strategy.parse は rawPayload をそのまま返す stub
	mockRegistryGet.mockReturnValue({
		strategy: {
			parse: (raw: unknown) => raw,
			preview: vi.fn(),
		},
	});
	mockDispatchImport.mockResolvedValue({ imported: 1, skipped: 0, errors: [] });
	mockGetAllChildren.mockResolvedValue([{ id: '1' }, { id: '2' }]);
});

describe('#3759 api/v1/activities/import mode=merge — checkActivityLimit gate', () => {
	it('上限到達 (allowed=false) では 403 PLAN_LIMIT_EXCEEDED を返し dispatchImport を呼ばない', async () => {
		mockCheckActivityLimit.mockResolvedValue({ allowed: false, current: 3, max: 3 });
		const res = await POST(makeEvent('merge', [validActivity]));
		expect(res.status).toBe(403);
		const body = await res.json();
		expect(body.error.code).toBe('PLAN_LIMIT_EXCEEDED');
		expect(mockDispatchImport).not.toHaveBeenCalled();
	});

	// #4693 (rebase 時に追加): **この call site の文言を pin する**。
	//
	// #4767 (PO 回答 #4) が「機能名だけ渡して errors.ts が 1 文に組み立てる」構造にし、
	// #4693 (PO 回答 #1) が「上限が数えるのは custom だけ / プリセット取込は無制限」という中身を
	// 決めた。両方が同じ 1 行に乗るため、rebase でどちらかの側を採ると**もう一方が黙って消える**。
	// 実際この endpoint には文言の test が無く、develop 側を採るだけで PO 回答 #1 の半分が
	// 失われる状態だった。以後は消えたら落ちる。
	it('403 の文言が「オリジナル活動」と「プリセット取込は無制限」と導線を同時に持つ', async () => {
		mockCheckActivityLimit.mockResolvedValue({
			allowed: false,
			current: FREE_PLAN_QUOTA.maxActivities,
			max: FREE_PLAN_QUOTA.maxActivities,
		});
		const res = await POST(makeEvent('merge', [validActivity]));
		const body = await res.json();

		// 文面の SSOT は labels 側。route が文を組み立てない (#4767 の単一チャネル構造)
		expect(body.error.message).toBe(
			PLAN_GATE_LABELS.activityLimitReachedWithUpgrade(FREE_PLAN_QUOTA.maxActivities),
		);
		// #4693 PO 回答 #1 の中身: 数える対象と、数えない経路の両方を言う
		expect(body.error.message).toContain(ACTIVITY_QUOTA_TERMS.original);
		expect(body.error.message).toContain(ACTIVITY_QUOTA_TERMS.presetImport);
		// 「カスタム活動」は PO が LP 料金表と揃えて「オリジナル活動」に置き換えた語
		expect(body.error.message).not.toContain('カスタム活動');
		// 導線まで 1 文に入る (REST は message 1 本しか顧客に届かない)
		expect(body.error.message).toContain('アップグレード');
		// #4693 (QM 4 巡目 / #4710 と同 class): 数量制限を **機能ゲートの文型で返さない**。
		// 「3 個までは使えるのに『ご利用いただけます』」の自己矛盾を pin で塞ぐ。
		expect(body.error.message).not.toContain('ご利用いただけます');
		// client の分岐条件は変えない (quotaLimitError も 403 / PLAN_LIMIT_EXCEEDED)
		expect(res.status).toBe(403);
		expect(body.error.code).toBe('PLAN_LIMIT_EXCEEDED');
	});

	// #4693 (QM 4 巡目): admin の form action は同じ上限に対して
	// `activityLimitReached` (「N 個までです」) を出す。面ごとに逆のことを言わせない。
	it('admin route と同じ本文を使う (面ごとに違うことを言わない)', async () => {
		mockCheckActivityLimit.mockResolvedValue({
			allowed: false,
			current: FREE_PLAN_QUOTA.maxActivities,
			max: FREE_PLAN_QUOTA.maxActivities,
		});
		const res = await POST(makeEvent('merge', [validActivity]));
		const body = await res.json();

		// REST は導線込み / admin は導線を構造化フィールドで返すぶん本文は素、という差だけ
		expect(body.error.message).toContain(
			PLAN_GATE_LABELS.activityLimitReached(FREE_PLAN_QUOTA.maxActivities),
		);
	});

	it('上限未達 (allowed=true) では従来通り dispatchImport を実行し 200 を返す', async () => {
		mockCheckActivityLimit.mockResolvedValue({ allowed: true, current: 1, max: 3 });
		const res = await POST(makeEvent('merge', [validActivity]));
		expect(res.status).toBe(200);
		expect(mockDispatchImport).toHaveBeenCalledTimes(1);
		const body = await res.json();
		expect(body.imported).toBe(1);
	});

	it('無制限プラン (max=null) では gate を通過し dispatchImport を実行する', async () => {
		mockCheckActivityLimit.mockResolvedValue({ allowed: true, current: 0, max: null });
		const res = await POST(makeEvent('merge', [validActivity]));
		expect(res.status).toBe(200);
		expect(mockDispatchImport).toHaveBeenCalledTimes(1);
	});

	// #4692: 取込先 child を明示注入する (service 側 first-child silent fallback 撤去の対)。
	it('mode=merge は家族全員を childIds として dispatchImport に渡す', async () => {
		mockCheckActivityLimit.mockResolvedValue({ allowed: true, current: 0, max: null });
		await POST(makeEvent('merge', [validActivity]));
		expect(mockDispatchImport).toHaveBeenCalledWith(
			expect.objectContaining({ ctx: expect.objectContaining({ childIds: ['1', '2'] }) }),
		);
	});

	it('子供が 1 人もいない tenant では 400 を返し dispatchImport を呼ばない', async () => {
		mockCheckActivityLimit.mockResolvedValue({ allowed: true, current: 0, max: null });
		mockGetAllChildren.mockResolvedValue([]);
		const res = await POST(makeEvent('merge', [validActivity]));
		expect(res.status).toBe(400);
		expect(mockDispatchImport).not.toHaveBeenCalled();
	});

	it('mode=preview は quota gate 対象外 (件数見積のみ、活動を作らない)', async () => {
		const previewFn = vi.fn().mockResolvedValue({
			total: 1,
			newItems: 1,
			duplicates: 0,
			duplicateNames: [],
			byCategory: {},
		});
		mockRegistryGet.mockReturnValue({
			strategy: { parse: (raw: unknown) => raw, preview: previewFn },
		});
		const res = await POST(makeEvent('preview', [validActivity]));
		expect(res.status).toBe(200);
		expect(mockCheckActivityLimit).not.toHaveBeenCalled();
		expect(mockDispatchImport).not.toHaveBeenCalled();
	});
});
