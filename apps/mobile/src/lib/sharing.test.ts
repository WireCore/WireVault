import type { OwnedContactDto } from '@wirevault/client/lib/emergencyApi';
import type { Candidate } from '@wirevault/client/lib/shareRules';
import { describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import {
	accessLine,
	askingContacts,
	contactName,
	daysUntil,
	firstName,
} from './emergency';
import { matching } from './sharing';

describe('M-Eintrag-teilen', () => {
	it('finds candidates by name or address, any case', () => {
		const list: Candidate[] = [
			{
				type: 'member',
				id: 'm-ada',
				name: 'ada',
				email: 'ada@example.com',
				key: 'pk1',
			},
			{
				type: 'member',
				id: 'm-lene',
				name: 'lene',
				email: 'lene@example.com',
				key: null,
			},
			{
				type: 'team',
				id: 't-all',
				name: 'Alle Mitglieder',
				email: null,
				key: 'pk1',
			},
		];
		expect(matching(list, 'ADA').map((c) => c.name)).toEqual(['ada']);
		expect(matching(list, 'lene@').map((c) => c.name)).toEqual(['lene']);
		expect(matching(list, 'mitglieder').map((c) => c.name)).toEqual([
			'Alle Mitglieder',
		]);
		expect(matching(list, '  ')).toEqual([]);
	});
});

describe('M-Notfall', () => {
	const contact = (extra: Partial<OwnedContactDto>): OwnedContactDto => ({
		id: 'c',
		kind: 'view',
		waitDays: 7,
		state: 'ready',
		createdAt: '',
		acceptedAt: null,
		readyAt: null,
		requestedAt: null,
		waitEndsAt: null,
		rejectedAt: null,
		grantedAt: null,
		revokedAt: null,
		email: 'lene@example.com',
		grantee: null,
		ownerPin: null,
		stale: false,
		...extra,
	});

	it('shows the requests that wait, with the days left', () => {
		const asking = contact({
			id: 'a',
			state: 'requested',
			waitEndsAt: '2026-12-28T12:00:00Z',
			grantee: {
				userId: 'u',
				name: 'Lene Marquardt',
				email: 'lene@example.com',
				key: null,
			},
		});
		expect(askingContacts([contact({}), asking])).toEqual([asking]);
		expect(
			daysUntil(asking.waitEndsAt!, Date.parse('2026-12-23T13:00:00Z'))
		).toBe(5);
		expect(
			daysUntil(asking.waitEndsAt!, Date.parse('2026-12-29T00:00:00Z'))
		).toBe(0);
		expect(firstName(contactName(asking))).toBe('Lene');
		expect(contactName(contact({}))).toBe('lene@example.com');
		expect(firstName('lene@example.com')).toBe('lene@example.com');
	});

	it('words the kind and the wait as the board', () => {
		setLocale('de');
		expect(accessLine('view', 7)).toBe('Ansehen, 7 Tage Wartezeit');
		expect(accessLine('takeover', 1)).toBe('Übernehmen, 1 Tag Wartezeit');
	});
});
