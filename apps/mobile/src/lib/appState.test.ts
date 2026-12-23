import { beforeEach, expect, it, vi } from 'vitest';

const changes = new Set<(state: string) => void>();
vi.mock('react-native', () => ({
	AppState: {
		addEventListener: (_: 'change', listener: (state: string) => void) => {
			changes.add(listener);
			return { remove: () => changes.delete(listener) };
		},
	},
}));

const { activityProps, appStateSource, reportActivity } =
	await import('./appState');
const emit = (state: string) => changes.forEach((l) => l(state));

beforeEach(() => changes.clear());

it('passes the app going to the background and coming back', () => {
	const seen: string[] = [];
	const stop = appStateSource.onState((s) => seen.push(s));
	emit('background');
	// iOS: the app switcher or a system sheet; not yet in the background.
	emit('inactive');
	emit('active');
	expect(seen).toEqual(['background', 'active']);
	stop();
	emit('background');
	expect(seen).toHaveLength(2);
	expect(changes.size).toBe(0);
});

it('passes touches as activity until unsubscribed', () => {
	const listener = vi.fn();
	const stop = appStateSource.onActivity(listener);
	reportActivity();
	expect(listener).toHaveBeenCalledTimes(1);
	stop();
	reportActivity();
	expect(listener).toHaveBeenCalledTimes(1);
});

it('counts typing as activity, not only touches', () => {
	const listener = vi.fn();
	const stop = appStateSource.onActivity(listener);
	const props = activityProps as { onTouchStart(): void; onChange(): void };
	props.onTouchStart();
	props.onChange();
	expect(listener).toHaveBeenCalledTimes(2);
	stop();
});
