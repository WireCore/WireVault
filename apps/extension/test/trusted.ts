// A script's `dispatchEvent` makes an untrusted event (`isTrusted` is false,
// unforgeable), as in a browser; the user's input is trusted. Tests that need
// the user's input dispatch through `dispatchTrusted`: every listener, while
// it runs, sees the event through a view that reads `isTrusted` as true.
// Listeners are wrapped as they are added (public `addEventListener` only),
// so import this file before the code under test adds its listeners.
let trusted = false;
type Listener = EventListenerOrEventListenerObject;
const wrappers = new WeakMap<object, EventListener>();

const asTrusted = (event: Event) =>
	new Proxy(event, {
		get(target, key) {
			if (key === 'isTrusted') return true;
			const value = Reflect.get(target, key, target);
			return typeof value === 'function'
				? (value as () => unknown).bind(target)
				: value;
		},
	});

// One wrapper per listener, as a browser keeps one registration per listener.
// Limits: `trusted` is shared, so a listener that resumes after an `await`
// sees its event untrusted again, and nested dispatches share the flag.
function patch(host: EventTarget) {
	// Called with the caller's `this` below, never detached.
	// eslint-disable-next-line @typescript-eslint/unbound-method
	const { addEventListener, removeEventListener } = host;
	host.addEventListener = function (type, listener, options) {
		if (!listener)
			return addEventListener.call(this, type, listener, options);
		let wrapped = wrappers.get(listener);
		if (!wrapped) {
			wrapped = (event) => {
				const seen = trusted ? asTrusted(event) : event;
				return typeof listener === 'function'
					? listener.call(event.currentTarget, seen)
					: listener.handleEvent(seen);
			};
			wrappers.set(listener, wrapped);
		}
		return addEventListener.call(this, type, wrapped, options);
	};
	host.removeEventListener = function (
		type,
		listener: Listener | null,
		options
	) {
		const wrapped = listener && wrappers.get(listener);
		return removeEventListener.call(
			this,
			type,
			wrapped ?? listener,
			options
		);
	};
}
patch(EventTarget.prototype);
// jsdom's window carries its own copies of the two methods.
if (Object.hasOwn(window, 'addEventListener')) patch(window);

export function dispatchTrusted(target: EventTarget, event: Event) {
	trusted = true;
	try {
		return target.dispatchEvent(event);
	} finally {
		trusted = false;
	}
}
