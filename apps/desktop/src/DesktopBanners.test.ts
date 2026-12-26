import { afterEach, beforeEach, expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { bannerSlot } from '@web/components/layout/bannerSlot';
import DesktopBanners from './DesktopBanners.vue';
import { i18n } from './i18n';
import { offline } from './offline';

beforeEach(() => {
	setActivePinia(createPinia());
	i18n.global.locale.value = 'de';
	offline.value = true;
});
afterEach(() => {
	offline.value = false;
	bannerSlot.value = null;
	document.body.innerHTML = '';
});

const mountIt = (to: HTMLElement) =>
	mount(DesktopBanners, { attachTo: to, global: { plugins: [i18n] } });

test('the notices sit in the frame below its header, in place where no frame shows', () => {
	const page = document.createElement('div');
	document.body.append(page);
	mountIt(page);
	expect(page.querySelector('[data-testid="offline"]')).not.toBeNull();

	const frame = document.createElement('main');
	const slot = document.createElement('div');
	frame.append(slot);
	document.body.append(frame);
	bannerSlot.value = slot;
	const inFrame = document.createElement('div');
	document.body.append(inFrame);
	mountIt(inFrame);
	expect(slot.querySelector('[data-testid="offline"]')).not.toBeNull();
	expect(inFrame.querySelector('[data-testid="offline"]')).toBeNull();
});
