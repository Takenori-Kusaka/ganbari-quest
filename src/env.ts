import { defineEnvVars } from '@sveltejs/kit/env';

// @migration-task Review dynamic environment variables. They accept missing values (`undefined`), add stricter validation where a value is required.
export const variables = defineEnvVars({
	env: { schema: (input) => input },
	DISCORD_ALERT_WEBHOOK_URL: { schema: (input) => input },
	DISCORD_WEBHOOK_INCIDENT: { schema: (input) => input },
	SES_SENDER_EMAIL: { schema: (input) => input },
	SES_CONFIG_SET_NAME: { schema: (input) => input },
	APP_BASE_URL: { schema: (input) => input },
	PRICING_TRIGGER_MIN_PAID_USERS: { schema: (input) => input },
});
