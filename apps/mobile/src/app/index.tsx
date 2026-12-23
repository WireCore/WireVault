import { Redirect } from 'expo-router';
import { usePlace } from '../components/Gate';

/// The start: connect, update, unlock or the vault (`lib/route.ts`).
export default function Index() {
	return <Redirect href={usePlace()} />;
}
