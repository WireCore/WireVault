/// At most one running task per key: a call while one runs gets that one's
/// promise instead of starting another.
export function singleFlight() {
	const running = new Map<string, Promise<unknown>>();
	return (key: string, task: () => Promise<unknown>) => {
		let current = running.get(key);
		if (!current) {
			current = task().finally(() => running.delete(key));
			running.set(key, current);
		}
		return current;
	};
}
