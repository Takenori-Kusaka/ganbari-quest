// tests/unit/services/cognito-direct-auth.test.ts
// Cognito Direct Auth (SignUp, ConfirmSignUp, Authenticate, MFA, ForgotPassword) のユニットテスト
// AWS SDK をモックして各関数のエラーハンドリングを検証する

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// AWS SDK のモック
const mockSend = vi.fn();
vi.mock('@aws-sdk/client-cognito-identity-provider', () => {
	class MockClient {
		send = mockSend;
	}
	class MockInitiateAuthCommand {
		constructor(params: Record<string, unknown>) {
			Object.assign(this, params, { _type: 'InitiateAuth' });
		}
	}
	class MockSignUpCommand {
		constructor(params: Record<string, unknown>) {
			Object.assign(this, params, { _type: 'SignUp' });
		}
	}
	class MockConfirmSignUpCommand {
		constructor(params: Record<string, unknown>) {
			Object.assign(this, params, { _type: 'ConfirmSignUp' });
		}
	}
	class MockRespondToAuthChallengeCommand {
		constructor(params: Record<string, unknown>) {
			Object.assign(this, params, { _type: 'RespondToAuthChallenge' });
		}
	}
	class MockForgotPasswordCommand {
		constructor(params: Record<string, unknown>) {
			Object.assign(this, params, { _type: 'ForgotPassword' });
		}
	}
	class MockConfirmForgotPasswordCommand {
		constructor(params: Record<string, unknown>) {
			Object.assign(this, params, { _type: 'ConfirmForgotPassword' });
		}
	}
	class MockResendConfirmationCodeCommand {
		constructor(params: Record<string, unknown>) {
			Object.assign(this, params, { _type: 'ResendConfirmationCode' });
		}
	}
	return {
		CognitoIdentityProviderClient: MockClient,
		InitiateAuthCommand: MockInitiateAuthCommand,
		SignUpCommand: MockSignUpCommand,
		ConfirmSignUpCommand: MockConfirmSignUpCommand,
		RespondToAuthChallengeCommand: MockRespondToAuthChallengeCommand,
		ForgotPasswordCommand: MockForgotPasswordCommand,
		ConfirmForgotPasswordCommand: MockConfirmForgotPasswordCommand,
		ResendConfirmationCodeCommand: MockResendConfirmationCodeCommand,
	};
});

vi.mock('#lib/server/logger.ts', () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// vi.mock はホイストされるため static import で安全にモジュールを取得できる
// 各関数は呼び出し時に process.env を読むため、beforeEach での env 設定が有効
import {
	authenticateWithCognito,
	confirmForgotPassword,
	confirmSignUp,
	forgotPassword,
	resendConfirmationCode,
	respondToMfaChallenge,
	signUpWithCognito,
} from '../../../src/lib/server/auth/providers/cognito-direct-auth';

beforeEach(() => {
	process.env.COGNITO_CLIENT_ID = 'test-client-id';
	process.env.AWS_REGION = 'us-east-1';
	mockSend.mockReset();
});

afterEach(() => {
	process.env.COGNITO_CLIENT_ID = undefined;
	process.env.AWS_REGION = undefined;
	vi.restoreAllMocks();
});

// ============================================================
// signUpWithCognito
// ============================================================
describe('signUpWithCognito', () => {
	it('正常にサインアップし userConfirmed=false を返す', async () => {
		mockSend.mockResolvedValue({ UserConfirmed: false, UserSub: 'user-123' });

		const result = await signUpWithCognito('test@example.com', 'Password1');

		expect(result).toEqual({ success: true, userConfirmed: false });
	});

	it('auto-verify 時に userConfirmed=true を返す', async () => {
		mockSend.mockResolvedValue({ UserConfirmed: true, UserSub: 'user-123' });

		const result = await signUpWithCognito('test@example.com', 'Password1');

		expect(result).toEqual({ success: true, userConfirmed: true });
	});

	it('UsernameExistsException で適切なエラーメッセージ', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('exists'), { name: 'UsernameExistsException' }),
		);

		const result = await signUpWithCognito('test@example.com', 'Password1');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('既に登録されています');
		}
	});

	it('InvalidPasswordException で適切なエラーメッセージ', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('bad password'), { name: 'InvalidPasswordException' }),
		);

		const result = await signUpWithCognito('test@example.com', 'weak');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('パスワードが要件を満たしていません');
		}
	});

	it('不明なエラーで汎用メッセージ', async () => {
		mockSend.mockRejectedValue(new Error('network error'));

		const result = await signUpWithCognito('test@example.com', 'Password1');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('登録に失敗しました');
		}
	});

	it('COGNITO_CLIENT_ID 未設定でエラー', async () => {
		process.env.COGNITO_CLIENT_ID = '';

		await expect(signUpWithCognito('test@example.com', 'Password1')).rejects.toThrow(
			'COGNITO_CLIENT_ID',
		);
	});
});

// ============================================================
// confirmSignUp
// ============================================================
describe('confirmSignUp', () => {
	it('正常に確認コードを検証する', async () => {
		mockSend.mockResolvedValue({});

		const result = await confirmSignUp('test@example.com', '123456');

		expect(result).toEqual({ success: true });
	});

	it('CodeMismatchException で適切なエラーメッセージ', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('mismatch'), { name: 'CodeMismatchException' }),
		);

		const result = await confirmSignUp('test@example.com', '000000');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('確認コードが正しくありません');
		}
	});

	it('ExpiredCodeException で適切なエラーメッセージ', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('expired'), { name: 'ExpiredCodeException' }),
		);

		const result = await confirmSignUp('test@example.com', '123456');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('有効期限が切れています');
		}
	});
});

// ============================================================
// authenticateWithCognito
// ============================================================
describe('authenticateWithCognito', () => {
	it('正常にログインしトークンを返す', async () => {
		mockSend.mockResolvedValue({
			AuthenticationResult: {
				IdToken: 'id-token-abc',
				AccessToken: 'access-token-abc',
				RefreshToken: 'refresh-token-abc',
			},
		});

		const result = await authenticateWithCognito('test@example.com', 'Password1');

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.idToken).toBe('id-token-abc');
			expect(result.accessToken).toBe('access-token-abc');
		}
	});

	it('MFA チャレンジ時にセッション情報を返す', async () => {
		mockSend.mockResolvedValue({
			ChallengeName: 'SOFTWARE_TOKEN_MFA',
			Session: 'mfa-session-xyz',
		});

		const result = await authenticateWithCognito('test@example.com', 'Password1');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error).toBe('MFA_REQUIRED');
			if (result.error === 'MFA_REQUIRED') {
				expect(result.session).toBe('mfa-session-xyz');
				expect(result.challengeName).toBe('SOFTWARE_TOKEN_MFA');
			}
		}
	});

	it('NotAuthorizedException でエラー', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('bad creds'), { name: 'NotAuthorizedException' }),
		);

		const result = await authenticateWithCognito('test@example.com', 'wrong');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error).toBe('INVALID_CREDENTIALS');
		}
	});

	it('UserNotConfirmedException でエラー', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('not confirmed'), { name: 'UserNotConfirmedException' }),
		);

		const result = await authenticateWithCognito('test@example.com', 'Password1');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error).toBe('NOT_CONFIRMED');
		}
	});

	it('AuthenticationResult が不完全な場合にエラー', async () => {
		mockSend.mockResolvedValue({
			AuthenticationResult: { IdToken: null, AccessToken: null },
		});

		const result = await authenticateWithCognito('test@example.com', 'Password1');

		expect(result.success).toBe(false);
	});
});

// ============================================================
// respondToMfaChallenge
// ============================================================
describe('respondToMfaChallenge', () => {
	it('正常にMFAチャレンジに応答しトークンを返す', async () => {
		mockSend.mockResolvedValue({
			AuthenticationResult: {
				IdToken: 'mfa-id-token',
				AccessToken: 'mfa-access-token',
			},
		});

		const result = await respondToMfaChallenge('session-abc', '123456', 'SOFTWARE_TOKEN_MFA');

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.idToken).toBe('mfa-id-token');
		}
	});

	it('CodeMismatchException で適切なエラー', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('mismatch'), { name: 'CodeMismatchException' }),
		);

		const result = await respondToMfaChallenge('session-abc', '000000', 'SOFTWARE_TOKEN_MFA');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error).toBe('INVALID_CREDENTIALS');
		}
	});

	it('ExpiredCodeException でセッション切れエラー', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('expired'), { name: 'ExpiredCodeException' }),
		);

		const result = await respondToMfaChallenge('old-session', '123456', 'SOFTWARE_TOKEN_MFA');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('期限切れ');
		}
	});
});

// ============================================================
// forgotPassword
// ============================================================
describe('forgotPassword', () => {
	it('正常にパスワードリセットリクエストを送信する', async () => {
		mockSend.mockResolvedValue({});

		const result = await forgotPassword('test@example.com');

		expect(result).toEqual({ success: true });
	});

	it('UserNotFoundException でも成功扱いにする（ユーザー列挙防止）', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('user not found'), { name: 'UserNotFoundException' }),
		);

		const result = await forgotPassword('nonexistent@example.com');

		// セキュリティ: ユーザーが存在しないことを漏らさない
		expect(result).toEqual({ success: true });
	});

	it('LimitExceededException で適切なエラーメッセージ', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('too many requests'), { name: 'LimitExceededException' }),
		);

		const result = await forgotPassword('test@example.com');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('上限に達しました');
		}
	});

	it('不明なエラーで汎用メッセージ', async () => {
		mockSend.mockRejectedValue(new Error('network error'));

		const result = await forgotPassword('test@example.com');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('パスワードリセットに失敗しました');
		}
	});
});

// ============================================================
// confirmForgotPassword
// ============================================================
describe('confirmForgotPassword', () => {
	it('正常にパスワードをリセットする', async () => {
		mockSend.mockResolvedValue({});

		const result = await confirmForgotPassword('test@example.com', '123456', 'NewPassword1');

		expect(result).toEqual({ success: true });
	});

	it('CodeMismatchException で INVALID_CODE エラー', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('code mismatch'), { name: 'CodeMismatchException' }),
		);

		const result = await confirmForgotPassword('test@example.com', '000000', 'NewPassword1');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error).toBe('INVALID_CODE');
			expect(result.message).toContain('確認コードが正しくありません');
		}
	});

	it('UserNotFoundException で CodeMismatchException と同じエラーを返す（ユーザー列挙防止）', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('user not found'), { name: 'UserNotFoundException' }),
		);

		const result = await confirmForgotPassword('nonexistent@example.com', '123456', 'NewPassword1');

		// セキュリティ: CodeMismatchException と区別できないこと
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error).toBe('INVALID_CODE');
			expect(result.message).toContain('確認コードが正しくありません');
		}
	});

	it('InvalidParameterException で CodeMismatchException と同じエラーを返す（ユーザー列挙防止）', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('invalid parameter'), { name: 'InvalidParameterException' }),
		);

		const result = await confirmForgotPassword('test@example.com', '123456', 'NewPassword1');

		// セキュリティ: CodeMismatchException と区別できないこと
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error).toBe('INVALID_CODE');
			expect(result.message).toContain('確認コードが正しくありません');
		}
	});

	it('ExpiredCodeException で適切なエラーメッセージ', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('expired'), { name: 'ExpiredCodeException' }),
		);

		const result = await confirmForgotPassword('test@example.com', '123456', 'NewPassword1');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('有効期限が切れています');
		}
	});

	it('不明なエラーで汎用メッセージ', async () => {
		mockSend.mockRejectedValue(new Error('network error'));

		const result = await confirmForgotPassword('test@example.com', '123456', 'NewPassword1');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('パスワードのリセットに失敗しました');
		}
	});
});

// ============================================================
// resendConfirmationCode
// ============================================================
describe('resendConfirmationCode', () => {
	it('正常に確認コードを再送する', async () => {
		mockSend.mockResolvedValue({});

		const result = await resendConfirmationCode('test@example.com');

		expect(result).toEqual({ success: true });
	});

	it('LimitExceededException で適切なエラーメッセージ', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('too many requests'), { name: 'LimitExceededException' }),
		);

		const result = await resendConfirmationCode('test@example.com');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('上限に達しました');
		}
	});

	it('UserNotFoundException で適切なエラーメッセージ', async () => {
		mockSend.mockRejectedValue(
			Object.assign(new Error('user not found'), { name: 'UserNotFoundException' }),
		);

		const result = await resendConfirmationCode('nonexistent@example.com');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error).toBe('USER_NOT_FOUND');
			expect(result.message).toContain('アカウントが見つかりません');
		}
	});

	it('不明なエラーで汎用メッセージ', async () => {
		mockSend.mockRejectedValue(new Error('network error'));

		const result = await resendConfirmationCode('test@example.com');

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.message).toContain('確認コードの再送に失敗しました');
		}
	});
});
