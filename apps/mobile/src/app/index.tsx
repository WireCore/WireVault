import { Redirect } from 'expo-router';

/// Not connected yet: Task 6 decides between connecting and unlocking.
export default function Index() {
	return <Redirect href="/connect" />;
}
