// Runs `cargo audit` and fails on every vulnerability that is not on the
// allowlist below. Entries expire; see docs/releasing.md.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkAudit } from './audit.mjs';

// id: advisory, crate and major version, so another major still fails.
export const ALLOWLIST = [
	{
		id: 'RUSTSEC-2026-0724:zbus@5',
		package: 'zbus',
		reason: 'fixed only in zbus 6.9, the Tauri plugins and the keyring crates still need 5; a local user can cut the Linux desktop app off the system bus, which then locks and connects again (lockwatch.rs)',
		expires: '2027-03-31',
	},
];

// The shape checkAudit reads. RustSec often gives no severity: all block.
export function fromCargo(report) {
	const via = report.vulnerabilities.list.map(
		({ advisory, package: { name, version } }) => ({
			name,
			title: `${advisory.title} (${name} ${version})`,
			url: `${advisory.id}:${name}@${version.split('.')[0]}`,
			severity: 'high',
		})
	);
	return { vulnerabilities: { cargo: { via } } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	let out;
	try {
		out = execFileSync('cargo', ['audit', '--json'], {
			encoding: 'utf8',
			maxBuffer: 64 * 1024 * 1024,
		});
	} catch (e) {
		out = e.stdout; // cargo audit exits 1 when it finds anything
		if (!out) throw e;
	}
	const { failures, warnings, matched } = checkAudit(
		fromCargo(JSON.parse(out)),
		ALLOWLIST,
		new Date().toISOString().slice(0, 10)
	);
	for (const m of matched) console.log(`allowed: ${m}`);
	for (const w of warnings) console.warn(`warning: ${w}`);
	for (const f of failures) console.error(`FAIL: ${f}`);
	process.exit(failures.length ? 1 : 0);
}
