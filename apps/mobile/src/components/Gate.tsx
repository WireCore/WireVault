import { useVaultStore } from '@wirevault/client/stores/vault';
import { Redirect, type Href } from 'expo-router';
import type { ReactNode } from 'react';
import { compat } from '../lib/compat';
import { connection } from '../lib/connection';
import { placeFor, type Place } from '../lib/route';
import { useStore } from '../lib/storeBridge';

const selectState = (c: typeof connection) => c.state;
const selectTooOld = (c: typeof compat) => c.tooOld;
const selectReadOnly = (c: typeof compat) => c.readOnly;
const selectStatus = (v: ReturnType<typeof useVaultStore>) => v.status;

/// Where the app belongs now (`lib/route.ts`); renders again when it moves.
export function usePlace(): Place {
	return placeFor({
		connection: useStore(connection, selectState),
		tooOld: useStore(compat, selectTooOld),
		readOnly: useStore(compat, selectReadOnly),
		vault: useStore(useVaultStore(), selectStatus),
	});
}

/// Shows `children` only while the app belongs at `at`; otherwise it goes
/// where it belongs (`to` may pick another screen for that place).
export function Gate({
	at,
	to,
	children,
}: {
	at: Place;
	to?: (place: Place) => Href;
	children: ReactNode;
}) {
	const place = usePlace();
	if (place !== at) return <Redirect href={to?.(place) ?? place} />;
	return children;
}
