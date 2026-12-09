import { readFileSync } from 'node:fs';

/// Problems found while reading the environment, reported together by
/// `assertConfig` (lib/config.ts) instead of aborting on the first one.
export const envProblems: string[] = [];

/// A secret from the environment: the content of the file named in
/// `<NAME>_FILE` if that is set (Docker and Kubernetes secrets), else
/// `<NAME>` itself. Surrounding whitespace, such as the newline most files
/// end with, is dropped. If both are set, the file wins, with a warning. An
/// unreadable or empty file is recorded in `envProblems` (path only, never
/// content) and yields `undefined`.
export function secret(name: string): string | undefined {
	// `name` is a constant from globals.ts, the path comes from the operator.
	const file = process.env[`${name}_FILE`];
	// eslint-disable-next-line security/detect-object-injection
	const direct = process.env[name];
	if (!file) return direct || undefined;
	if (direct) {
		process.stderr.write(
			`warning: ${name} and ${name}_FILE are both set, using ${name}_FILE\n`
		);
	}
	try {
		// eslint-disable-next-line security/detect-non-literal-fs-filename
		const value = readFileSync(file, 'utf8').trim();
		if (value) return value;
		envProblems.push(`${name}_FILE ${file} is empty`);
	} catch {
		envProblems.push(`${name}_FILE ${file} cannot be read`);
	}
	return undefined;
}
