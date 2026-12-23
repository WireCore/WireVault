// Metro: Expo's monorepo defaults and Uniwind with the WireLayer themes.
const { getDefaultConfig } = require('expo/metro-config');
const { withUniwindConfig } = require('uniwind/metro');
const { nativeExtraThemes } = require('@wirecore/wirelayer-tokens');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const config = getDefaultConfig(__dirname);
// Two transform workers: the container has 4 GiB (one per core reached it).
config.maxWorkers = 2;
// Only what the bundle reads, not the whole repository: target/ holds
// gigabytes of Rust builds that Metro would otherwise crawl.
config.watchFolders = [
	path.join(root, 'node_modules'),
	path.join(root, 'packages/client'),
	path.join(root, 'packages/ui'),
];
// Development bundles without lazy parts: loading one later (the client's
// `import()` of zxcvbn for the security report) reloaded the app on the
// emulator. A release bundle has none anyway.
const rewrite = config.server.rewriteRequestUrl ?? ((url) => url);
config.server.rewriteRequestUrl = (url) =>
	rewrite(url).replace('lazy=true', 'lazy=false');

module.exports = withUniwindConfig(config, {
	cssEntryFile: './global.css',
	dtsFile: './uniwind-types.d.ts',
	extraThemes: nativeExtraThemes(),
});
