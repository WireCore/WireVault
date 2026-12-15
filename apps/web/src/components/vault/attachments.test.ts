import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { de, en } from '../../locales';

const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: {} }));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
const saved = vi.hoisted(() => ({ saveFile: vi.fn() }));
vi.mock('../../lib/transfer', () => saved);

import AttachmentList from './AttachmentList.vue';
import {
	useItemsStore,
	type Attachment,
	type DecryptedItem,
} from '@wirevault/client/stores/items';

const entry: DecryptedItem = {
	id: 'i1',
	vaultId: 'v1',
	revision: 1,
	item: { type: 'note', templateVersion: 1, title: 'Note', sections: [] },
	deletedAt: null,
	updatedAt: '2026-12-15T00:00:00Z',
};
const attachment = (over: Partial<Attachment> = {}): Attachment => ({
	id: 'a1',
	createdAt: '2026-12-15T00:00:00Z',
	name: 'deploy.pem',
	size: 1536,
	mime: 'application/x-pem-file',
	sealed: { size: 1576, meta: 'm', itemKeyVersion: 1 },
	...over,
});

let urls: string[];
const created = vi.fn((blob: Blob) => {
	void blob;
	urls.push(`blob:test/${urls.length + 1}`);
	return urls.at(-1)!;
});
const revoked = vi.fn((url: string) => void url);
beforeEach(() => {
	vi.clearAllMocks();
	setActivePinia(createPinia());
	urls = [];
	URL.createObjectURL = created;
	URL.revokeObjectURL = revoked;
});
afterEach(() => document.body.replaceChildren());

const mountList = (writable = true, locale = 'en') =>
	mount(AttachmentList, {
		props: { entry, writable },
		attachTo: document.body,
		global: {
			plugins: [
				createI18n({ legacy: false, locale, messages: { en, de } }),
			],
		},
	});

test('lists name and size; download saves the verified file under its name', async () => {
	const items = useItemsStore();
	items.attachments.set('i1', [attachment()]);
	const file = new Blob(['-----BEGIN-----']);
	const download = vi
		.spyOn(items, 'downloadAttachment')
		.mockResolvedValue({ name: 'deploy.pem', mime: 'x', data: file });
	const wrapper = mountList();
	expect(wrapper.text()).toContain('deploy.pem');
	expect(wrapper.text()).toContain('1.5 kB');
	// Not an image or plain text: no preview.
	expect(wrapper.find('[data-testid=attachment-preview]').exists()).toBe(
		false
	);
	await wrapper.get('[data-testid=attachment-download]').trigger('click');
	await flushPromises();
	expect(download).toHaveBeenCalledWith('i1', 'a1', expect.any(Function));
	expect(saved.saveFile).toHaveBeenCalledWith('deploy.pem', file);
});

test('a file dropped on the list is uploaded with its name; progress shows while it runs', async () => {
	const items = useItemsStore();
	let finish: () => void = () => {};
	const upload = vi
		.spyOn(items, 'uploadAttachment')
		.mockImplementation(async (_id, _file, _name, progress) => {
			progress?.('sealing', 0.5);
			await new Promise<void>((resolve) => (finish = resolve));
			return attachment();
		});
	const wrapper = mountList();
	const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
	await wrapper
		.get('[data-testid=attachments]')
		.trigger('drop', { dataTransfer: { files: [file] } });
	await flushPromises();
	expect(upload).toHaveBeenCalledWith(
		'i1',
		file,
		'hello.txt',
		expect.any(Function)
	);
	expect(wrapper.text()).toContain('Encrypting hello.txt');
	finish();
	await flushPromises();
	expect(wrapper.find('[data-testid=attachment-progress]').exists()).toBe(
		false
	);
});

test('a file too large for the server says the limit; quota and data vault refusals say what happened', async () => {
	const items = useItemsStore();
	const upload = vi.spyOn(items, 'uploadAttachment');
	const wrapper = mountList();
	const drop = async () => {
		await wrapper.get('[data-testid=attachments]').trigger('drop', {
			dataTransfer: { files: [new File(['x'], 'x.bin')] },
		});
		await flushPromises();
		return wrapper.get('[data-testid=attachment-error]').text();
	};
	upload.mockRejectedValueOnce(
		Object.assign(new Error('ATTACHMENT_TOO_LARGE'), {
			limit: 25 * 1024 * 1024,
		})
	);
	expect(await drop()).toBe(
		'The file is too large. This server takes attachments up to 25 MB.'
	);
	const refused = (code: string, status: number) =>
		Object.assign(new Error(code), { code, status });
	upload.mockRejectedValueOnce(refused('SN-QUOTA', 409));
	expect(await drop()).toBe(en.errors['SN-QUOTA']);
	upload.mockRejectedValueOnce(refused('SN-SIZE', 413));
	expect(await drop()).toBe(en.errors['SN-SIZE']);
	upload.mockRejectedValueOnce(refused('DV-OP', 403));
	expect(await drop()).toBe(en.errors['DV-OP']);
});

test('read only: no upload and no delete, and a drop does nothing', async () => {
	const items = useItemsStore();
	items.attachments.set('i1', [attachment()]);
	const upload = vi.spyOn(items, 'uploadAttachment');
	const wrapper = mountList(false, 'de');
	expect(wrapper.find('[data-testid=attachment-add]').exists()).toBe(false);
	expect(wrapper.find('[data-testid=attachment-delete]').exists()).toBe(
		false
	);
	await wrapper.get('[data-testid=attachments]').trigger('drop', {
		dataTransfer: { files: [new File(['x'], 'x')] },
	});
	expect(upload).not.toHaveBeenCalled();
	expect(wrapper.text()).toContain(de.attachments.download);
});

test('an image previews from memory and its object URL goes when the preview closes; SVG never previews', async () => {
	const items = useItemsStore();
	items.attachments.set('i1', [
		attachment({ id: 'png', name: 'shot.png', mime: 'image/png' }),
		attachment({ id: 'svg', name: 'logo.svg', mime: 'image/svg+xml' }),
		attachment({ id: 'txt', name: 'notes.txt', mime: 'text/plain' }),
	]);
	vi.spyOn(items, 'downloadAttachment').mockImplementation(
		async (_i, id) => ({
			name: id,
			mime: '',
			data: new Blob([id === 'txt' ? 'line one' : 'png-bytes']),
		})
	);
	const wrapper = mountList();
	const previews = wrapper.findAll('[data-testid=attachment-preview]');
	// png and txt; not the SVG.
	expect(previews).toHaveLength(2);
	await previews[0].trigger('click');
	await flushPromises();
	const image = document.querySelector<HTMLImageElement>(
		'[data-testid=attachment-image]'
	);
	expect(image?.getAttribute('src')).toBe(urls[0]);
	await previews[1].trigger('click');
	await flushPromises();
	// The image's URL went with the image.
	expect(revoked).toHaveBeenCalledWith(urls[0]);
	expect(
		document.querySelector('[data-testid=attachment-text]')?.textContent
	).toBe('line one');
	wrapper.unmount();
	expect(created).toHaveBeenCalledTimes(1);
});

test('delete asks first', async () => {
	const items = useItemsStore();
	items.attachments.set('i1', [attachment()]);
	const remove = vi
		.spyOn(items, 'deleteAttachment')
		.mockResolvedValue(undefined);
	const wrapper = mountList();
	ui.confirm.mockResolvedValueOnce(false);
	await wrapper.get('[data-testid=attachment-delete]').trigger('click');
	await flushPromises();
	expect(remove).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await wrapper.get('[data-testid=attachment-delete]').trigger('click');
	await flushPromises();
	expect(remove).toHaveBeenCalledWith('i1', 'a1');
});

test('a preview that arrives after the list is gone creates no object URL', async () => {
	const items = useItemsStore();
	items.attachments.set('i1', [
		attachment({ id: 'png', name: 'shot.png', mime: 'image/png' }),
	]);
	let arrive: () => void = () => {};
	vi.spyOn(items, 'downloadAttachment').mockImplementation(
		() =>
			new Promise((resolve) => {
				arrive = () =>
					resolve({
						name: 'shot.png',
						mime: '',
						data: new Blob(['x']),
					});
			})
	);
	const wrapper = mountList();
	await wrapper.get('[data-testid=attachment-preview]').trigger('click');
	wrapper.unmount();
	arrive();
	await flushPromises();
	expect(created).not.toHaveBeenCalled();
});
