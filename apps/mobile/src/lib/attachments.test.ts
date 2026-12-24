import { beforeEach, describe, expect, it, vi } from 'vitest';

// "Anhang laden": the blocks reach the file one by one while the core opens
// them; only a file the core verified is shared, a failed one is deleted.

const events = vi.hoisted(() => [] as string[]);
const finish = vi.hoisted(() => ({ fails: false }));
const BLOCK = vi.hoisted(() => 1024 * 1024 + 40);

vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: {
		openAttachmentMeta: async () => ({
			fileKeyHandle: 7,
			name: '../codes.txt',
			mime: 'text/plain',
			size: 3,
		}),
		fileReaderOpen: async () => 1,
		// One plain byte per sealed block, named by its first byte.
		fileReaderPush: async (_id: number, sealed: Uint8Array) => {
			events.push(`open ${sealed[0]} (${sealed.length})`);
			return new Uint8Array([sealed[0]]);
		},
		fileStreamFinish: async () => {
			events.push('finish');
			if (finish.fails) throw new Error('DECRYPT_FAILED');
		},
		fileStreamFree: async () => void events.push('free'),
		releaseKey: async () => void events.push('release'),
	},
}));
// Three sealed blocks, the last one short, arriving in uneven chunks.
vi.mock('@wirevault/client/lib/attachmentApi', () => ({
	SEALED_BLOCK: BLOCK,
	getAttachment: async () => {
		const bytes = new Uint8Array(2 * BLOCK + 10);
		bytes[0] = 1;
		bytes[BLOCK] = 2;
		bytes[2 * BLOCK] = 3;
		const chunks = [700_000, 1_500_000, bytes.length - 2_200_000];
		let at = 0;
		return new Response(
			new ReadableStream({
				pull(controller) {
					const size = chunks.shift();
					if (size === undefined) return controller.close();
					controller.enqueue(bytes.slice(at, (at += size)));
				},
			})
		);
	},
}));
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => ({
		attachments: new Map([
			[
				'i1',
				[
					{
						id: 'a1',
						sealed: {
							size: 2 * BLOCK + 10,
							meta: 'm',
							itemKeyVersion: 1,
						},
					},
				],
			],
		]),
		transferContext: () => ({
			itemKeys: new Map([['i1', { handle: 9, version: 1 }]]),
		}),
	}),
}));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({
		withProof: <T>(action: () => Promise<T>) => action(),
	}),
}));
vi.mock('expo-file-system', () => {
	class Directory {
		exists = true;
		delete = () => void events.push('delete folder');
	}
	class File {
		uri = 'file:///cache/attachments/x';
		constructor(
			_dir: unknown,
			public name: string
		) {}
		create = () => void events.push(`create ${this.name}`);
		open = () => ({
			writeBytes: async (bytes: Uint8Array) =>
				void events.push(`write ${bytes[0]}`),
			close: () => void events.push('close'),
		});
	}
	return { Directory, File, FileMode: { WriteOnly: 'w' }, Paths: {} };
});
vi.mock('expo-sharing', () => ({
	shareAsync: async () => void events.push('share'),
}));

import { safeName, shareAttachment } from './attachments';

beforeEach(() => {
	events.length = 0;
	finish.fails = false;
});

describe('shareAttachment', () => {
	it('writes each block as the core opens it, and shares only after the check', async () => {
		await shareAttachment('i1', 'a1');
		expect(events).toEqual([
			'delete folder',
			'create codes.txt',
			`open 1 (${BLOCK})`,
			'write 1',
			`open 2 (${BLOCK})`,
			'write 2',
			'open 3 (10)',
			'write 3',
			'finish',
			'close',
			'release',
			'share',
			'delete folder',
		]);
	});

	it('deletes the file and shares nothing when the stream does not check out', async () => {
		finish.fails = true;
		await expect(shareAttachment('i1', 'a1')).rejects.toThrow(
			'DECRYPT_FAILED'
		);
		expect(events).not.toContain('share');
		expect(events.slice(-1)).toEqual(['delete folder']);
	});

	it('keeps names to one file in the cache', () => {
		expect(safeName('../codes.txt')).toBe('codes.txt');
		expect(safeName('a\u202Etxt.exe')).toBe('atxt.exe');
		expect(safeName('')).toBe('attachment');
	});
});
