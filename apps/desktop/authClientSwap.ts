import type { Plugin } from 'vite';

/// Vite's ids use `/`, Node's paths on Windows `\`.
export const samePath = (a: string, b: string) =>
	a.replace(/\\/g, '/') === b.replace(/\\/g, '/');

/// The web pages' cookie client (better-auth, `web`) becomes the app's
/// refusing one (`own`, src/authClient.ts). A build in which no page's
/// import was swapped fails: better-auth throws on the WebView's origin.
export function authClientSwap(web: string, own: string): Plugin {
	let swapped = false;
	return {
		name: 'desktop-auth-client',
		enforce: 'pre',
		async resolveId(source, importer, options) {
			if (!source.endsWith('/authClient')) return null;
			const found = await this.resolve(source, importer, {
				...options,
				skipSelf: true,
			});
			if (!found || !samePath(found.id, web)) return null;
			swapped = true;
			return own;
		},
		generateBundle() {
			if (!swapped)
				this.error(
					`the web app's authClient (${web}) was not replaced`
				);
		},
	};
}
