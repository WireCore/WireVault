import type {
	DecryptedItem,
	SavedItem,
	SharedInfo,
	VaultInfo,
} from '@wirevault/client/stores/items';
import type { ItemJs } from '@wirevault/core-wasm';
import { describe, expect, it, vi } from 'vitest';
import {
	canEdit,
	conflictName,
	draftFor,
	emptyValue,
	keepDraft,
	newField,
	saveAndMove,
	takeDraft,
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

	it('after a failed move stands on the saved item, so saving again only moves', async () => {
		const entry: DecryptedItem = {
			id: 'i1',
			vaultId: 'v1',
			revision: 3,
			item: item('Alt', []),
			deletedAt: null,
			updatedAt: '2026-01-01T00:00:00Z',
		};
		const save = vi.fn<
			(draft: DecryptedItem, base: ItemJs) => Promise<SavedItem>
		>(async (draft) => ({
			...draft,
			revision: draft.revision + 1,
		}));
		const moveToVault = vi
			.fn()
			.mockRejectedValueOnce(new TypeError('offline'))
			.mockResolvedValueOnce(undefined);
		let base = entry;
		const edited = item('Neu', []);
		await expect(
			saveAndMove({ save, moveToVault }, base, edited, 'v2', (s) => {
				base = s;
			})
		).rejects.toThrow('offline');
		expect(save).toHaveBeenCalledTimes(1);
		expect(save.mock.calls[0][1]).toEqual(entry.item);
		expect(base).toMatchObject({
			revision: 4,
			vaultId: 'v1',
			item: edited,
		});

		// Save again: nothing changed since, so no second update; the move.
		await saveAndMove({ save, moveToVault }, base, edited, 'v2', () => {});
		expect(save).toHaveBeenCalledTimes(1);
		expect(moveToVault).toHaveBeenLastCalledWith('i1', 'v2');
	});

	it('saves a new item into the chosen vault and moves nothing', async () => {
		const save = vi.fn(async (draft: DecryptedItem) => ({
			...draft,
			revision: 1,
		}));
		const moveToVault = vi.fn();
		const draft: DecryptedItem = {
			id: 'n1',
			vaultId: 'v1',
			revision: 0,
			item: item('', []),
			deletedAt: null,
			updatedAt: '2026-01-01T00:00:00Z',
		};
		await saveAndMove(
			{ save, moveToVault },
			draft,
			draft.item,
			'v2',
			() => {}
		);
		expect(save.mock.calls[0][0]).toMatchObject({ vaultId: 'v2' });
		expect(moveToVault).not.toHaveBeenCalled();
	});

	it('keeps an edit that met the session end for the same account, once and for 10 minutes', () => {
		vi.useFakeTimers();
		try {
			const entry = {
				id: 'i1',
				vaultId: 'v1',
				revision: 3,
				item: item('Alt', []),
			} as unknown as DecryptedItem;
			const draft = {
				account: { server: 'srv', userId: 'u1' },
				entry,
				item: item('Neu', []),
				vaultId: 'v1',
			};
			keepDraft(draft);
			expect(draftFor({ server: 'srv', userId: 'u1' })).toMatchObject(
				draft
			);
			expect(takeDraft({ server: 'srv', userId: 'u1' })).toMatchObject(
				draft
			);
			expect(takeDraft({ server: 'srv', userId: 'u1' })).toBeNull();

			keepDraft(draft);
			// Another account drops it.
			expect(draftFor({ server: 'srv', userId: 'u2' })).toBeNull();
			expect(draftFor({ server: 'srv', userId: 'u1' })).toBeNull();

			keepDraft(draft);
			vi.advanceTimersByTime(10 * 60_000 + 1);
			expect(takeDraft({ server: 'srv', userId: 'u1' })).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});
});
