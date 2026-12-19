// tests/unit/tutorial/page-guide-active-element-4922.test.ts
// #4922: ページガイドを進めると前の step の `.driver-active-element` クラスが外れず、
// 複数の要素が同時に光ったままになる回帰の固定テスト。
//
// 本番実測 (/admin/subscription 3/6 で 3 要素、/admin/status で 8 step 中最大 7 要素) を
// 「複数要素に同時に `.driver-active-element` が付いている」状態として再現する。driver.js の
// 内部状態 (`__activeElement`) は highlight アニメーション (既定 400ms) 完了時にのみ更新される
// ため、400ms 以内に次の step へ進む (通常のクリック速度で普通に起こる) と直前対象のクラス
// 除去が永久にスキップされる。実 driver.js を使い、gap 0ms (完全同期連打、最も過酷な race) でも
// `clearStaleActiveElementClasses` を `onHighlightStarted` に配線すれば
// 常に `.driver-active-element` が 1 件に保たれることを検証する。
//
// 上の内部状態の説明は driver.js 1.8.0 までのもの。1.9.0 は遷移のたびに全 active element を
// 掃除するようになり、配線なしでも残留しない (下の「fix 配線なしでも」2 件がそれを固定する)。

import { driver } from 'driver.js';
import { afterEach, describe, expect, it } from 'vitest';
import { clearStaleActiveElementClasses } from '#lib/ui/tutorial/page-guide-active-element.ts';

/** テスト対象要素に非 0 の bounding box を持たせる (jsdom は既定で全要素 0×0 を返すため)。 */
function stubVisibleRect(el: HTMLElement): void {
	el.getBoundingClientRect = () =>
		({
			x: 0,
			y: 0,
			width: 100,
			height: 50,
			top: 0,
			left: 0,
			right: 100,
			bottom: 50,
			toJSON: () => ({}),
		}) as DOMRect;
}

describe('clearStaleActiveElementClasses (#4922)', () => {
	let driverInstance: ReturnType<typeof driver> | null = null;

	afterEach(() => {
		driverInstance?.destroy();
		driverInstance = null;
		document.body.innerHTML = '';
	});

	/** PageGuideOverlay.svelte の startDriver 設定を最小再現する (onHighlightStarted 配線が要点)。 */
	function buildDriver(ids: string[], opts: { withFix: boolean }) {
		return driver({
			animate: true,
			smoothScroll: false,
			allowClose: true,
			overlayClickBehavior: () => {},
			stagePadding: 8,
			stageRadius: 12,
			overlayColor: 'rgb(0, 0, 0)',
			overlayOpacity: 0.6,
			disableActiveInteraction: false,
			allowKeyboardControl: true,
			steps: ids.map((id) => ({
				element: () => document.getElementById(id) as Element,
				popover: { title: id },
			})),
			...(opts.withFix
				? {
						onHighlightStarted: (element) => {
							clearStaleActiveElementClasses(
								element ?? document.getElementById('driver-dummy-element'),
							);
						},
					}
				: {}),
		});
	}

	function activeElementIds(): string[] {
		return [...document.querySelectorAll('.driver-active-element')].map((el) => el.id);
	}

	it('gap 0ms (完全同期連打) でも fix 配線ありなら常に active element が 1 件', () => {
		document.body.innerHTML = '<div id="a"></div><div id="b"></div><div id="c"></div>';
		for (const id of ['a', 'b', 'c']) stubVisibleRect(document.getElementById(id) as HTMLElement);

		driverInstance = buildDriver(['a', 'b', 'c'], { withFix: true });
		driverInstance.drive(0);
		expect(activeElementIds(), 'step1 直後').toEqual(['a']);

		// 400ms の highlight アニメーション完了を待たず、同一 tick で step を連打する (最悪ケース)。
		driverInstance.moveNext();
		expect(activeElementIds(), 'step1→2 を同期連打した直後 (fix なしなら a が残留する)').toEqual([
			'b',
		]);

		driverInstance.moveNext();
		expect(activeElementIds(), 'step2→3 を同期連打した直後 (fix なしなら a, b が残留する)').toEqual(
			['c'],
		);
	});

	// 【driver.js 1.9.0 で上流が残留を直した】
	// 1.8.0 までは「直前の対象」(`__activeElement`、アニメーション完了時にしか更新されない) からだけ
	// class を外していたため、400ms 以内に進めると前 step の class が残った。以前はこの 2 件で
	// 「fix 配線なしだと a, b, c が同時に光る」ことを回帰の再現として固定していた。
	// 1.9.0 は transferHighlight が `document.querySelectorAll('.driver-active-element')` を
	// 毎回無条件に掃除する (driver.js 本体の commit 2a30339 "Restore aria attributes after a highlight")
	// ので、再現は成立しない。守りたいのは「複数要素が同時に光らない」ことなので、
	// 配線なしでも常に 1 件であることを固定する。driver.js が元の実装に戻ればここが落ちる。
	it('fix 配線なしでも (driver.js 1.9.0 以降) 同期連打で前 step の class が残留しない', () => {
		document.body.innerHTML = '<div id="a"></div><div id="b"></div><div id="c"></div>';
		for (const id of ['a', 'b', 'c']) stubVisibleRect(document.getElementById(id) as HTMLElement);

		driverInstance = buildDriver(['a', 'b', 'c'], { withFix: false });
		driverInstance.drive(0);
		expect(activeElementIds()).toEqual(['a']);

		driverInstance.moveNext();
		expect(activeElementIds(), 'step1→2 を同期連打した直後').toEqual(['b']);

		driverInstance.moveNext();
		// 本番実測 (/admin/subscription 3/6 で 3 要素、/admin/status で最大 7 要素) と同じ操作で、
		// 光っているのは今の対象だけ。
		expect(activeElementIds(), 'step2→3 を同期連打した直後').toEqual(['c']);
	});

	it('段階的にクリック間隔を空けても (400ms 未満) fix 配線なしで残留が蓄積しない', async () => {
		document.body.innerHTML =
			'<div id="a"></div><div id="b"></div><div id="c"></div><div id="d"></div>';
		for (const id of ['a', 'b', 'c', 'd']) {
			stubVisibleRect(document.getElementById(id) as HTMLElement);
		}

		driverInstance = buildDriver(['a', 'b', 'c', 'd'], { withFix: false });
		driverInstance.drive(0);

		const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		// 100ms 間隔 (400ms の highlight アニメーションより短い、現実的な素早いクリック速度) で連打。
		await sleep(100);
		driverInstance.moveNext();
		expect(activeElementIds()).toEqual(['b']);
		await sleep(100);
		driverInstance.moveNext();
		expect(activeElementIds()).toEqual(['c']);
		await sleep(100);
		driverInstance.moveNext();
		expect(activeElementIds()).toEqual(['d']);
		await sleep(100);

		// step を進めても枠線付きの要素が増えない (#4922 本文の実測は「進めるほど増える」だった)。
		expect(activeElementIds(), '4 step 進めた後も d だけ').toEqual(['d']);
	});

	it('段階的にクリック間隔を空けても fix ありなら常に active element が 1 件のまま', async () => {
		document.body.innerHTML =
			'<div id="a"></div><div id="b"></div><div id="c"></div><div id="d"></div>';
		for (const id of ['a', 'b', 'c', 'd']) {
			stubVisibleRect(document.getElementById(id) as HTMLElement);
		}

		driverInstance = buildDriver(['a', 'b', 'c', 'd'], { withFix: true });
		driverInstance.drive(0);

		const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		await sleep(100);
		driverInstance.moveNext();
		expect(activeElementIds()).toEqual(['b']);
		await sleep(100);
		driverInstance.moveNext();
		expect(activeElementIds()).toEqual(['c']);
		await sleep(100);
		driverInstance.moveNext();
		expect(activeElementIds()).toEqual(['d']);
	});

	it('中央 modal (selector 省略) step へ遷移すると前 step の class も除去される', () => {
		document.body.innerHTML = '<div id="a"></div>';
		stubVisibleRect(document.getElementById('a') as HTMLElement);

		driverInstance = driver({
			animate: true,
			steps: [
				{ element: () => document.getElementById('a') as Element, popover: { title: 'a' } },
				// selector 省略 step (概要 modal 相当) — driver.js が #driver-dummy-element を挿入する
				{ popover: { title: 'center' } },
			],
			onHighlightStarted: (element) => {
				clearStaleActiveElementClasses(element ?? document.getElementById('driver-dummy-element'));
			},
		});
		driverInstance.drive(0);
		expect(activeElementIds()).toEqual(['a']);

		driverInstance.moveNext();
		// dummy element (id=driver-dummy-element) だけが active。'a' は残らない。
		expect(activeElementIds()).toEqual(['driver-dummy-element']);
	});

	/**
	 * #4922 実機検証で判明した gap: 「概要」step (selector 省略 = dummy) から始まるガイドで
	 * dummy → 実要素 → 実要素と進むと、dummy 自身の残留クラスが除去されないまま残っていた
	 * (`onHighlightStarted` が dummy 対象時に `undefined` を渡すため、呼び出し側が `null` に
	 * フォールバックすると dummy を「現在の対象」として比較できず、`el.id==='driver-dummy-element'`
	 * を無条件スキップする実装だと dummy から離れた後も除去できない)。
	 * 呼び出し側で `element ?? document.getElementById('driver-dummy-element')` に解決する
	 * ことで、この gap が閉じることを固定する (実機 SS: /admin/subscription で
	 * `.driver-active-element` count が dummy 込みで 2 のまま残っていた実測を再現)。
	 */
	it('dummy (概要 step) → 実要素 → 実要素と進むと dummy の残留クラスも除去される', () => {
		document.body.innerHTML = '<div id="a"></div><div id="b"></div>';
		for (const id of ['a', 'b']) stubVisibleRect(document.getElementById(id) as HTMLElement);

		driverInstance = driver({
			animate: true,
			steps: [
				// step0: 概要 (selector 省略 = dummy が対象になる)
				{ popover: { title: 'overview' } },
				{ element: () => document.getElementById('a') as Element, popover: { title: 'a' } },
				{ element: () => document.getElementById('b') as Element, popover: { title: 'b' } },
			],
			onHighlightStarted: (element) => {
				clearStaleActiveElementClasses(element ?? document.getElementById('driver-dummy-element'));
			},
		});
		driverInstance.drive(0);
		expect(activeElementIds(), 'step0 (概要) 直後は dummy のみ').toEqual(['driver-dummy-element']);

		driverInstance.moveNext(); // dummy → a
		expect(activeElementIds(), 'dummy → a: dummy の残留クラスが除去され a のみ').toEqual(['a']);

		driverInstance.moveNext(); // a → b
		expect(activeElementIds(), 'a → b: a も dummy も残らず b のみ').toEqual(['b']);

		// document 全体で見ても dummy を含め非表示要素に残留クラスが無いことを再確認する
		// (実機では 0×0 で不可視のため見た目には出ないが、count には残る実害があった)。
		expect(document.querySelectorAll('.driver-active-element')).toHaveLength(1);
	});
});

// #4949: #4922 の後始末が「やりすぎ」だった 2 点の回帰固定。
//   (1) parent 系クラスまで先回りで外し、driver.js の scrollIntoView 順序を壊していた
//       (統合 PR #4946 の e2e で spotlight が viewport からはみ出して決定的に fail)
//   (2) ARIA を値を見ずに removeAttribute し、Ark UI Menu トリガー自身の ARIA まで剥がしていた
describe('clearStaleActiveElementClasses の非破壊性 (#4949)', () => {
	afterEach(() => {
		document.body.innerHTML = '';
	});

	it('parent 系クラスは外さない (driver.js が scrollIntoView の後に自分で外す順序を壊さない)', () => {
		document.body.innerHTML = `
			<div id="scroller" class="driver-active-element-parent driver-active-element-parent-no-scroll">
				<div id="prev" class="driver-active-element"></div>
			</div>
			<div id="next"></div>`;
		const next = document.getElementById('next') as HTMLElement;

		clearStaleActiveElementClasses(next);

		const scroller = document.getElementById('scroller') as HTMLElement;
		expect(scroller.classList.contains('driver-active-element-parent')).toBe(true);
		expect(scroller.classList.contains('driver-active-element-parent-no-scroll')).toBe(true);
		// 本来の責務 (.driver-active-element の除去) は効いている
		expect(document.querySelectorAll('.driver-active-element')).toHaveLength(0);
	});

	it('driver.js が付けた ARIA だけを外し、対象自身の ARIA (Ark UI Menu トリガー) は残す', () => {
		document.body.innerHTML = `
			<button id="driver-owned" class="driver-active-element"
				aria-haspopup="dialog" aria-expanded="true" aria-controls="driver-popover-content"></button>
			<button id="menu-trigger" class="driver-active-element"
				aria-haspopup="menu" aria-expanded="false" aria-controls="menu-1"></button>
			<div id="next"></div>`;

		clearStaleActiveElementClasses(document.getElementById('next'));

		const driverOwned = document.getElementById('driver-owned') as HTMLElement;
		expect(driverOwned.hasAttribute('aria-haspopup')).toBe(false);
		expect(driverOwned.hasAttribute('aria-expanded')).toBe(false);
		expect(driverOwned.hasAttribute('aria-controls')).toBe(false);

		// Ark UI (zag-js) が付けた値は残る — 剥がすと WCAG 4.1.2 違反になる
		const trigger = document.getElementById('menu-trigger') as HTMLElement;
		expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
		expect(trigger.getAttribute('aria-expanded')).toBe('false');
		expect(trigger.getAttribute('aria-controls')).toBe('menu-1');
	});
});
