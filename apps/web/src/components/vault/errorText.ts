import { useI18n } from 'vue-i18n';
import { errorCode } from '@wirevault/client/lib/errors';

/// Turns a failed call or a store error into text: the server's code or the
/// store's error message picks `errors.<code>`, anything else is generic.
/// WC-LIM names the plan's limit and its number, WC-SUS the suspended area.
export function useErrorText() {
	const i18n = useI18n();
	return (e: unknown) => {
		const code = errorCode(e) ?? (e instanceof Error ? e.message : '');
		const details = (
			e as { body?: { details?: Record<string, unknown> } } | null
		)?.body?.details;
		const limit = `wirecloud.limits.${String(details?.limit)}`;
		if (code === 'WC-LIM' && i18n.te(limit))
			return i18n.t('wirecloud.limit', {
				limit: i18n.t(limit),
				max: details?.max,
			});
		const scope = `wirecloud.suspendedWrite.${String(details?.scope)}`;
		if (code === 'WC-SUS' && i18n.te(scope)) return i18n.t(scope);
		return i18n.te(`errors.${code}`)
			? i18n.t(`errors.${code}`)
			: i18n.t('errors.generic');
	};
}
