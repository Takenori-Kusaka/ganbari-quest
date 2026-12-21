// src/lib/server/auth/providers/cognito-oauth.ts
// Cognito OAuth フローヘルパー（Authorization Code Grant）

import { randomBytes } from 'node:crypto';
import type { Cookies } from '@sveltejs/kit';
import { IDENTITY_COOKIE_NAME, REFRESH_COOKIE_NAME } from '#lib/domain/validation/auth.ts';
import { COOKIE_SECURE } from '#lib/server/cookie-config.ts';
import { logger } from '#lib/server/logger.ts';

/** Cognito OAuth 設定（環境変数から取得） */
export interface CognitoOAuthConfig {
	userPoolId: string;
	clientId: string;
	clientSecret: string;
	region: string;
	/** Cognito Hosted UI ドメイン（例: ganbari-quest.auth.us-east-1.amazoncognito.com） */
	domain: string;
	/** コールバック URL（例: https://ganbari-quest.com/auth/callback） */
	callbackUrl: string;
}

const STATE_COOKIE = 'oauth_state';
const NONCE_COOKIE = 'oauth_nonce';

export function getCognitoOAuthConfig(): CognitoOAuthConfig {
	const userPoolId = process.env.COGNITO_USER_POOL_ID;
	const clientId = process.env.COGNITO_CLIENT_ID;
	const clientSecret = process.env.COGNITO_CLIENT_SECRET ?? '';
	const region = process.env.AWS_REGION ?? 'us-east-1';

	if (!userPoolId || !clientId) {
		throw new Error(
			'COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID must be set when AUTH_MODE=cognito',
		);
	}

	const domain = process.env.COGNITO_DOMAIN ?? `ganbari-quest.auth.${region}.amazoncognito.com`;
	const callbackUrl = process.env.COGNITO_CALLBACK_URL ?? 'http://localhost:5173/auth/callback';

	return { userPoolId, clientId, clientSecret, region, domain, callbackUrl };
}

/** Cognito Hosted UI の認可エンドポイント URL を生成 */
export function buildAuthorizeUrl(cookies: Cookies, identityProvider?: string): string {
	const config = getCognitoOAuthConfig();
	const state = randomBytes(32).toString('hex');
	const nonce = randomBytes(16).toString('hex');

	// CSRF 防止用 state を Cookie に保存
	const cookieOpts = {
		path: '/',
		httpOnly: true,
		sameSite: 'lax' as const,
		secure: COOKIE_SECURE,
		maxAge: 600, // 10分
	};
	cookies.set(STATE_COOKIE, state, cookieOpts);
	cookies.set(NONCE_COOKIE, nonce, cookieOpts);

	const params = new URLSearchParams({
		response_type: 'code',
		client_id: config.clientId,
		redirect_uri: config.callbackUrl,
		scope: 'openid email',
		state,
		nonce,
	});

	// 特定の IdP に直接リダイレクト（Hosted UI スキップ）
	if (identityProvider) {
		params.set('identity_provider', identityProvider);
	}

	return `https://${config.domain}/oauth2/authorize?${params.toString()}`;
}

/** Authorization Code → Token 交換 */
export async function exchangeCodeForTokens(
	code: string,
	cookies: Cookies,
): Promise<{ idToken: string; accessToken: string; refreshToken?: string }> {
	const config = getCognitoOAuthConfig();

	// state 検証
	const savedState = cookies.get(STATE_COOKIE);
	if (!savedState) {
		throw new Error('OAuth state cookie not found');
	}

	// state Cookie をクリア
	cookies.delete(STATE_COOKIE, { path: '/' });
	cookies.delete(NONCE_COOKIE, { path: '/' });

	// Token エンドポイントへリクエスト
	const tokenUrl = `https://${config.domain}/oauth2/token`;

	const body = new URLSearchParams({
		grant_type: 'authorization_code',
		code,
		redirect_uri: config.callbackUrl,
		client_id: config.clientId,
	});

	const headers: Record<string, string> = {
		'Content-Type': 'application/x-www-form-urlencoded',
	};

	// Client Secret がある場合は Basic 認証
	if (config.clientSecret) {
		const credentials = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
		headers.Authorization = `Basic ${credentials}`;
	}

	const response = await fetch(tokenUrl, {
		method: 'POST',
		headers,
		body: body.toString(),
	});

	if (!response.ok) {
		const errorBody = await response.text();
		logger.error('[AUTH] Token exchange failed', {
			error: errorBody,
			context: { status: response.status },
		});
		throw new Error(`Token exchange failed: ${response.status}`);
	}

	const data = (await response.json()) as {
		id_token: string;
		access_token: string;
		refresh_token?: string;
	};

	return {
		idToken: data.id_token,
		accessToken: data.access_token,
		refreshToken: data.refresh_token,
	};
}

/** state パラメータを検証する */
export function verifyOAuthState(state: string, cookies: Cookies): boolean {
	const savedState = cookies.get(STATE_COOKIE);
	return savedState === state;
}

/** ID Token を Cookie に設定する */
export function setIdentityCookie(cookies: Cookies, idToken: string): void {
	cookies.set(IDENTITY_COOKIE_NAME, idToken, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: COOKIE_SECURE,
		maxAge: 60 * 60, // 1時間（Cognito ID Token の有効期限に合わせる）
	});
}

/** Refresh Token を Cookie に設定する（maxAge: 30 日） */
export function setRefreshCookie(cookies: Cookies, refreshToken: string): void {
	cookies.set(REFRESH_COOKIE_NAME, refreshToken, {
		path: '/',
		httpOnly: true,
		sameSite: 'strict',
		secure: COOKIE_SECURE,
		maxAge: 60 * 60 * 24 * 30, // 30日（Cognito Refresh Token 有効期限に合わせる）
	});
}

/** Refresh Token Cookie を削除する */
export function clearRefreshCookie(cookies: Cookies): void {
	cookies.delete(REFRESH_COOKIE_NAME, { path: '/' });
}

/**
 * Refresh Token で新しい ID Token を取得するサイレントリフレッシュ
 * 成功時: 新 ID Token を Cookie に設定し { idToken } を返す
 * 失敗時（refresh token 無効/期限切れ）: Cookie を削除し null を返す
 */
export async function refreshCognitoIdToken(cookies: Cookies): Promise<{ idToken: string } | null> {
	const refreshToken = cookies.get(REFRESH_COOKIE_NAME);
	if (!refreshToken) {
		// #3034: refresh cookie 不在で silent refresh を skip する経路を観測可能にする。
		//   このパスは匿名 / refresh cookie 未保存ユーザで高頻度に発火するため debug レベル
		//   (本番デフォルト抑止 = isProduction で MIN_LOG_LEVEL='info'、診断時のみ LOG_LEVEL=debug で可視)
		//   とし、prod ログ noise を避けつつセッション短命化の原因追跡を可能にする。
		//   #3022 (login の refresh cookie 適用漏れ) が 14 日間無症状で検知されなかった
		//   主因が「この skip が無ログ」だったことへの再発防止 (failure は #3026 で warn 済)。
		logger.debug('[AUTH] Silent refresh skipped — refresh cookie absent');
		return null;
	}

	const config = getCognitoOAuthConfig();
	const tokenUrl = `https://${config.domain}/oauth2/token`;

	const body = new URLSearchParams({
		grant_type: 'refresh_token',
		refresh_token: refreshToken,
		client_id: config.clientId,
	});

	const headers: Record<string, string> = {
		'Content-Type': 'application/x-www-form-urlencoded',
	};

	if (config.clientSecret) {
		const credentials = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
		headers.Authorization = `Basic ${credentials}`;
	}

	const response = await fetch(tokenUrl, {
		method: 'POST',
		headers,
		body: body.toString(),
	});

	if (!response.ok) {
		clearRefreshCookie(cookies);
		logger.warn('[AUTH] Refresh token exchange failed', {
			context: { status: response.status },
		});
		return null;
	}

	const data = (await response.json()) as {
		id_token: string;
		access_token: string;
		refresh_token?: string;
	};

	setIdentityCookie(cookies, data.id_token);

	// Cognito がリフレッシュトークンをローテーションした場合は更新する
	if (data.refresh_token) {
		setRefreshCookie(cookies, data.refresh_token);
	}

	return { idToken: data.id_token };
}

/**
 * Cognito Refresh Token を失効させる（ログアウト時に呼び出す）
 * 失敗しても Cookie 削除は続行するため、エラーは warn ログのみ
 */
export async function revokeCognitoRefreshToken(cookies: Cookies): Promise<void> {
	const refreshToken = cookies.get(REFRESH_COOKIE_NAME);
	if (!refreshToken) return;

	const config = getCognitoOAuthConfig();
	const revokeUrl = `https://${config.domain}/oauth2/revoke`;

	const body = new URLSearchParams({ token: refreshToken });
	const headers: Record<string, string> = {
		'Content-Type': 'application/x-www-form-urlencoded',
	};

	if (config.clientSecret) {
		const credentials = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
		headers.Authorization = `Basic ${credentials}`;
	}

	try {
		const response = await fetch(revokeUrl, { method: 'POST', headers, body: body.toString() });
		if (!response.ok) {
			logger.warn('[AUTH] Refresh token revocation failed', {
				context: { status: response.status },
			});
		}
	} catch (e) {
		logger.warn('[AUTH] Refresh token revocation request failed', {
			context: { error: e instanceof Error ? e.message : String(e) },
		});
	}
}

/** Cognito ログアウト URL を生成する */
export function buildLogoutUrl(): string {
	const config = getCognitoOAuthConfig();
	const logoutRedirect = process.env.COGNITO_LOGOUT_URL ?? 'http://localhost:5173/login';

	const params = new URLSearchParams({
		client_id: config.clientId,
		logout_uri: logoutRedirect,
	});

	return `https://${config.domain}/logout?${params.toString()}`;
}
