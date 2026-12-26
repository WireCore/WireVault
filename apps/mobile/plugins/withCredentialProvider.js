// The iOS credential provider (AutoFill for passwords and passkeys; written
// without a Mac, never built: docs/mobile.md, "iOS"). Adds
// - the App Group `group.<bundle id>` to the app; app and extension use it as
//   their shared Keychain access group (no team id in the code), and the
//   AutoFill credential provider entitlement (the identity store),
// - the app extension target `WireVaultCredentials` (`<bundle id>.credentials`,
//   iOS 17) with the Swift sources of modules/autofill/ios-extension, linked
//   against the Rust core's xcframework and its Swift bindings
//   (scripts/mobile/build-native.sh ios), embedded in the app,
// - the public suffix list of the app's tldts as the extension's resource, so
//   both sides find the same registrable domain,
// - the extension's Face ID text per language of the app's `locales`
//   (`<lang>.lproj/InfoPlist.strings`; Expo writes the app's own).
// The team id comes from `ios.appleTeamId` or WIREVAULT_APPLE_TEAM_ID.
/* eslint-disable security/detect-object-injection, security/detect-non-literal-fs-filename -- keys of the Xcode project and fixed lists, paths from Expo's prebuild */
const fs = require('fs');
const path = require('path');
const { env } = require('process');
const {
	withDangerousMod,
	withEntitlementsPlist,
	withXcodeProject,
} = require('expo/config-plugins');

const TARGET = 'WireVaultCredentials';
const SOURCES = 'modules/autofill/ios-extension';
const SWIFT = [
	'CredentialProviderViewController.swift',
	'CredentialSheet.swift',
	'Core.swift',
	'Rules.swift',
	'Vault.swift',
];
const SUFFIXES = 'public_suffixes.txt';
// Under a folder of their own: the app's `<lang>.lproj/InfoPlist.strings`
// (Expo's locales) have the same relative path, and the xcode package finds
// files by path.
const STRINGS = (lang) => `Localized/${lang}.lproj/InfoPlist.strings`;
const FACE_ID = 'NSFaceIDUsageDescription';
const INFO = `${TARGET}-Info.plist`;
const ENTITLEMENTS = `${TARGET}.entitlements`;
// From ios/WireVaultCredentials (the group's folder) to the Rust core's build.
const CORE = '../../modules/core/ios';
const BINDINGS = `${CORE}/swift/wirevault_core_native.swift`;
const FRAMEWORK = `${CORE}/wirevault_core_native.xcframework`;
// Passkeys in a credential provider need iOS 17.
const DEPLOYMENT_TARGET = '17.0';
const GROUPS = 'com.apple.security.application-groups';
const PROVIDER =
	'com.apple.developer.authentication-services.autofill-credential-provider';

const groupOf = (bundleId) => `group.${bundleId}`;

/// The app's entitlements with the App Group and the provider entitlement.
function appEntitlements(entitlements, bundleId) {
	const groups = entitlements[GROUPS] ?? [];
	return {
		...entitlements,
		[GROUPS]: [...new Set([...groups, groupOf(bundleId)])],
		[PROVIDER]: true,
	};
}

/// The rules of tldts' public suffix trie as lines of the list's format
/// (`*.ck`, `!www.ck`), private suffixes included: the trie's internal
/// arrays, guarded by the test against tldts' own answers.
function publicSuffixes() {
	const trie = require('tldts/dist/cjs/src/data/trie.js');
	const offsets = [];
	for (let edge = 0, offset = 0; edge < trie.edgeLength.length; edge++) {
		offsets.push(offset);
		offset += trie.edgeLength[edge];
	}
	const lines = [];
	const walk = (node, suffix, prefix) => {
		for (let e = trie.edgeStart[node]; e < trie.edgeStart[node + 1]; e++) {
			const label = trie.labelText.slice(
				offsets[e],
				offsets[e] + trie.edgeLength[e]
			);
			const rule = suffix ? `${label}.${suffix}` : label;
			const child = trie.edgeChild[e];
			if (trie.nodeFlags[child] !== 0) lines.push(prefix + rule);
			walk(child, rule, prefix);
		}
	};
	walk(trie.rulesRoot, '', '');
	walk(trie.exceptionsRoot, '', '!');
	return lines.sort();
}

const quoted = (value) =>
	/^[A-Za-z0-9_.]+$/.test(value) ? value : `"${value}"`;

/// The extension's build settings (both configurations).
function extensionSettings({ bundleId, version, build, teamId }) {
	return {
		APPLICATION_EXTENSION_API_ONLY: 'YES',
		CLANG_ENABLE_MODULES: 'YES',
		CODE_SIGN_ENTITLEMENTS: `${TARGET}/${ENTITLEMENTS}`,
		CODE_SIGN_STYLE: 'Automatic',
		CURRENT_PROJECT_VERSION: build,
		...(teamId ? { DEVELOPMENT_TEAM: teamId } : {}),
		GENERATE_INFOPLIST_FILE: 'NO',
		INFOPLIST_FILE: `${TARGET}/${INFO}`,
		IPHONEOS_DEPLOYMENT_TARGET: DEPLOYMENT_TARGET,
		// The core's framework lives in the app's Frameworks (CocoaPods embeds
		// it there), two levels up from the extension's binary.
		LD_RUNPATH_SEARCH_PATHS:
			'$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks',
		MARKETING_VERSION: version,
		PRODUCT_BUNDLE_IDENTIFIER: `${bundleId}.credentials`,
		PRODUCT_NAME: TARGET,
		SKIP_INSTALL: 'YES',
		SWIFT_INCLUDE_PATHS: '$(SRCROOT)/../modules/core/ios/swift',
		SWIFT_VERSION: '5.0',
		TARGETED_DEVICE_FAMILY: '1,2',
		// Read by the Info.plist and the entitlements of the extension.
		WIREVAULT_APP_GROUP: groupOf(bundleId),
	};
}

const FILE_TYPES = {
	'.xcframework': 'wrapper.xcframework',
	'.txt': 'text',
	'.entitlements': 'text.plist.entitlements',
	'.strings': 'text.plist.strings',
};

/// Adds the extension target to the Xcode project (once): its group, the
/// sources (with the core's Swift bindings), the suffix list, the
/// xcframework to link (the app embeds it through CocoaPods), the settings,
/// and the app's "Copy Files" phase into PlugIns with the dependency.
function addExtensionTarget(project, options) {
	const targets = Object.values(project.pbxNativeTargetSection());
	if (targets.some((t) => t.name?.replace(/"/g, '') === TARGET))
		return project;
	// Without these sections the xcode package drops the app's dependency
	// on the extension (Expo's template has neither).
	const objects = project.hash.project.objects;
	objects.PBXTargetDependency ??= {};
	objects.PBXContainerItemProxy ??= {};
	const target = project.addTarget(
		TARGET,
		'app_extension',
		TARGET,
		`${options.bundleId}.credentials`
	);
	// The xcode package names the product without its extension.
	const product =
		project.pbxFileReferenceSection()[
			target.pbxNativeTarget.productReference
		];
	product.name = product.path = `"${TARGET}.appex"`;
	const strings = (options.languages ?? []).map(STRINGS);
	const files = [
		...SWIFT,
		BINDINGS,
		SUFFIXES,
		...strings,
		FRAMEWORK,
		INFO,
		ENTITLEMENTS,
	];
	const group = project.addPbxGroup(files, TARGET, TARGET);
	const main = project.getFirstProject().firstProject.mainGroup;
	project.addToPbxGroup(group.uuid, main);
	for (const reference of Object.values(project.pbxFileReferenceSection())) {
		if (typeof reference !== 'object') continue;
		// The xcode package writes unset fields of new references as `undefined`.
		for (const [key, value] of Object.entries(reference))
			if (value === undefined) delete reference[key];
		const file = String(reference.path ?? '').replace(/"/g, '');
		const type = FILE_TYPES[path.extname(file)];
		if (type && files.includes(file)) reference.lastKnownFileType = type;
	}
	project.addBuildPhase(
		[...SWIFT, BINDINGS],
		'PBXSourcesBuildPhase',
		'Sources',
		target.uuid
	);
	project.addBuildPhase(
		[SUFFIXES, ...strings],
		'PBXResourcesBuildPhase',
		'Resources',
		target.uuid
	);
	project.addBuildPhase(
		[FRAMEWORK],
		'PBXFrameworksBuildPhase',
		'Frameworks',
		target.uuid
	);
	const lists = project.pbxXCConfigurationList();
	const configurations = project.pbxXCBuildConfigurationSection();
	const settings = extensionSettings(options);
	for (const { value } of lists[target.pbxNativeTarget.buildConfigurationList]
		.buildConfigurations) {
		const buildSettings = configurations[value].buildSettings;
		for (const [key, setting] of Object.entries(settings))
			buildSettings[key] = quoted(setting);
	}
	return project;
}

const literal = (value) =>
	value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

/// The extension's InfoPlist.strings per language: the Face ID text of the
/// app's locale file (`locales` in app.json, its `ios` part).
function extensionStrings(projectRoot, locales = {}) {
	return Object.fromEntries(
		Object.entries(locales).map(([lang, file]) => {
			const texts =
				typeof file === 'string'
					? JSON.parse(
							fs.readFileSync(
								path.join(projectRoot, file),
								'utf8'
							)
						)
					: file;
			const text = texts.ios?.[FACE_ID] ?? texts[FACE_ID];
			if (!text)
				throw new Error(
					`withCredentialProvider: no ${FACE_ID} for ${lang}`
				);
			return [lang, `"${FACE_ID}" = "${literal(text)}";\n`];
		})
	);
}

/// Copies the extension's files into ios/WireVaultCredentials and writes
/// the suffix list and the localized Face ID texts there.
function writeExtension(projectRoot, platformRoot, locales) {
	const from = path.join(projectRoot, SOURCES);
	const to = path.join(platformRoot, TARGET);
	fs.mkdirSync(to, { recursive: true });
	const renamed = {
		'Info.plist': INFO,
		'Extension.entitlements': ENTITLEMENTS,
	};
	for (const name of [...SWIFT, ...Object.keys(renamed)])
		fs.copyFileSync(
			path.join(from, name),
			path.join(to, renamed[name] ?? name)
		);
	fs.writeFileSync(
		path.join(to, SUFFIXES),
		`${publicSuffixes().join('\n')}\n`
	);
	for (const [lang, strings] of Object.entries(
		extensionStrings(projectRoot, locales)
	)) {
		const file = path.join(to, STRINGS(lang));
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, strings);
	}
}

const withCredentialProvider = (config) => {
	const bundleId = config.ios?.bundleIdentifier;
	if (!bundleId)
		throw new Error('withCredentialProvider: no ios.bundleIdentifier');
	const teamId = config.ios?.appleTeamId ?? env.WIREVAULT_APPLE_TEAM_ID;
	// Expo signs the app target with `ios.appleTeamId`.
	if (teamId) config.ios = { ...config.ios, appleTeamId: teamId };
	const options = {
		bundleId,
		version: config.version ?? '1.0.0',
		build: config.ios?.buildNumber ?? '1',
		teamId,
		languages: Object.keys(config.locales ?? {}),
	};
	config = withEntitlementsPlist(config, (mod) => {
		mod.modResults = appEntitlements(mod.modResults, bundleId);
		return mod;
	});
	config = withDangerousMod(config, [
		'ios',
		(mod) => {
			writeExtension(
				mod.modRequest.projectRoot,
				mod.modRequest.platformProjectRoot,
				mod.locales
			);
			return mod;
		},
	]);
	return withXcodeProject(config, (mod) => {
		mod.modResults = addExtensionTarget(mod.modResults, options);
		return mod;
	});
};

module.exports = withCredentialProvider;
module.exports.appEntitlements = appEntitlements;
module.exports.addExtensionTarget = addExtensionTarget;
module.exports.extensionSettings = extensionSettings;
module.exports.writeExtension = writeExtension;
module.exports.publicSuffixes = publicSuffixes;
