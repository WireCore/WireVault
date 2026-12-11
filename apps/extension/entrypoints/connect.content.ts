import { relayConnect } from '@@/utils/connect';

// Registered at runtime for the server's host while a connect is pending
// (`utils/session.ts`), never from the manifest.
export default defineContentScript({
	registration: 'runtime',
	runAt: 'document_start',
	main() {
		window.addEventListener('message', (event: MessageEvent) =>
			relayConnect(event, (message) =>
				browser.runtime
					.sendMessage(message)
					.then(
						(reply: { ok?: boolean } | undefined) =>
							reply?.ok === true
					)
					.catch(() => false)
			)
		);
	},
});
