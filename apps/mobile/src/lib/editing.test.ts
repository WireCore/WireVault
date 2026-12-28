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
	folderChoice,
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

	it('folder choice: what counts as a change and what a save sends', () => {
		const at = (
			chosen: string | null | undefined,
			over: Partial<{ own: boolean; isNew: boolean; off: boolean }> = {}
		) => {
			const { counts, sent } = folderChoice(chosen, [{ id: 'f1' }], {
				own: true,
				isNew: false,
				off: false,
				...over,
			});
			return [counts, sent];
		};
		expect(at('f1')).toEqual(['f1', 'f1']);
		expect(at(null)).toEqual([null, null]);
		expect(at(undefined)).toEqual([undefined, undefined]);
		// Deleted elsewhere: the entry stays where it lies; in another vault
		// or as a new one it goes to the top level.
		expect(at('gone')).toEqual([undefined, undefined]);
		expect(at('gone', { own: false })).toEqual([null, null]);
		expect(at('gone', { isNew: true })).toEqual([null, null]);
		// Offline nothing is sent, but an existing entry's choice is kept.
		expect(at('f1', { off: true })).toEqual(['f1', undefined]);
		expect(at('f1', { off: true, isNew: true })).toEqual([
			undefined,
			undefined,
		]);
	});

	describe('saveAndMove: the entry, then its vault, then its folder', () => {
		const entry: DecryptedItem = {
			id: 'i1',
			vaultId: 'v1',
			revision: 3,
			item: item('Alt', []),
			deletedAt: null,
			updatedAt: '2026-01-01T00:00:00Z',
		};
		const edited = item('Neu', []);
		/// A store that keeps the entry and its place; `calls`: what went out.
		function store(place: string | null = null) {
			const calls: string[] = [];
			const items = new Map([[entry.id, entry]]);
			let folder = place;
			const s = {
				items,
				placeOf: () => folder,
				save: vi.fn<
					(draft: DecryptedItem, base: ItemJs) => Promise<SavedItem>
				>(async (draft) => {
					calls.push(`save ${draft.vaultId}`);
					const saved = { ...draft, revision: draft.revision + 1 };
					items.set(saved.id, saved);
					return saved;
				}),
				moveToVault: vi.fn<
					(
						id: string,
						vaultId: string,
						folderId: string | null
					) => Promise<void>
				>(async (id, vaultId, folderId) => {
					calls.push(`move ${vaultId} ${folderId}`);
					const e = items.get(id)!;
					items.set(id, { ...e, vaultId, revision: e.revision + 1 });
					folder = folderId;
				}),
				placeItem: vi.fn<
					(id: string, folderId: string | null) => Promise<void>
				>(async (_, folderId) => {
					calls.push(`place ${folderId}`);
					folder = folderId;
				}),
			};
			return { ...s, calls };
		}
		/// The editor: what it stands on after each try.
		function editor(s: ReturnType<typeof store>, start = entry) {
			let at = start;
			return {
				at: () => at,
				save: (
					next: ItemJs,
					vaultId: string,
					folderId?: string | null
				) =>
					saveAndMove(s, at, next, vaultId, folderId, (saved) => {
						at = saved;
					}),
			};
		}

		it('only the folder changed: no new version of the entry', async () => {
			const s = store();
			await editor(s).save(entry.item, 'v1', 'f1');
			expect(s.calls).toEqual(['place f1']);
		});

		it('leaves the place alone unless it was chosen and differs', async () => {
			const s = store('f1');
			await editor(s).save(entry.item, 'v1');
			await editor(s).save(entry.item, 'v1', 'f1');
			expect(s.calls).toEqual([]);
			await editor(s).save(entry.item, 'v1', null);
			expect(s.calls).toEqual(['place null']);
		});

		it('another vault with a folder is one move', async () => {
			const s = store('f1');
			await editor(s).save(edited, 'v2', 'g1');
			expect(s.calls).toEqual(['save v1', 'move v2 g1']);
		});

		it('after a failed move stands on the saved item, so saving again only moves', async () => {
			const s = store();
			const e = editor(s);
			s.moveToVault.mockRejectedValueOnce(new TypeError('offline'));
			await expect(e.save(edited, 'v2')).rejects.toThrow('offline');
			expect(s.save.mock.calls[0][1]).toEqual(entry.item);
			expect(e.at()).toMatchObject({
				revision: 4,
				vaultId: 'v1',
				item: edited,
			});
			await e.save(edited, 'v2');
			expect(s.save).toHaveBeenCalledTimes(1);
			expect(s.moveToVault).toHaveBeenLastCalledWith('i1', 'v2', null);
		});

		it('moved but not placed: stands in the new vault, saving again only places', async () => {
			const s = store('f1');
			const e = editor(s);
			s.moveToVault.mockImplementationOnce(async () => {
				s.items.set('i1', {
					...s.items.get('i1')!,
					vaultId: 'v2',
					revision: 5,
				});
				throw new Error('MOVE_PLACE_FAILED');
			});
			await expect(e.save(edited, 'v2', 'g1')).rejects.toThrow(
				'MOVE_PLACE_FAILED'
			);
			expect(e.at()).toMatchObject({ vaultId: 'v2', revision: 5 });
			await e.save(edited, 'v2', 'g1');
			expect(s.calls).toEqual(['save v1', 'place g1']);
		});

		it('a new entry goes into the chosen vault and moves nothing', async () => {
			const s = store();
			await editor(s, { ...entry, revision: 0 }).save(edited, 'v2');
			expect(s.calls).toEqual(['save v2']);
		});

		it('the connection breaks before the folder: saved, and a second try makes no second entry', async () => {
			const s = store();
			const e = editor(s, { ...entry, revision: 0 });
			const lost = new Error('ORGANIZE_OFFLINE');
			s.placeItem.mockRejectedValueOnce(lost);
			await expect(e.save(edited, 'v1', 'f1')).rejects.toMatchObject({
				message: 'MOVE_PLACE_FAILED',
				cause: lost,
			});
			expect(e.at().revision).toBe(1);
			await e.save(edited, 'v1', 'f1');
			expect(s.calls).toEqual(['save v1', 'place f1']);
		});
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
