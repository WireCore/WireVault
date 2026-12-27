// Runs `npm audit --omit=dev` and fails on every high or critical advisory
// that is not on the allowlist below. Entries expire; see docs/releasing.md.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// id: GitHub advisory id (the via[].url of `npm audit --json`).
export const ALLOWLIST = [
	{
		id: 'GHSA-42h4-gpjh-8xhf',
		package: 'domutils',
		reason: 'react-native-svg chain (domutils, css-select, css-what), no fix available; the mobile app only renders its own bundled SVGs',
		expires: '2027-03-31',
	},
	{
		id: 'GHSA-67qx-9g9r-35qr',
		package: 'domutils',
		reason: 'react-native-svg chain (domutils, css-select, css-what), no fix available; the mobile app only renders its own bundled SVGs',
		expires: '2027-03-31',
	},
	{
		id: 'GHSA-f763-mv98-7rv9',
		package: 'mysql2',
		reason: 'Prisma chain, fixed only by Prisma 8; SQL injection needs the NO_BACKSLASH_ESCAPES SQL mode, which nothing in the repo (server, Prisma, compose files, .docker, docs) sets',
		expires: '2027-02-28',
	},
	{
		id: 'GHSA-7589-6fvf-x4pw',
		package: 'effect',
		reason: 'Prisma chain (prisma, @prisma/config), fixed only by Prisma 8; ReDoS in the config tooling, not reachable at runtime',
		expires: '2027-02-28',
	},
];

const BLOCKING = new Set(['high', 'critical']);

// Pure: audit is the parsed `npm audit --json`, today an ISO date.
export function checkAudit(audit, allowlist, today) {
	const found = new Map(); // advisory id -> { id, package, severity, title }
	for (const vuln of Object.values(audit.vulnerabilities ?? {})) {
		for (const via of vuln.via) {
			if (typeof via === 'string') continue; // resolved at the root advisory
			const id = via.url.split('/').pop();
			found.set(id, {
				id,
				package: via.name,
				severity: via.severity,
				title: via.title,
			});
		}
	}
	const failures = [];
	const warnings = [];
	const matched = [];
	const listed = new Set(allowlist.map((e) => e.id));
	for (const e of allowlist) {
		if (!found.has(e.id)) {
			warnings.push(
				`stale allowlist entry ${e.id} (${e.package}): no longer found, remove it`
			);
		} else if (e.expires < today) {
			failures.push(
				`allowlist entry ${e.id} (${e.package}) expired on ${e.expires}`
			);
		} else {
			matched.push(
				`${e.id} (${e.package}) until ${e.expires}: ${e.reason}`
			);
		}
	}
	for (const f of found.values()) {
		if (BLOCKING.has(f.severity) && !listed.has(f.id)) {
			failures.push(`${f.severity} ${f.id} in ${f.package}: ${f.title}`);
		}
	}
	return { failures, warnings, matched };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	let out;
	try {
		out = execFileSync('npm', ['audit', '--omit=dev', '--json'], {
			encoding: 'utf8',
			maxBuffer: 64 * 1024 * 1024,
		});
	} catch (e) {
		out = e.stdout; // npm audit exits 1 when it finds anything
		if (!out) throw e;
	}
	const { failures, warnings, matched } = checkAudit(
		JSON.parse(out),
		ALLOWLIST,
		new Date().toISOString().slice(0, 10)
	);
	for (const m of matched) console.log(`allowed: ${m}`);
	for (const w of warnings) console.warn(`warning: ${w}`);
	for (const f of failures) console.error(`FAIL: ${f}`);
	process.exit(failures.length ? 1 : 0);
}
