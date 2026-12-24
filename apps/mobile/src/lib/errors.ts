import { unreachable } from '@wirevault/client/lib/offlineCache';
import { t } from '../i18n';

/// What the Send, sharing, emergency and org screens say about a failure:
/// the server not reachable, or that something went wrong.
export const errorMessage = (e: unknown) =>
	unreachable(e) ? t('error.offline') : t('edit.error');
