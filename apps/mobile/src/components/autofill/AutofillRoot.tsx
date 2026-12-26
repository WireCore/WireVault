import { autofill } from '../../../modules/autofill';
import { SheetRoot } from '../sheet/SheetRoot';
import { FillSheet, type SheetProps } from './FillSheet';

/// The root component `autofill` of WirevaultAutofillActivity (index.js),
/// with the service's request as its props: an unlocked vault goes straight
/// to M-Autofill, a locked one unlocks first (M-Entsperren); without a
/// connection there is nothing to fill and the sheet closes.
export function AutofillRoot(props: SheetProps) {
	return (
		<SheetRoot onGone={() => autofill?.cancel()}>
			{() => <FillSheet {...props} />}
		</SheetRoot>
	);
}
