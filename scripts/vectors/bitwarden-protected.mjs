// Independent (Node crypto only) implementation of the Bitwarden password-protected
// export format, used to generate and cross-check the import fixtures.
//   node scripts/vectors/bitwarden-protected.mjs make <out.json>            Argon2id fixture
//   node scripts/vectors/bitwarden-protected.mjs decrypt <file.json> <pw>   prints the plaintext
// Format: key = PBKDF2-SHA256(pw, salt-utf8, iters) or Argon2id(pw, SHA-256(salt-utf8),
// m = kdfMemory MiB * 1024 KiB, t = iters, p); stretched with HKDF-Expand "enc"/"mac";
// EncString 2.<iv>|<ct>|<mac>, MAC = HMAC-SHA256(macKey, iv || ct), AES-256-CBC + PKCS7.
import {
	argon2Sync,
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	pbkdf2Sync,
	randomUUID,
	timingSafeEqual,
} from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const expand = (prk, info) =>
	createHmac('sha256', prk)
		.update(Buffer.concat([Buffer.from(info), Buffer.from([1])]))
		.digest();

export function deriveKeys(password, file) {
	const salt = Buffer.from(file.salt, 'utf8');
	const pw = Buffer.from(password, 'utf8');
	const key =
		file.kdfType === 0
			? pbkdf2Sync(pw, salt, file.kdfIterations, 32, 'sha256')
			: argon2Sync('argon2id', {
					message: pw,
					nonce: createHash('sha256').update(salt).digest(),
					memory: file.kdfMemory * 1024,
					passes: file.kdfIterations,
					parallelism: file.kdfParallelism,
					tagLength: 32,
				});
	return { enc: expand(key, 'enc'), mac: expand(key, 'mac') };
}

export function encrypt({ enc, mac }, plaintext, iv) {
	const c = createCipheriv('aes-256-cbc', enc, iv);
	const ct = Buffer.concat([c.update(plaintext), c.final()]);
	const tag = createHmac('sha256', mac).update(iv).update(ct).digest();
	return `2.${iv.toString('base64')}|${ct.toString('base64')}|${tag.toString('base64')}`;
}

export function decrypt({ enc, mac }, encString) {
	const [iv, ct, tag] = encString
		.slice(2)
		.split('|')
		.map((p) => Buffer.from(p, 'base64'));
	const want = createHmac('sha256', mac).update(iv).update(ct).digest();
	if (!timingSafeEqual(want, tag)) throw new Error('MAC mismatch');
	const d = createDecipheriv('aes-256-cbc', enc, iv);
	return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'make') {
	const password = 'correct horse battery';
	const file = {
		encrypted: true,
		passwordProtected: true,
		salt: 'dGVzdC1zYWx0LWFyZ29uMmlk',
		kdfType: 1,
		kdfIterations: 3,
		kdfMemory: 16,
		kdfParallelism: 2,
	};
	const keys = deriveKeys(password, file);
	const plain = {
		encrypted: false,
		folders: [{ id: 'f1', name: 'Work/Email' }],
		items: [
			{
				id: 'i1',
				folderId: 'f1',
				type: 1,
				name: 'Mail',
				favorite: true,
				login: {
					username: 'me@example.com',
					password: 's3cret-é',
					uris: [{ uri: 'https://mail.example.com' }],
				},
			},
			{ id: 'i2', folderId: null, type: 2, name: 'Note', notes: 'hello' },
		],
	};
	const iv = (n) => Buffer.alloc(16, n);
	file.encKeyValidation_DO_NOT_EDIT = encrypt(
		keys,
		Buffer.from(randomUUID()),
		iv(1)
	);
	file.data = encrypt(keys, Buffer.from(JSON.stringify(plain)), iv(2));
	writeFileSync(a, JSON.stringify(file, null, 2) + '\n');
} else if (cmd === 'decrypt') {
	const file = JSON.parse(readFileSync(a, 'utf8'));
	console.log(decrypt(deriveKeys(b, file), file.data));
} else {
	console.error('usage: make <out.json> | decrypt <file.json> <password>');
	process.exit(1);
}
