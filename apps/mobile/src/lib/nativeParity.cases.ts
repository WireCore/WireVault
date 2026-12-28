/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- the vectors are untyped JSON, the answers core-wasm's */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect } from 'vitest';

// The requests of the parity transcript (`crates/core-native/tests/parity.json`),
// built from the core's test vectors. Only the recording runs this: it sends
// every request to core-wasm and writes the answers (nativeParity.test.ts).
//
// `random`: the answer differs on every run (a nonce, a new key); the checks
// compare its shape only. `own`: later requests use this side's own value
// (it depends on a key that only this side made); without `own`, each side
// opens what the OTHER side sealed (the transcript keeps both).
export type Flags = { random?: true; own?: true };
// Returns core-wasm's answer, or `{ error }` when it threw.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Step = (type: string, args: unknown[], flags?: Flags) => any;

const root = resolve(import.meta.dirname, '../../../..');
const vector = (name: string) =>
	JSON.parse(
		readFileSync(resolve(root, 'crates/core/tests/vectors', name), 'utf8')
	);
const sshFixture = (name: string) =>
	new Uint8Array(
		readFileSync(resolve(root, 'crates/core/tests/fixtures/ssh', name))
	);
const hex = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
const utf8 = (s: string) => new TextEncoder().encode(s);
const R = { random: true } as const;
const OWN = { random: true, own: true } as const;

const field = (id: string, type: string, label: string, extra = {}) => ({
	id,
	type,
	label,
	role: null,
	required: false,
	default: null,
	options: null,
	...extra,
});
const template = (version: number, fields: object[]) => ({
	kind: 'template',
	name: 'Router',
	icon: 'server',
	version,
	sections: [{ id: 'main', label: null, fields }],
});

export async function parityCases(step: Step) {
	const v1 = vector('crypto-v1.json');

	// Account: the vector's wraps open; a newer unlock frees the older handle.
	const [pw, rc] = v1.account;
	const wrapOf = (a: typeof pw) => ({
		kdfSalt: hex(a.salt_hex),
		kdfParams: { m: a.m, t: a.t, p: a.p },
		envelope: a.envelope,
	});
	const first = await step('unlockAccount', [
		rc.user_id,
		rc.key_id,
		rc.kind,
		rc.password,
		wrapOf(rc),
		hex(rc.public_key_hex),
	]);
	const account = await step('unlockAccount', [
		pw.user_id,
		pw.key_id,
		pw.kind,
		pw.password,
		wrapOf(pw),
		hex(pw.public_key_hex),
	]);
	await step('publicKeyOf', [first]);
	expect(await step('exportKey', [account])).toEqual(hex(pw.private_key_hex));
	expect(await step('publicKeyOf', [account])).toEqual(
		hex(pw.public_key_hex)
	);
	const sealed = await step('openSealedAccount', [
		pw.user_id,
		pw.key_id,
		pw.kind,
		pw.password,
		wrapOf(pw),
		hex(pw.public_key_hex),
	]);
	await step('releaseKey', [sealed]);
	await step('publicKeyOf', [sealed]);
	await step('unlockAccount', [
		pw.user_id,
		pw.key_id,
		pw.kind,
		'wrong',
		wrapOf(pw),
		hex(pw.public_key_hex),
	]);
	await step('unlockAccount', [
		pw.user_id,
		pw.key_id,
		'pin',
		pw.password,
		wrapOf(pw),
		hex(pw.public_key_hex),
	]);
	await step('unlockAccount', [
		pw.user_id,
		pw.key_id,
		pw.kind,
		pw.password,
		wrapOf(pw),
		hex(pw.private_key_hex),
	]);
	await step('proveKeyPossession', [
		account,
		hex(pw.public_key_hex),
		hex(pw.private_key_hex),
	]);
	await step('proveKeyPossession', [
		account,
		new Uint8Array(3),
		new Uint8Array(32),
	]);

	const rewrap = await step(
		'rewrapPassword',
		[account, pw.user_id, pw.key_id, 'new password'],
		R
	);
	const codes = await step(
		'newRecoveryCodes',
		[account, pw.user_id, pw.key_id],
		R
	);
	const accountPub = hex(pw.public_key_hex);
	const reopened = await step('openSealedAccount', [
		pw.user_id,
		pw.key_id,
		'password',
		'new password',
		rewrap,
		accountPub,
	]);
	const byCode = await step('openSealedAccount', [
		pw.user_id,
		pw.key_id,
		'recovery_code',
		codes[0].code,
		codes[0].wrap,
		accountPub,
	]);
	await step('exportKey', [reopened]);
	await step('exportKey', [byCode]);
	await step('releaseKey', [reopened]);
	await step('releaseKey', [byCode]);

	// A new account: everything depends on its random key.
	const setup = await step(
		'setupNextAccount',
		['u9', 1, 'next password'],
		OWN
	);
	await step('publicKeyOf', [setup.keyHandle], OWN);
	await step('openSealedAccount', [
		'u9',
		1,
		'password',
		'next password',
		setup.password,
		setup.publicKey,
	]);
	await step('releaseKey', [setup.keyHandle]);

	// Breach check (k-anonymity) and the key fingerprint.
	const breach = await step('breachQuery', ['correct horse']);
	await step('breachCount', [
		`0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${breach.suffix}:42\r\n`,
		breach.suffix,
	]);
	for (const f of vector('org.json').fingerprint)
		expect(await step('fingerprint', [hex(f.public_hex)])).toBe(
			f.fingerprint
		);
	await step('fingerprint', [new Uint8Array(31)]);
	await step('sha256', [utf8('abc')]);

	// Vault, item and data keys.
	const vaultKey = await step('importKey', [hex(v1.aead[0].key_hex)]);
	const itemKey = await step('importKey', [
		hex('404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f'),
	]);
	const itemKey2 = await step('importKey', [
		hex('606162636465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f'),
	]);
	await step('importKey', [new Uint8Array(16)]);
	const random = await step('newSymmetricKey', [], OWN);
	await step('sealVaultName', [random, 'v9', 1, 'Zufall'], OWN);

	const wrappedVault = await step(
		'wrapVaultKey',
		[vaultKey, accountPub, 'v1', 3],
		R
	);
	const unwrappedVault = await step('unwrapVaultKey', [
		account,
		wrappedVault,
		'v1',
		3,
	]);
	await step('exportKey', [unwrappedVault]);
	await step('unwrapVaultKey', [account, wrappedVault, 'v1', 4]);

	const sealedItemKey = await step(
		'sealItemKey',
		[vaultKey, itemKey, 'v1', 3],
		R
	);
	await step('exportKey', [
		await step('openItemKey', [vaultKey, sealedItemKey, 'v1', 3]),
	]);
	await step('sealItemKey', [vaultKey, 9999, 'v1', 3]);

	const link = vector('vault-link.json');
	const oldKey = await step('importKey', [hex(link.old_key_hex)]);
	const newKey = await step('importKey', [hex(link.new_key_hex)]);
	expect(
		await step('exportKey', [
			await step('openVaultKeyLink', [
				oldKey,
				link.envelope,
				link.vault_id,
				link.from_version,
				link.to_version,
			]),
		])
	).toEqual(hex(link.new_key_hex));
	const sealedLink = await step(
		'sealVaultKeyLink',
		[oldKey, newKey, 'v1', 1, 2],
		R
	);
	await step('exportKey', [
		await step('openVaultKeyLink', [oldKey, sealedLink, 'v1', 1, 2]),
	]);

	// Items.
	const login = await step('newItem', ['login']);
	await step('newItem', ['nope']);
	await step('itemTemplates', []);
	const item = {
		...login,
		title: 'Bank',
		sections: login.sections.map((s: { fields: { id: string }[] }) => ({
			...s,
			fields: s.fields.map((f) =>
				f.id === 'password' ? { ...f, value: 'geheim' } : f
			),
		})),
	};
	await step('validateItem', [item]);
	await step('validateItem', [{ ...item, sections: 3 }]);
	const blob = await step('sealItem', [itemKey, 'i1', 2, item], R);
	await step('openItem', [itemKey, blob, 'i1', 2, 1]);
	await step('openItem', [itemKey, blob, 'i2', 2, 1]);
	const resealed = await step(
		'resealItemBlob',
		[itemKey, itemKey2, blob, 'i1', 2, 3, 1],
		R
	);
	await step('openItem', [itemKey2, resealed, 'i1', 3, 1]);
	await step('mergeItems', [
		login,
		{ ...login, title: 'Mine' },
		{ ...login, title: 'Theirs' },
	]);
	await step('mergeItems', [login, item, { ...login, title: 'Other' }]);

	const orgMeta = { orgId: 'o1', collectionIds: ['c1'], note: null };
	const sealedMeta = await step(
		'sealItemOrgMeta',
		[itemKey, 'i1', 2, orgMeta],
		R
	);
	await step('openItemOrgMeta', [itemKey, sealedMeta, 'i1', 2]);
	const movedMeta = await step(
		'resealItemOrgMeta',
		[itemKey, itemKey2, sealedMeta, 'i1', 2, 3],
		R
	);
	await step('openItemOrgMeta', [itemKey2, movedMeta, 'i1', 3]);

	const def = template(1, [
		field('host', 'text', 'Host', { required: true }),
		field('port', 'text', 'Port', { default: '22' }),
	]);
	const record = await step('parseDataRecord', [
		JSON.stringify({ ...def, later: 1 }),
	]);
	await step('parseDataRecord', ['{"kind":"passkey","name":"x"}']);
	await step('dataRecordToJson', [record]);
	await step('dataRecordToJson', [{ ...def, icon: 'Server!' }]);
	const sealedRecord = await step(
		'sealDataRecord',
		[itemKey, 'd1', 1, record],
		R
	);
	await step('openDataRecord', [itemKey, sealedRecord, 'd1', 1, 1]);
	await step('parseDataRecord', [
		'{"kind":"collection","name":"x","parentId":"c1"}',
	]);
	await step('dataRecordToJson', [{ kind: 'collection', name: 'x' }]);
	const custom = await step('newItemFromTemplate', ['t1', def]);
	await step('newItemFromTemplate', [
		't1',
		{ kind: 'collection', name: 'x' },
	]);
	await step('missingRequired', [custom, def]);
	await step('reconcileItem', [
		custom,
		template(2, [field('host', 'text', 'Host'), field('n', 'text', 'N')]),
	]);
	await step('changeItemType', [custom, { builtin: 'login' }]);
	await step('changeItemType', [login, { templateId: 't1', template: def }]);
	await step('changeItemType', [login, { builtin: 'nope' }]);

	// Vault names and the user data key (folders, item meta, emergency pins).
	const name = await step(
		'sealVaultName',
		[vaultKey, 'v1', 3, 'Privat ✓'],
		R
	);
	await step('openVaultName', [vaultKey, 'v1', 3, name]);
	await step('openVaultName', [vaultKey, 'v1', 2, name]);
	const icon = await step(
		'sealVaultIcon',
		[vaultKey, 'v1', 3, 'data:image/webp;base64,AAAA'],
		R
	);
	await step('openVaultIcon', [vaultKey, 'v1', 3, icon]);
	// Sealed as a picture, it does not open as a name.
	await step('openVaultName', [vaultKey, 'v1', 3, icon]);
	const child = { id: 'f2', parentId: 'f1', name: 'Büro ✓', later: null };
	const tree = await step(
		'sealVaultFolders',
		[
			vaultKey,
			'v1',
			3,
			{
				folders: [{ id: 'f1', parentId: null, name: 'Netz' }, child],
				later: { x: 1 },
			},
		],
		R
	);
	await step('openVaultFolders', [vaultKey, 'v1', 3, tree]);
	await step('openVaultFolders', [vaultKey, 'v1', 2, tree]);
	await step('openVaultFolders', [vaultKey, 'v1', 3, name]);
	const movedTree = await step(
		'resealVaultFolders',
		[vaultKey, itemKey2, tree, 'v1', 3, 4],
		R
	);
	await step('openVaultFolders', [itemKey2, 'v1', 4, movedTree]);
	await step('resealVaultFolders', [vaultKey, itemKey2, tree, 'v1', 2, 4]);
	await step('resealVaultFolders', [vaultKey, 999999, tree, 'v1', 3, 4]);
	await step('sealVaultFolders', [
		vaultKey,
		'v1',
		3,
		{ folders: [child, child] },
	]);
	const dataKey = await step('deriveUserDataKey', [account]);
	await step('exportKey', [dataKey]);
	const folder = await step(
		'sealUserData',
		[dataKey, 'folder', 'u1', 'f1', { name: 'Arbeit', parentId: null }],
		R
	);
	await step('openUserData', [dataKey, 'folder', 'u1', 'f1', folder]);
	await step('openUserData', [dataKey, 'item-meta', 'u1', 'f1', folder]);
	await step('sealUserData', [dataKey, 'secret', 'u1', 'f1', {}]);

	// A lone surrogate (text cut inside an emoji) counts as U+FFFD, as
	// wasm-bindgen converts it.
	const cutName = await step(
		'sealVaultName',
		[vaultKey, 'v1', 3, 'Urlaub \uD83C'],
		R
	);
	expect(await step('openVaultName', [vaultKey, 'v1', 3, cutName])).toBe(
		'Urlaub \uFFFD'
	);
	const cutFolder = await step(
		'sealUserData',
		[dataKey, 'folder', 'u1', 'f3', { ['n\uD800']: 'x\uDBFF' }],
		R
	);
	await step('openUserData', [dataKey, 'folder', 'u1', 'f3', cutFolder]);
	const cutPassword = await step('sendPasswordKey', [
		'pass\uDC00wort',
		hex('606162636465666768696a6b6c6d6e6f'),
		19456,
		2,
		1,
	]);
	await step('sendProof', [
		hex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'),
		cutPassword,
	]);
	for (const pin of vector('emergency.json').pins) {
		const key = await step('importKey', [hex(pin.data_key_hex)]);
		expect(
			await step('openUserData', [
				key,
				'emergency-pin',
				pin.user_id,
				pin.contact_id,
				pin.envelope,
			])
		).toEqual(JSON.parse(pin.plaintext));
	}

	// TOTP and the generators.
	await step('totpCode', ['JBSWY3DPEHPK3PXP', 1_700_000_000.5]);
	await step('totpCode', [
		'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=8&period=60',
		59,
	]);
	await step('totpCode', ['not base32!', 0]);
	await step('generatePassword', [{ length: 24, symbols: false }], OWN);
	await step('generatePassword', [{ length: 2 }]);
	await step('generatePassphrase', [{ words: 5, separator: '-' }], OWN);
	await step('generatePassphrase', [{ words: 'five' }]);

	// SSH keys.
	const openssh = await step('importSshKey', [
		sshFixture('openssh_ed25519'),
		null,
	]);
	await step('importSshKey', [sshFixture('openssh_ed25519.pub'), null]);
	await step('importSshKey', [sshFixture('openssh_ed25519_enc'), null]);
	await step('importSshKey', [sshFixture('openssh_ed25519_enc'), 'wrong']);
	await step('generateSshKey', ['ed25519', 'laptop'], OWN);
	await step('generateSshKey', ['dsa', 'old']);
	await step(
		'exportSshKey',
		[openssh.privateOpenssh, 'openssh', null, 'c'],
		R
	);
	await step('exportSshKey', [openssh.privateOpenssh, 'pkcs8', null, 'c']);
	await step('exportSshKey', [openssh.privateOpenssh, 'pem', null, 'c']);

	// OpenSSH certificates of a stored key: valid, expired, not yet valid, of
	// another key, a host certificate, and ones that do not parse.
	const text = (dir: string, name: string) =>
		readFileSync(
			resolve(root, 'crates/core/tests/fixtures', dir, name),
			'utf8'
		);
	const ed25519 = text('ssh', 'openssh_ed25519.pub');
	for (const [cert, at] of [
		['ed25519-cert.pub', 1_798_000_000],
		['expired-cert.pub', 1_798_000_000],
		['future-cert.pub', 1_798_000_000],
		['window-cert.pub', 1_798_000_000.7],
		['foreign-cert.pub', 1_798_000_000],
		['host-cert.pub', 1_798_000_000],
	] as const)
		await step('sshCertificate', [text('ssh-cert', cert), ed25519, at]);
	await step('sshCertificate', [
		text('ssh-cert', 'rsa3072-cert.pub'),
		text('ssh', 'openssh_rsa3072.pub'),
		0,
	]);
	await step('sshCertificate', ['not a certificate', ed25519, 0]);
	await step('sshCertificate', [
		text('ssh-cert', 'ed25519-cert.pub'),
		'ssh-ed25519 broken',
		0,
	]);

	// Organisations, teams, recovery and service accounts.
	const org = vector('org.json');
	const mk = org.membership_key;
	const user = await step('importKey', [hex(mk.user_private_hex)]);
	const userPub = await step('publicKeyOf', [user]);
	const membership = await step('unwrapMembershipKey', [
		user,
		mk.envelope,
		mk.user_id,
		mk.org_id,
		mk.key_id,
	]);
	expect(await step('exportKey', [membership])).toEqual(
		hex(mk.membership_private_hex)
	);
	const membershipPub = await step('publicKeyOf', [membership]);
	const wrappedMembership = await step(
		'wrapMembershipKey',
		[membership, userPub, 'u1', 'o1', 2],
		R
	);
	await step('exportKey', [
		await step('unwrapMembershipKey', [
			user,
			wrappedMembership,
			'u1',
			'o1',
			2,
		]),
	]);
	const ok = org.org_key;
	const orgKey = await step('unwrapOrgKey', [
		membership,
		ok.envelope,
		ok.org_id,
		ok.key_id,
		ok.member_id,
	]);
	expect(await step('exportKey', [orgKey])).toEqual(hex(ok.org_private_hex));
	const orgPub = await step('publicKeyOf', [orgKey]);
	const wrappedOrg = await step(
		'wrapOrgKey',
		[orgKey, membershipPub, 'o1', 1, 'm1'],
		R
	);
	await step('exportKey', [
		await step('unwrapOrgKey', [membership, wrappedOrg, 'o1', 1, 'm1']),
	]);
	const pair = await step('newKeyPair', [], OWN);
	await step('publicKeyOf', [pair.handle], OWN);

	const rec = vector('recovery.json');
	const mr = rec.membership_recovery;
	const recOrg = await step('importKey', [hex(mr.org_private_hex)]);
	expect(
		await step('exportKey', [
			await step('unwrapMembershipRecovery', [
				recOrg,
				mr.envelope,
				mr.org_id,
				mr.org_key_id,
				mr.member_id,
				mr.membership_key_id,
			]),
		])
	).toEqual(hex(mr.membership_private_hex));
	const wrappedRecovery = await step(
		'wrapMembershipRecovery',
		[membership, orgPub, 'o1', 1, 'm1', 2],
		R
	);
	await step('exportKey', [
		await step('unwrapMembershipRecovery', [
			orgKey,
			wrappedRecovery,
			'o1',
			1,
			'm1',
			2,
		]),
	]);
	const udk = rec.user_data_key;
	const udkUser = await step('importKey', [hex(udk.user_private_hex)]);
	expect(
		await step('exportKey', [
			await step('unwrapUserDataKey', [
				udkUser,
				udk.envelope,
				udk.user_id,
				udk.key_id,
			]),
		])
	).toEqual(hex(udk.data_key_hex));
	const wrappedData = await step(
		'wrapUserDataKey',
		[dataKey, account, 'u1', 1],
		R
	);
	await step('exportKey', [
		await step('unwrapUserDataKey', [account, wrappedData, 'u1', 1]),
	]);

	const team = vector('team.json');
	for (const t of [team.member, team.org]) {
		const grantee = await step('importKey', [hex(t.grantee_private_hex)]);
		const teamKey = await step('unwrapTeamKey', [
			grantee,
			t.envelope,
			t.team_id,
			t.key_id,
			t.grantee_type,
			t.grantee_id,
		]);
		expect(await step('exportKey', [teamKey])).toEqual(
			hex(t.team_private_hex)
		);
		const wrappedTeam = await step(
			'wrapTeamKey',
			[
				teamKey,
				await step('publicKeyOf', [grantee]),
				't9',
				1,
				'member',
				'm9',
			],
			R
		);
		await step('exportKey', [
			await step('unwrapTeamKey', [
				grantee,
				wrappedTeam,
				't9',
				1,
				'member',
				'm9',
			]),
		]);
	}

	const tokens = vector('service-token.json');
	for (const t of tokens.tokens)
		expect(
			await step('exportKey', [
				await step('openServiceToken', [t.token, t.envelope]),
			])
		).toEqual(hex(t.key_hex));
	await step('openServiceToken', ['wvs_nope', tokens.tokens[0].envelope]);
	const made = await step(
		'newServiceToken',
		[account, '0f8fad5b-d9cb-469f-a165-70867728950e'],
		R
	);
	await step('exportKey', [
		await step('openServiceToken', [made.token, made.wrappedKey]),
	]);
	const wrappedService = await step(
		'wrapServiceAccountKey',
		[account, orgPub, 'o1', 1],
		R
	);
	await step('exportKey', [
		await step('unwrapServiceAccountKey', [
			orgKey,
			wrappedService,
			'o1',
			1,
		]),
	]);
	await step(
		'wrapServiceMembershipKey',
		[membership, accountPub, 'o1', 1],
		R
	);

	// Item grants and emergency access.
	for (const g of vector('grant.json').grants) {
		const recipient = await step('importKey', [
			hex(g.recipient_private_hex),
		]);
		const sender = await step('importKey', [hex(g.sender_private_hex)]);
		expect(
			await step('exportKey', [
				await step('unwrapItemGrant', [
					recipient,
					g.envelope,
					hex(g.sender_public_hex),
					g.item_id,
					g.item_key_version,
				]),
			])
		).toEqual(hex(g.key_hex));
		const grant = await step(
			'wrapItemGrant',
			[itemKey, sender, hex(g.recipient_public_hex), 'i9', 4],
			R
		);
		await step('exportKey', [
			await step('unwrapItemGrant', [
				recipient,
				grant,
				hex(g.sender_public_hex),
				'i9',
				4,
			]),
		]);
		await step('unwrapItemGrant', [
			recipient,
			grant,
			hex(g.recipient_public_hex),
			'i9',
			4,
		]);
	}
	for (const w of vector('emergency.json').wraps) {
		const trustee = await step('importKey', [hex(w.recipient_private_hex)]);
		const owner = await step('importKey', [hex(w.sender_private_hex)]);
		const ownerPub = hex(w.sender_public_hex);
		const trusteePub = hex(w.recipient_public_hex);
		if (w.kind === 'view') {
			expect(
				await step('exportKey', [
					await step('unwrapEmergencyVaultKey', [
						trustee,
						w.envelope,
						ownerPub,
						w.contact_id,
						w.vault_id,
						w.vault_key_version,
					]),
				])
			).toEqual(hex(w.key_hex));
			const env = await step(
				'wrapEmergencyVaultKey',
				[vaultKey, owner, trusteePub, 'c9', 'v9', 1],
				R
			);
			await step('exportKey', [
				await step('unwrapEmergencyVaultKey', [
					trustee,
					env,
					ownerPub,
					'c9',
					'v9',
					1,
				]),
			]);
		} else {
			expect(
				await step('exportKey', [
					await step('unwrapEmergencyAccountKey', [
						trustee,
						w.envelope,
						ownerPub,
						w.contact_id,
						w.account_key_version,
					]),
				])
			).toEqual(hex(w.key_hex));
			const env = await step(
				'wrapEmergencyAccountKey',
				[owner, trusteePub, 'c9', 1],
				R
			);
			await step('exportKey', [
				await step('unwrapEmergencyAccountKey', [
					trustee,
					env,
					ownerPub,
					'c9',
					1,
				]),
			]);
			await step('unwrapEmergencyAccountKey', [
				trustee,
				env,
				trusteePub,
				'c9',
				1,
			]);
		}
	}

	// Attachments: metadata and the file as a block stream.
	for (const a of vector('attachment.json').attachments) {
		const ik = await step('importKey', [hex(a.item_key_hex)]);
		const nk = await step('importKey', [hex(a.new_item_key_hex)]);
		const meta = await step('openAttachmentMeta', [
			ik,
			a.envelope,
			a.item_id,
			a.attachment_id,
		]);
		expect(meta).toMatchObject({
			name: a.name,
			size: a.size,
			mime: a.mime,
		});
		await step('exportKey', [meta.fileKeyHandle]);
		await step('openAttachmentMeta', [
			ik,
			a.huge_size_envelope,
			a.item_id,
			a.attachment_id,
		]);
		const moved = await step(
			'resealAttachmentMeta',
			[ik, nk, a.envelope, a.item_id, a.attachment_id],
			R
		);
		await step('openAttachmentMeta', [
			nk,
			moved,
			a.item_id,
			a.attachment_id,
		]);
		await step('openAttachmentMeta', [
			nk,
			a.resealed_envelope,
			a.item_id,
			a.attachment_id,
		]);
		const fileKey = await step('importKey', [hex(a.file.key_hex)]);
		const sealedMeta = await step(
			'sealAttachmentMeta',
			[ik, fileKey, 'i9', 'a9', 'Scan.pdf', 12345, 'application/pdf'],
			R
		);
		await step('openAttachmentMeta', [ik, sealedMeta, 'i9', 'a9']);
		await step('sealAttachmentMeta', [
			ik,
			fileKey,
			'i9',
			'a9',
			'Scan.pdf',
			1.5,
			'application/pdf',
		]);

		const reader = await step('fileReaderOpen', [
			fileKey,
			a.file.kind,
			a.file.id,
		]);
		expect(
			await step('fileReaderPush', [reader, hex(a.file.stream_hex)])
		).toEqual(hex(a.file.plaintext_hex));
		await step('fileStreamFinish', [reader]);
		await step('fileStreamFinish', [reader]);

		const writer = await step('fileWriterOpen', [
			fileKey,
			'attachment',
			'a9',
		]);
		await step('fileWriterPush', [writer, new Uint8Array(0), false]);
		const stream = await step(
			'fileWriterPush',
			[writer, utf8('Hallo Anhang'), true],
			R
		);
		await step('fileWriterPush', [reader, utf8('x'), true]);
		await step('fileStreamFinish', [writer]);
		const back = await step('fileReaderOpen', [
			fileKey,
			'attachment',
			'a9',
		]);
		await step('fileReaderPush', [back, stream]);
		await step('fileStreamFinish', [back]);
		const cut = await step('fileReaderOpen', [fileKey, 'attachment', 'a9']);
		await step('fileStreamFinish', [cut]);
		const freed = await step('fileWriterOpen', [fileKey, 'send', 's1']);
		await step('fileStreamFree', [freed]);
		await step('fileWriterPush', [freed, utf8('x'), true]);
		await step('fileWriterOpen', [fileKey, 'video', 's1']);
		const orphan = await step('fileWriterOpen', [fileKey, 'send', 's2']);
		await step('releaseKey', [fileKey]);
		await step('fileWriterPush', [orphan, utf8('x'), true]);
		await step('fileStreamFree', [orphan]);
	}

	// Send and Reverse Send.
	const send = vector('send.json');
	const linkKey = hex(
		'000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
	);
	await step('newSendLinkKey', [], OWN);
	const pwKey = await step('sendPasswordKey', [
		'send password',
		hex('606162636465666768696a6b6c6d6e6f'),
		19456,
		2,
		1,
	]);
	await step('sendProof', [linkKey, pwKey]);
	const withPw = await step('sendKey', [linkKey, pwKey]);
	const plain = await step('sendKey', [linkKey, null]);
	await step('exportKey', [withPw]);
	await step('exportKey', [plain]);
	const sealedSend = await step(
		'sealSendMeta',
		[plain, 's1', utf8('{"title":"Notiz"}')],
		R
	);
	await step('openSendMeta', [plain, sealedSend, 's1']);
	await step('openSendMeta', [plain, sealedSend, 's2']);
	for (const m of send.owner_metas) {
		const key = await step('importKey', [hex(m.data_key_hex)]);
		expect(
			await step('openSendOwnerMeta', [key, m.envelope, m.id])
		).toEqual(utf8(m.plaintext));
		const env = await step(
			'sealSendOwnerMeta',
			[key, 's9', utf8('{"title":"x"}')],
			R
		);
		await step('openSendOwnerMeta', [key, env, 's9']);
	}
	for (const r of send.requests) {
		const key = await step('importKey', [hex(r.data_key_hex)]);
		const requestKey = await step('openSendRequestKey', [
			key,
			r.sealed_private_key,
			r.id,
		]);
		expect(await step('publicKeyOf', [requestKey])).toEqual(
			hex(r.request_public_hex)
		);
		const resealedRequest = await step(
			'sealSendRequestKey',
			[key, requestKey, 'r9'],
			R
		);
		await step('exportKey', [
			await step('openSendRequestKey', [key, resealedRequest, 'r9']),
		]);
		const content = await step('unwrapSubmissionKey', [
			requestKey,
			r.submission.envelope,
			r.id,
		]);
		expect(await step('exportKey', [content])).toEqual(
			hex(r.submission.key_hex)
		);
		expect(
			await step('openSendMeta', [
				content,
				r.submission_meta_envelope,
				r.id,
			])
		).toEqual(utf8(r.submission_meta_plaintext));
		const submission = await step(
			'wrapSubmissionKey',
			[content, hex(r.request_public_hex), 'r9'],
			R
		);
		await step('exportKey', [
			await step('unwrapSubmissionKey', [requestKey, submission, 'r9']),
		]);
	}

	// A new account through `setupAccount` takes over: the unlocked one goes.
	const fresh = await step('setupAccount', ['u8', 1, 'fresh password'], OWN);
	await step('publicKeyOf', [account]);
	await step('publicKeyOf', [fresh.keyHandle], OWN);

	// Lock: every key and stream goes.
	const open = await step('fileWriterOpen', [vaultKey, 'send', 's3']);
	await step('lockAll', []);
	await step('publicKeyOf', [account]);
	await step('fileWriterPush', [open, utf8('x'), true]);
	await step('nope', []);
}
