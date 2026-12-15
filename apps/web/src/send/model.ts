import { SEALED_BLOCK } from '@wirevault/client/lib/attachmentApi';
import { errorCode } from '@wirevault/client/lib/errors';
import { t } from './i18n';

/// The plaintext bytes of a sealed stream of `size` bytes: 40 per block.
export const plainSize = (size: number) =>
	Math.max(0, size - Math.max(1, Math.ceil(size / SEALED_BLOCK)) * 40);

/// The text for a failed public call: one neutral text for every SN-GONE
/// (unknown, expired, used up, deleted, wrong password), never a detail of
/// the server or the key.
export function publicError(e: unknown) {
	const code = errorCode(e);
	if (code === 'SN-GONE') return t('gone');
	if (code === 'RL') return t('rateLimited');
	if (code === 'SN-QUOTA') return t('quota');
	if (!code && (e as Error | null)?.message === 'DECRYPT_FAILED')
		return t('damaged');
	return t('failed');
}
