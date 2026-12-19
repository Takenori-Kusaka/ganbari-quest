import { defineEnvVars } from '@sveltejs/kit/env';

// SvelteKit 3 (#5096): `$app/env/private` から import できる環境変数の宣言。
// 旧 `$env/dynamic/private` は任意の名前を実行時に引けたが、`$app/env/private` はここで宣言した名前だけを export する。
// 値はアプリ起動時に process.env から読まれる (static: false)。
//
// どれも「未設定なら該当機能を黙って止める」任意値として扱ってきたので、schema は undefined を許す。
// 必須化 (未設定で起動を止める) は配布経路 (infra / docker-compose / .env) の整備とセットで行う。
const optional = (value: string | undefined) => value;

export const variables = defineEnvVars({
	DISCORD_ALERT_WEBHOOK_URL: {
		schema: optional,
		description: 'ops / backup 系の Discord アラート送信先 (discord-alert.ts)',
	},
	DISCORD_WEBHOOK_INCIDENT: {
		schema: optional,
		description: 'インシデント通知の Discord 送信先 (discord-alert.ts / discord-notify-service.ts)',
	},
	DISCORD_WEBHOOK_INQUIRY: {
		schema: optional,
		description: '問い合わせ通知の Discord 送信先 (discord-notify-service.ts)',
	},
	FEEDBACK_DISCORD_WEBHOOK_URL: {
		schema: optional,
		description: 'DISCORD_WEBHOOK_INQUIRY 未設定時に使うレガシー送信先 (discord-notify-service.ts)',
	},
	SES_SENDER_EMAIL: { schema: optional, description: 'SES の送信元アドレス (email-service.ts)' },
	SES_CONFIG_SET_NAME: {
		schema: optional,
		description: 'SES の configuration set 名 (email-service.ts)',
	},
	APP_BASE_URL: {
		schema: optional,
		description: 'メール本文に載せるアプリの URL (email-service.ts)',
	},
	SKIP_LOCAL_EMAIL_PREVIEW: {
		schema: optional,
		description:
			"'true' でローカルのメールプレビュー書き出しを止める (email-service.ts、開発時のみ)",
	},
	PRICING_TRIGGER_MIN_PAID_USERS: {
		schema: optional,
		description: '価格見直し通知を出す有料ユーザー数の閾値 (pricing-trigger-service.ts)',
	},
});
