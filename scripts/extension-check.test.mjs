import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storeProblems } from './extension-check.mjs';

const clean = JSON.stringify({ permissions: ['storage'] });

test('a clean build has no problems', () => {
	assert.deepEqual(storeProblems(clean, [{ name: 'a.js', text: 'x' }]), []);
});

test('host_permissions, localhost and the test route are found', () => {
	const bad = JSON.stringify({ host_permissions: ['http://localhost/*'] });
	assert.equal(storeProblems(bad, []).length, 2);
	assert.equal(
		storeProblems(clean, [{ name: 'a.js', text: "'wirevault:forms'" }])
			.length,
		1
	);
});

test('the development key is found', () => {
	assert.deepEqual(storeProblems(JSON.stringify({ key: 'MIIB' }), []), [
		'manifest has key',
	]);
});
