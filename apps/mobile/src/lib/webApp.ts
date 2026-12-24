import * as WebBrowser from 'expo-web-browser';
import { connection } from './connection';

/// What the boards do not show (org administration, inviting, the
/// emergency steps beyond the request): the connected server's web app in
/// the browser, at `path`.
export function openWebApp(path: string) {
	if (connection.server)
		void WebBrowser.openBrowserAsync(`${connection.server}${path}`).catch(
			() => {}
		);
}
