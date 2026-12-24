import { AppRegistry, LogBox } from 'react-native';
// The polyfills first: the screens load the client's stores, which expect
// crypto.getRandomValues and localStorage.
import './src/lib/polyfills';
import 'expo-router/entry';

// The autofill sheet's own activity (modules/autofill), on the same runtime.
// Required when it opens: an import would load the stores before LogBox
// below ignores their warnings.
AppRegistry.registerComponent(
	'autofill',
	// eslint-disable-next-line @typescript-eslint/no-require-imports, no-undef
	() => require('./src/components/autofill/AutofillRoot').AutofillRoot
);
// The passkey sheet's activity (Android 14+), the same way.
AppRegistry.registerComponent(
	'passkey',
	// eslint-disable-next-line @typescript-eslint/no-require-imports, no-undef
	() => require('./src/components/passkeys/PasskeyRoot').PasskeyRoot
);

// The client's stores import each other (as in the web app); harmless, and
// the dev warnings would cover the screen. Runs before the first screen
// loads the stores. The dev server's socket drops while the browser of the
// connect has the screen; the warning's toast would cover (and block) the
// bottom buttons in dev builds.
LogBox.ignoreLogs([
	'Require cycle: ../../packages/client/',
	'Cannot connect to Expo CLI',
]);
