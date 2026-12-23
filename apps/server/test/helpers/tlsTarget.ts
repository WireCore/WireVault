import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/// A throwaway self-signed certificate (P-256, one day) for local https test
/// targets, made by `openssl`; `names` are subjectAltName entries such as
/// `DNS:localhost` or `IP:127.0.0.1`.
export function selfSigned(names: string[]) {
	const dir = mkdtempSync(join(tmpdir(), 'wv-tls-'));
	const key = join(dir, 'key.pem');
	const cert = join(dir, 'cert.pem');
	execFileSync('openssl', [
		'req',
		'-x509',
		'-newkey',
		'ec',
		'-pkeyopt',
		'ec_paramgen_curve:prime256v1',
		'-nodes',
		'-keyout',
		key,
		'-out',
		cert,
		'-days',
		'1',
		'-subj',
		'/CN=wirevault-test',
		'-addext',
		`subjectAltName=${names.join(',')}`,
	]);
	return { key: readFileSync(key), cert: readFileSync(cert) };
}
