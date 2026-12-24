// Writes what main.swift reads into the directory argv[2]: the extension's
// public suffix list (as the config plugin writes it) and tldts' registrable
// domain (src/lib/autofill.ts `registrable`) for every ASCII rule, bare and
// with one and two labels in front. Run in the mobile container.
/* eslint-disable security/detect-non-literal-fs-filename -- the output directory is the caller's argument */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { getDomain } from 'tldts';

const require = createRequire(import.meta.url);
const plugin = require('../../../plugins/withCredentialProvider.js');
const out = process.argv[2];
mkdirSync(out, { recursive: true });
const lines = plugin.publicSuffixes();
writeFileSync(path.join(out, 'public_suffixes.txt'), `${lines.join('\n')}\n`);
const hosts = new Set([
	'login.bank.example',
	'x.a.github.io',
	'a.www.ck',
	'foo.bar.kawasaki.jp',
	'a.city.kawasaki.jp',
	'localhost',
	'bank.co.uk',
]);
for (const line of lines) {
	const rule = line.replace(/^!/, '').replaceAll('*', 'w');
	if (!/^[a-z0-9_.-]+$/.test(rule)) continue;
	hosts.add(rule).add(`a.${rule}`).add(`a.b.${rule}`);
}
const registrable = (host) => {
	const domain = getDomain(host, { allowPrivateDomains: true });
	return domain?.includes('.') &&
		(host === domain || host.endsWith(`.${domain}`))
		? domain
		: '-';
};
const rows = [...hosts]
	// eslint-disable-next-line security/detect-unsafe-regex -- anchored, a fixed count of groups
	.filter((h) => !/^\d+(\.\d+){3}$/.test(h))
	.map((h) => `${h}\t${registrable(h)}`);
writeFileSync(path.join(out, 'hosts.tsv'), `${rows.join('\n')}\n`);
process.stdout.write(`${lines.length} rules, ${rows.length} hosts\n`);
