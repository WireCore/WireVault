import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAudit } from './audit.mjs';

const adv = (id, severity, name = 'pkg') => ({
	source: 1,
	name,
	title: `t ${id}`,
	url: `https://github.com/advisories/${id}`,
	severity,
});
const audit = (...via) => ({ vulnerabilities: { pkg: { via } } });
const entry = (id, expires = '2099-01-01') => ({
	id,
	package: 'pkg',
	reason: 'r',
	expires,
});
const today = '2026-12-27';

test('an unlisted high fails', () => {
	const r = checkAudit(audit(adv('GHSA-a', 'high')), [], today);
	assert.equal(r.failures.length, 1);
	assert.match(r.failures[0], /GHSA-a/);
});

test('a listed high passes', () => {
	const r = checkAudit(
		audit(adv('GHSA-a', 'high')),
		[entry('GHSA-a')],
		today
	);
	assert.deepEqual(r.failures, []);
	assert.equal(r.matched.length, 1);
});

test('an expired entry fails', () => {
	const r = checkAudit(
		audit(adv('GHSA-a', 'high')),
		[entry('GHSA-a', '2026-12-01')],
		today
	);
	assert.equal(r.failures.length, 1);
	assert.match(r.failures[0], /expired/);
});

test('a moderate does not fail', () => {
	const r = checkAudit(audit(adv('GHSA-a', 'moderate')), [], today);
	assert.deepEqual(r.failures, []);
});

test('a stale entry only warns', () => {
	const r = checkAudit(audit(), [entry('GHSA-gone')], today);
	assert.deepEqual(r.failures, []);
	assert.equal(r.warnings.length, 1);
});

test('a package that is only vulnerable via another is not reported itself', () => {
	const r = checkAudit(
		{
			vulnerabilities: {
				top: { via: ['pkg'] },
				pkg: { via: [adv('GHSA-a', 'high')] },
			},
		},
		[entry('GHSA-a')],
		today
	);
	assert.deepEqual(r.failures, []);
});
