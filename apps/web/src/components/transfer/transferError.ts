import { useI18n } from 'vue-i18n';
import { errorCode } from '@wirevault/client/lib/errors';
import { ImportBatchError } from '../../lib/transfer';
import { useErrorText } from '@wirevault/ui/errorText';

/// Text for a failed export or import: the core's stable codes (and the row
/// of a format error) first, then the server's codes, else generic.
export function useTransferError() {
	const i18n = useI18n();
	const { t } = i18n;
	const errorText = useErrorText();
	const text = (e: unknown): string => {
		if (e instanceof ImportBatchError)
			return [
				e.batches
					? t('transfer.batchFailed', {
							saved: e.batches,
							total: e.total,
							items: e.items,
						})
					: t('transfer.nothingSaved'),
				e.batches ? t('transfer.duplicates') : '',
				text(e.reason),
			]
				.filter(Boolean)
				.join(' ');
		const code = errorCode(e) ?? (e instanceof Error ? e.message : '');
		const row = (e as { row?: unknown } | null)?.row;
		if (code === 'IMPORT_FORMAT' && typeof row === 'number')
			return t('transfer.errors.IMPORT_FORMAT_ROW', { row });
		return i18n.te(`transfer.errors.${code}`)
			? t(`transfer.errors.${code}`)
			: errorText(e);
	};
	return text;
}
