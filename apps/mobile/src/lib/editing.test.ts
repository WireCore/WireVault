import type { SharedInfo, VaultInfo } from '@wirevault/client/stores/items';
import type { ItemJs } from '@wirevault/core-wasm';
import { describe, expect, it } from 'vitest';
import {
	canEdit,
	conflictName,
	emptyValue,
	newField,
	totpFromQr,
	totpLabel,
	versionDiff,
} from './editing';

const vault = (id: string, role: string, extra: object = {}) =>
	({ id, role, orgId: null, ...extra }) as unknown as VaultInfo;
const item = (title: string, fields: [string, string, unknown][]): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title,
	sections: [
		{
			id: 's',
			label: null,
			fields: fields.map(([id, type, value]) => ({
				id,
				type,
				role: null,
				label: null,
				value,
			})),
		},
	],
});

describe('editing', () => {
	it('lets write and manage vaults and write grants change, never while the app only reads', () => {
		const access = {
			vaults: [
				vault('w', 'write'),
				vault('r', 'read'),
				vault('s', 'manage', { suspended: true }),
			],
			shared: new Map([
				['g', { role: 'write' } as SharedInfo],
				['h', { role: 'read' } as SharedInfo],
			]),
		};
		const can = (id: string, vaultId: string, readOnly = false) =>
			canEdit(access, { id, vaultId }, readOnly);
		expect(can('1', 'w')).toBe(true);
		expect(can('1', 'r')).toBe(false);
		expect(can('1', 's')).toBe(false);
		expect(can('g', 'x')).toBe(true);
		expect(can('h', 'x')).toBe(false);
		expect(can('1', 'w', true)).toBe(false);
	});

	it('makes new fields with the core’s empty values', () => {
		expect(emptyValue('boolean')).toBe(false);
		expect(emptyValue('address')).toEqual({
			street: '',
			city: '',
			postalCode: '',
			region: '',
			country: '',
		});
		const a = newField('text', 'Text');
		const b = newField('text', 'Text');
		expect(a).toMatchObject({ type: 'text', label: 'Text', value: '' });
		expect(a.id).not.toBe(b.id);
	});

	it('takes only TOTP secrets from a QR code', () => {
		expect(totpFromQr('OTPAUTH://TOTP/GitHub:jona?secret=ABC')).toBe(
			'otpauth://totp/GitHub:jona?secret=ABC'
		);
		expect(totpFromQr('JBSWY3DPEHPK3PXP')).toBe('JBSWY3DPEHPK3PXP');
		expect(totpFromQr('https://vault.example')).toBeNull();
		expect(totpFromQr('otpauth://hotp/x?secret=ABC')).toBeNull();
		expect(totpFromQr('hello')).toBeNull();
	});

	it('reads issuer and account of an otpauth link', () => {
		expect(
			totpLabel(
				'otpauth://totp/GitHub:jona%40nordlicht.example?secret=A&issuer=GitHub'
			)
		).toEqual({ issuer: 'GitHub', account: 'jona@nordlicht.example' });
		expect(totpLabel('otpauth://totp/jona?secret=A')).toEqual({
			issuer: '',
			account: 'jona',
		});
	});

	it('lists what a version has different: changed, only there, only now', () => {
		const old = item('GitHub', [
			['password', 'concealed', 'alt'],
			['notes', 'multiline', 'gleich'],
			['gone', 'text', 'x'],
		]);
		const now = item('GitHub (neu)', [
			['password', 'concealed', 'neu'],
			['notes', 'multiline', 'gleich'],
			['added', 'text', 'y'],
		]);
		expect(
			versionDiff(old, now).map((d) => [d.id, d.kind, d.field.value])
		).toEqual([
			['title', 'changed', 'GitHub'],
			['password', 'changed', 'alt'],
			['gone', 'added', 'x'],
			['added', 'removed', 'y'],
		]);
		expect(versionDiff(now, now)).toEqual([]);
	});

	it('names conflicts by title, type, section and field', () => {
		const it_ = item('X', [['password', 'concealed', '']]);
		const names = {
			title: 'Titel',
			type: 'Typ',
			fieldLabel: () => 'Passwort',
			sectionLabel: () => 'Zugang',
		};
		expect(
			['title', 'type', 's', 'password', 'gone'].map((id) =>
				conflictName(it_, id, names)
			)
		).toEqual(['Titel', 'Typ', 'Zugang', 'Passwort', 'gone']);
	});
});
