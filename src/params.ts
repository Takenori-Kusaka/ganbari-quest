import { defineParams } from '@sveltejs/kit/params';
import { LEGACY_UI_MODE_MAP, UI_MODES } from '#lib/domain/validation/age-tier.ts';

const matchUiMode = (param: string) => {
	return UI_MODES.includes(param as (typeof UI_MODES)[number]) || param in LEGACY_UI_MODE_MAP;
};

export const params = defineParams({
	uiMode: (param) => (matchUiMode(param) ? param : undefined),
});
