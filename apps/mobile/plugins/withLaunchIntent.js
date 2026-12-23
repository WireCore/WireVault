// A deep link that arrives while React Native is still starting (the web
// app's connect redirect after Android ended the app behind the browser)
// reaches onNewIntent before the React context exists and is dropped
// ("context is not ready"). Kept as the activity's intent, JS reads it as
// the initial URL (src/app/+native-intent.tsx).
const { withMainActivity } = require('expo/config-plugins');

const OVERRIDE = `
  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
  }
`;

module.exports = (config) =>
	withMainActivity(config, (mod) => {
		const source = mod.modResults.contents;
		if (source.includes('setIntent(intent)')) return mod;
		const changed = source.replace(
			/\n {2}override fun getMainComponentName/,
			`${OVERRIDE}\n  override fun getMainComponentName`
		);
		// A changed template must not lose the fix without a word.
		if (changed === source)
			throw new Error(
				'withLaunchIntent: MainActivity has no getMainComponentName'
			);
		mod.modResults.contents = changed;
		return mod;
	});
