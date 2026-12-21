// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	// アプリ版数 (vite.config.ts の `define` が埋め込む。読み手は src/lib/version.ts のみ)
	const __APP_VERSION__: string;
	const __APP_VERSION_DATE__: string;

	// #702: E2E hydration marker — +layout.svelte で $effect 内からセットし、
	// Playwright の waitForFunction で Svelte 5 onclick バインド完了を待つ
	interface Window {
		__APP_HYDRATED__?: boolean;
	}

	namespace App {
		interface Error {
			message: string;
			/** ADR-0040 P4: policy gate deny reason (`ensureCan()` から伝搬) */
			reason?: string;
		}
		interface Locals {
			requestId: string;
			authenticated: boolean;
			identity: import('#lib/server/auth/types.ts').Identity | null;
			context: import('#lib/server/auth/types.ts').AuthContext | null;
			// ADR-0048 / #2189 PR-B4: デモ実行モード判定 (env-only)。hooks.server.ts で
			// `AUTH_MODE=anonymous && DATA_SOURCE=demo` から確定 (Multi-Lambda demo Lambda)。
			// `+layout.server.ts` が `data.isDemo` として client に配布する。
			isDemo: boolean;
			/** ADR-0040 P2: リクエストごとの実行モード（hooks.server.ts で解決） */
			runtimeMode: import('#lib/runtime/runtime-mode.ts').RuntimeMode;
		}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
