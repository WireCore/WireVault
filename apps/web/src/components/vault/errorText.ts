import { useI18n } from 'vue-i18n';
import { errorCode } from '../../lib/errors';

/// Turns a failed call or a store error into text: the server's code or the
/// store's error message picks `errors.<code>`, anything else is generic.
export function useErrorText() {
	const i18n = useI18n();
	return (e: unknown) => {
		const code = errorCode(e) ?? (e instanceof Error ? e.message : '');
		return i18n.te(`errors.${code}`)
			? i18n.t(`errors.${code}`)
			: i18n.t('errors.generic');
	};
}
