// Store-build assertions, used by extension-zip.mjs after the build.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Returns the problems found in a built manifest (text) and its script files
// ([{ name, text }]); an empty list means the build is store-clean.
export function storeProblems(manifestText, scripts) {
	const problems = [];
	const manifest = JSON.parse(manifestText);
	if ('host_permissions' in manifest)
		problems.push('manifest has host_permissions');
	// The development id's key (wxt.config.ts): the stores refuse it.
	if ('key' in manifest) problems.push('manifest has key');
	if (manifestText.includes('localhost'))
		problems.push('manifest mentions localhost');
	for (const { name, text } of scripts)
		if (text.includes('wirevault:forms'))
			problems.push(`${name} holds the e2e test route wirevault:forms`);
	return problems;
}

export function checkBuildDir(dir) {
	const scripts = [];
	const walk = (d) => {
		for (const e of readdirSync(d, { withFileTypes: true }))
			if (e.isDirectory()) walk(join(d, e.name));
			else if (e.name.endsWith('.js'))
				scripts.push({
					name: join(d, e.name),
					text: readFileSync(join(d, e.name), 'utf8'),
				});
	};
	walk(dir);
	return storeProblems(
		readFileSync(join(dir, 'manifest.json'), 'utf8'),
		scripts
	);
}
