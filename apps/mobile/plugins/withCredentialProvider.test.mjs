/* eslint-disable security/detect-object-injection, security/detect-non-literal-fs-filename -- keys of the parsed Xcode project, files of the app and the temporary folder */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { getDomain } from 'tldts';
import { expect, test } from 'vitest';
import { allowed, targetOf } from '../src/lib/autofill.ts';
import plugin from './withCredentialProvider.js';

// Nothing iOS builds here (no Mac): the plugin's output is checked instead,
// on the app's real config (introspection, as `expo config --type
// introspect`) and on the Xcode project of Expo's SDK 58 template
// (fixtures/project.pbxproj, expo-template-bare-minimum 58.0.41, 0BSD). The
// fixture is frozen: a later SDK's template is checked only by a real
// prebuild (docs/mobile.md, Mac step 2).
const require = createRequire(import.meta.url);
const root = path.join(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/project.pbxproj');
const GROUPS = 'com.apple.security.application-groups';
const PROVIDER =
	'com.apple.developer.authentication-services.autofill-credential-provider';

async function introspect() {
	const { getPrebuildConfigAsync } = require('@expo/prebuild-config');
	const { compileModsAsync } = require('@expo/config-plugins');
	const { exp } = await getPrebuildConfigAsync(root, { platforms: ['ios'] });
	return compileModsAsync(exp, {
		projectRoot: root,
		platforms: ['ios'],
		introspect: true,
		assertMissingModProviders: false,
	});
}

test('the app gets its App Group, the provider entitlement and German usage texts', async () => {
	const exp = await introspect();
	expect(exp.ios.entitlements[GROUPS]).toEqual([
		'group.net.wirecore.wirevault',
	]);
	expect(exp.ios.entitlements[PROVIDER]).toBe(true);
	const plist = exp.ios.infoPlist;
	expect(plist.NSFaceIDUsageDescription).toBe(
		'Mit Face ID entsperrst du WireVault und füllst Logins und Passkeys aus.'
	);
	expect(plist.NSCameraUsageDescription).toBe(
		'Mit der Kamera scannst du QR-Codes, etwa die Server-Adresse aus der Web-App oder einen Code für die Zwei-Faktor-Anmeldung.'
	);
	expect(plist.NSPhotoLibraryUsageDescription).toBe(
		'Du wählst ein Foto für einen Send oder ein Bild mit einem QR-Code.'
	);
	expect(plist.NSMicrophoneUsageDescription).toBe(
		'WireVault nimmt keinen Ton auf.'
	);
	// No English default text of a plugin is left.
	expect(JSON.stringify(plist)).not.toMatch(/Allow \$\(PRODUCT_NAME\)/);
});

const USAGE = [
	'NSCameraUsageDescription',
	'NSFaceIDUsageDescription',
	'NSMicrophoneUsageDescription',
	'NSPhotoLibraryUsageDescription',
];
const localeFile = (lang) =>
	JSON.parse(readFileSync(path.join(root, `locales/${lang}.json`), 'utf8'))
		.ios;

test("the usage texts in German and English: Expo's locales write InfoPlist.strings", async () => {
	const exp = await introspect();
	expect(exp.locales).toEqual({
		de: './locales/de.json',
		en: './locales/en.json',
	});
	const de = localeFile('de');
	const en = localeFile('en');
	expect(Object.keys(de).sort()).toEqual(USAGE);
	expect(Object.keys(en).sort()).toEqual(USAGE);
	// German: the Info.plist's own texts (the plugins' options), once more.
	for (const key of USAGE) {
		expect(de[key]).toBe(exp.ios.infoPlist[key]);
		expect(en[key]).not.toBe(de[key]);
		expect(en[key]).not.toMatch(/Allow \$\(PRODUCT_NAME\)/);
	}
	expect(en.NSFaceIDUsageDescription).toBe(
		'With Face ID you unlock WireVault and fill in logins and passkeys.'
	);
});

test('the extension gets its Face ID text per language as InfoPlist.strings', () => {
	const to = mkdtempSync(path.join(tmpdir(), 'wv-plugin-'));
	try {
		plugin.writeExtension(root, to, {
			de: './locales/de.json',
			en: './locales/en.json',
		});
		const read = (lang) =>
			readFileSync(
				path.join(
					to,
					`WireVaultCredentials/Localized/${lang}.lproj/InfoPlist.strings`
				),
				'utf8'
			);
		expect(read('de')).toBe(
			'"NSFaceIDUsageDescription" = "Mit Face ID entsperrst du WireVault und füllst Logins und Passkeys aus.";\n'
		);
		expect(read('en')).toBe(
			'"NSFaceIDUsageDescription" = "With Face ID you unlock WireVault and fill in logins and passkeys.";\n'
		);
	} finally {
		rmSync(to, { recursive: true, force: true });
	}
	const quoted = mkdtempSync(path.join(tmpdir(), 'wv-plugin-'));
	try {
		plugin.writeExtension(root, quoted, {
			en: { ios: { NSFaceIDUsageDescription: 'a "b"\\c\nd' } },
		});
		expect(
			readFileSync(
				path.join(
					quoted,
					'WireVaultCredentials/Localized/en.lproj/InfoPlist.strings'
				),
				'utf8'
			)
		).toBe('"NSFaceIDUsageDescription" = "a \\"b\\"\\\\c\\nd";\n');
	} finally {
		rmSync(quoted, { recursive: true, force: true });
	}
});

test('entitlements keep groups that are there', () => {
	const out = plugin.appEntitlements(
		{ [GROUPS]: ['group.other'], 'aps-environment': 'production' },
		'net.example.app'
	);
	expect(out[GROUPS]).toEqual(['group.other', 'group.net.example.app']);
	expect(out['aps-environment']).toBe('production');
	expect(out[PROVIDER]).toBe(true);
});

const project = () => {
	const p = require('xcode').project(FIXTURE);
	p.parseSync();
	return p;
};

const options = {
	bundleId: 'net.wirecore.wirevault',
	version: '0.1.0',
	build: '1',
	teamId: 'ABCDE12345',
	languages: ['de', 'en'],
};

const objects = (p, isa) =>
	Object.entries(p.hash.project.objects[isa] ?? {}).filter(
		([key]) => !key.endsWith('_comment')
	);

const unquote = (v) => String(v).replace(/^"|"$/g, '');

test('the extension target: an embedded iOS 17 app extension with its files and settings', () => {
	const p = plugin.addExtensionTarget(project(), options);
	const written = p.writeSync();
	// Once only, also when prebuild runs the plugin on its own output.
	const twice = plugin.addExtensionTarget(
		plugin.addExtensionTarget(project(), options),
		options
	);
	expect(objects(twice, 'PBXNativeTarget')).toHaveLength(2);

	const [, target] = objects(p, 'PBXNativeTarget').find(
		([, t]) => unquote(t.name) === 'WireVaultCredentials'
	);
	expect(unquote(target.productType)).toBe(
		'com.apple.product-type.app-extension'
	);
	const files = Object.fromEntries(
		objects(p, 'PBXFileReference').map(([key, f]) => [key, f])
	);
	expect(unquote(files[target.productReference].path)).toBe(
		'WireVaultCredentials.appex'
	);

	const phase = (isa) => {
		const ids = target.buildPhases.map((b) => b.value);
		const [, found] = objects(p, isa).find(([key]) => ids.includes(key));
		const builds = Object.fromEntries(objects(p, 'PBXBuildFile'));
		return found.files.map((f) =>
			unquote(files[builds[f.value].fileRef].path)
		);
	};
	expect(phase('PBXSourcesBuildPhase').sort()).toEqual([
		'../../modules/core/ios/swift/wirevault_core_native.swift',
		'Core.swift',
		'CredentialProviderViewController.swift',
		'CredentialSheet.swift',
		'Rules.swift',
		'Vault.swift',
	]);
	expect(phase('PBXResourcesBuildPhase')).toEqual([
		'public_suffixes.txt',
		'Localized/de.lproj/InfoPlist.strings',
		'Localized/en.lproj/InfoPlist.strings',
	]);
	const strings = Object.values(files).filter((f) =>
		unquote(f.path).endsWith('InfoPlist.strings')
	);
	expect(strings.map((f) => f.lastKnownFileType)).toEqual([
		'text.plist.strings',
		'text.plist.strings',
	]);
	expect(phase('PBXFrameworksBuildPhase')).toEqual([
		'../../modules/core/ios/wirevault_core_native.xcframework',
	]);
	const framework = Object.values(files).find((f) =>
		unquote(f.path).endsWith('.xcframework')
	);
	expect(framework.lastKnownFileType).toBe('wrapper.xcframework');

	const lists = p.pbxXCConfigurationList();
	const configurations = p.pbxXCBuildConfigurationSection();
	const settings = lists[
		target.buildConfigurationList
	].buildConfigurations.map(
		({ value }) => configurations[value].buildSettings
	);
	expect(settings).toHaveLength(2);
	for (const s of settings) {
		expect(unquote(s.PRODUCT_BUNDLE_IDENTIFIER)).toBe(
			'net.wirecore.wirevault.credentials'
		);
		expect(s.IPHONEOS_DEPLOYMENT_TARGET).toBe('17.0');
		expect(s.DEVELOPMENT_TEAM).toBe('ABCDE12345');
		expect(s.WIREVAULT_APP_GROUP).toBe('group.net.wirecore.wirevault');
		expect(unquote(s.CODE_SIGN_ENTITLEMENTS)).toBe(
			'WireVaultCredentials/WireVaultCredentials.entitlements'
		);
		expect(unquote(s.INFOPLIST_FILE)).toBe(
			'WireVaultCredentials/WireVaultCredentials-Info.plist'
		);
		expect(unquote(s.SWIFT_INCLUDE_PATHS)).toBe(
			'$(SRCROOT)/../modules/core/ios/swift'
		);
		expect(s.APPLICATION_EXTENSION_API_ONLY).toBe('YES');
		expect(unquote(s.LD_RUNPATH_SEARCH_PATHS)).toBe(
			'$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks'
		);
		expect(unquote(s.MARKETING_VERSION)).toBe('0.1.0');
	}

	// The app embeds the extension into PlugIns and builds it first.
	const [, app] = objects(p, 'PBXNativeTarget').find(
		([, t]) => unquote(t.name) === 'HelloWorld'
	);
	const ids = app.buildPhases.map((b) => b.value);
	const [, embed] = objects(p, 'PBXCopyFilesBuildPhase').find(([key]) =>
		ids.includes(key)
	);
	expect(embed.dstSubfolderSpec).toBe(13);
	expect(embed.files).toHaveLength(1);
	expect(app.dependencies).toHaveLength(1);
	expect(written).toContain('WireVaultCredentials.appex');
	expect(written).not.toContain('undefined');
});

test('no team id: none in the settings (set ios.appleTeamId or WIREVAULT_APPLE_TEAM_ID)', () => {
	const s = plugin.extensionSettings({ ...options, teamId: undefined });
	expect(s).not.toHaveProperty('DEVELOPMENT_TEAM');
});

test('the extension declares passwords and passkeys and reads the App Group from the build', () => {
	const dir = path.join(root, 'modules/autofill/ios-extension');
	const info = readFileSync(path.join(dir, 'Info.plist'), 'utf8');
	expect(info).toContain(
		'com.apple.authentication-services-credential-provider-ui'
	);
	expect(info).toMatch(/ProvidesPasswords<\/key>\s*<true\/>/);
	expect(info).toMatch(/ProvidesPasskeys<\/key>\s*<true\/>/);
	expect(info).toContain(
		'$(PRODUCT_MODULE_NAME).CredentialProviderViewController'
	);
	expect(info).toContain(
		'<string>Mit Face ID entsperrst du WireVault und füllst Logins und Passkeys aus.</string>'
	);
	expect(info).toContain('<string>$(WIREVAULT_APP_GROUP)</string>');
	const entitlements = readFileSync(
		path.join(dir, 'Extension.entitlements'),
		'utf8'
	);
	expect(entitlements).toContain(PROVIDER);
	expect(entitlements).toContain('<string>$(WIREVAULT_APP_GROUP)</string>');
});

// Rules.swift's lookup in JavaScript, line for line, on the plugin's list.
function suffixLookup(lines) {
	const trie = () => ({ rules: new Set(), nodes: new Set() });
	const rules = trie();
	const exceptions = trie();
	for (const line of lines) {
		const t = line.startsWith('!') ? exceptions : rules;
		const rule = line.replace(/^!/, '');
		t.rules.add(rule);
		const labels = rule.split('.');
		while (labels.length) {
			t.nodes.add(labels.join('.'));
			labels.shift();
		}
	}
	const walk = (t, labels) => {
		let path = '';
		let found = null;
		for (let i = labels.length - 1; i >= 0; i--) {
			const label = labels[i];
			const exact = path ? `${label}.${path}` : label;
			const wildcard = path ? `*.${path}` : '*';
			if (t.nodes.has(exact)) path = exact;
			else if (label && t.nodes.has(wildcard)) path = wildcard;
			else break;
			if (t.rules.has(path)) found = i;
		}
		return found;
	};
	const publicSuffix = (host) => {
		const labels = host.split('.');
		const e = walk(exceptions, labels);
		if (e !== null) return labels.slice(e + 1).join('.');
		const r = walk(rules, labels);
		if (r !== null) return labels.slice(r).join('.');
		return labels.at(-1);
	};
	return (host) => {
		// eslint-disable-next-line security/detect-unsafe-regex -- anchored, the dot is outside both classes
		if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(host)) return null;
		const suffix = publicSuffix(host);
		if (suffix.length >= host.length) return null;
		const head = host.slice(0, host.length - suffix.length - 1);
		const domain = `${head.split('.').at(-1)}.${suffix}`;
		return host === domain || host.endsWith(`.${domain}`) ? domain : null;
	};
}

// Rules.swift `page` over the app's rules: only an identifier of type URL
// or domain names a site (`isSite`); a value without a scheme is https.
const page = (identifier, isSite) => {
	if (!isSite) return null;
	const [, scheme, rest] = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(
		identifier
	) ?? ['', 'https', identifier];
	return targetOf({ webDomain: rest, scheme, package: '', browser: true });
};

test("an app's bundle id is no site, however it looks", () => {
	const github = [{ value: 'https://github.com' }];
	// As a URL or domain identifier it would be github.com's subdomain …
	expect(allowed(page('evil.github.com', true), github)).toBe(true);
	expect(allowed(page('https://login.github.com/x', true), github)).toBe(
		true
	);
	// … so any other type (an app's bundle id) gets no page and no login.
	expect(page('evil.github.com', false)).toBeNull();
	expect(allowed(page('evil.github.com', false), github)).toBe(false);
});

// src/lib/autofill.ts `registrable`.
const appRegistrable = (host) => {
	const domain = getDomain(host, { allowPrivateDomains: true });
	return domain?.includes('.') &&
		(host === domain || host.endsWith(`.${domain}`))
		? domain
		: null;
};

test('the suffix list finds the registrable domain tldts finds, for every rule', () => {
	const lines = plugin.publicSuffixes();
	expect(lines.length).toBeGreaterThan(5000);
	for (const rule of ['com', 'co.uk', 'github.io', '*.ck', '!www.ck'])
		expect(lines).toContain(rule);
	const registrable = suffixLookup(lines);
	const cases = JSON.parse(
		readFileSync(
			path.join(root, 'modules/autofill/match-cases.json'),
			'utf8'
		)
	).cases;
	const hosts = new Set([
		...cases.map((c) => c.webDomain).filter(Boolean),
		'login.bank.example',
		'x.a.github.io',
		'bank.co.uk',
		'foo.bar.kawasaki.jp',
		'city.kawasaki.jp',
		'a.city.kawasaki.jp',
	]);
	for (const line of lines) {
		const rule = line.replace(/^!/, '').replaceAll('*', 'w');
		// Swift refuses hosts that are not ASCII (Safari sends punycode).
		if (!/^[a-z0-9_.-]+$/.test(rule)) continue;
		hosts.add(rule).add(`a.${rule}`).add(`a.b.${rule}`);
	}
	const differs = [...hosts].filter(
		(h) =>
			// eslint-disable-next-line security/detect-unsafe-regex -- anchored, a fixed count of groups
			!/^\d+(\.\d+){3}$/.test(h) && registrable(h) !== appRegistrable(h)
	);
	expect(differs).toEqual([]);
	expect(registrable('login.bank.example')).toBe('bank.example');
	expect(registrable('x.a.github.io')).toBe('a.github.io');
	expect(registrable('a.www.ck')).toBe('www.ck');
});
