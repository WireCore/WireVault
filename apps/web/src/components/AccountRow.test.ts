import { beforeEach, expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { useSessionStore } from '@wirevault/client/stores/session';
import AccountRow from './AccountRow.vue';

beforeEach(() => setActivePinia(createPinia()));

const lines = () =>
	mount(AccountRow)
		.findAll('span.truncate')
		.map((l) => l.text());

test('the second line is the host when the host knows it, else the email when it differs from the name', () => {
	const store = useSessionStore();
	store.user = {
		id: 'u',
		email: 'a@x.example',
		name: 'Jona',
		host: 'v.example',
	};
	expect(lines()).toEqual(['Jona', 'v.example']);
	store.user = { id: 'u', email: 'a@x.example', name: 'Jona' };
	expect(lines()).toEqual(['Jona', 'a@x.example']);
	store.user = { id: 'u', email: 'a@x.example', name: 'a@x.example' };
	expect(lines()).toEqual(['a@x.example']);
});
