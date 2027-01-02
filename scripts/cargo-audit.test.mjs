import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAudit } from './audit.mjs';
import { fromCargo } from './cargo-audit.mjs';

const allowlist = [
	{
		id: 'RUSTSEC-2026-0724:zbus@5',
		package: 'zbus',
		reason: 'r',
		expires: '2027-03-31',
	},
];

const check = (today, ...found) =>
	checkAudit(
		fromCargo({
			vulnerabilities: {
				list: found.map(([id, name, version]) => ({
					advisory: { id, title: 't' },
					package: { name, version },
				})),
			},
		}),
		allowlist,
		today
	).failures;
const zbus5 = ['RUSTSEC-2026-0724', 'zbus', '5.19.0'];

test('the allowed zbus 5 passes until its date', () => {
	assert.deepEqual(check('2027-03-31', zbus5), []);
	assert.match(check('2027-04-01', zbus5)[0], /expired/);
});

test('the same advisory in another major version fails', () => {
	const failures = check('2026-12-28', zbus5, [zbus5[0], 'zbus', '6.8.0']);
	assert.equal(failures.length, 1);
	assert.match(failures[0], /zbus 6\.8\.0/);
});

test('any other advisory fails', () => {
	assert.equal(
		check('2026-12-28', zbus5, ['RUSTSEC-2026-9999', 'zbus', '5.19.0'])
			.length,
		1
	);
});
