// SPIKE (phase 0): throwaway passkey experiment, rebuilt in phase 3
// Isolated world: forwards page messages to the background and back.
export default defineContentScript({
	matches: ['http://localhost/*', 'https://webauthn.io/*'],
	runAt: 'document_start',
	main() {
		window.addEventListener('message', (ev: MessageEvent) => {
			const d = ev.data as
				{ source?: string; id?: number; request?: object } | undefined;
			if (ev.source !== window || d?.source !== 'wirevault-passkey')
				return;
			void browser.runtime
				.sendMessage(d.request)
				.then((response: unknown) => {
					window.postMessage(
						{
							source: 'wirevault-passkey-reply',
							id: d.id,
							response,
						},
						window.location.origin
					);
				});
		});
	},
});
