import { createRequire } from 'node:module';

// jsdom marks every event a script dispatches as untrusted, as browsers do
// (dispatchEvent resets the flag); its own events (the user's in a browser)
// are trusted. Tests that need the user's input dispatch on jsdom's side,
// where the event then goes the real way through the page (capture on
// `window` first).
type Impl = {
	isTrusted: boolean;
	_dispatch: (event: Impl) => boolean;
};
const { implForWrapper } = createRequire(import.meta.url)(
	'jsdom/lib/generated/idl/utils.js'
) as { implForWrapper: (wrapper: object) => Impl };

export function dispatchTrusted(target: EventTarget, event: Event) {
	const impl = implForWrapper(event);
	impl.isTrusted = true;
	return implForWrapper(target)._dispatch(impl);
}
