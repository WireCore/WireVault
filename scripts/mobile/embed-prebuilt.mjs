// Stands in for `expo export:embed` in the release build of
// scripts/mobile/android.sh: Gradle calls it with export:embed's arguments,
// and it copies the bundle, its source map and assets that the container
// made (the Windows folder has no workspace packages to bundle from).
// Gradle then compiles the bundle to Hermes bytecode as usual. Everything
// else Gradle runs with node (the libraries' codegen) runs unchanged.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (!args.includes('export:embed')) {
	const run = spawnSync(process.execPath, args, { stdio: 'inherit' });
	process.exit(run.status ?? 1);
}
const arg = (name) => {
	const at = args.indexOf(name);
	return at < 0 ? undefined : args[at + 1];
};
const copy = (name, to) => {
	if (!to) return;
	fs.mkdirSync(path.dirname(to), { recursive: true });
	fs.copyFileSync(path.join(import.meta.dirname, name), to);
};
copy('index.android.bundle', arg('--bundle-output'));
copy('index.android.bundle.map', arg('--sourcemap-output'));
const assets = arg('--assets-dest');
if (assets)
	fs.cpSync(path.join(import.meta.dirname, 'res'), assets, {
		recursive: true,
	});
