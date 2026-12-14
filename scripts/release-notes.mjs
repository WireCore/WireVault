// Prints the release notes for `<version>`: its CHANGELOG.md section plus pull commands, the desktop install link and the CLI note. Exit 1 if there is no section.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Text of the "## [version]" section without its heading, or undefined.
export function changelogSection(changelog, version) {
	const lines = changelog.split('\n');
	const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
	if (start === -1) return undefined;
	const end = lines.findIndex((l, i) => i > start && l.startsWith('## ['));
	return lines
		.slice(start + 1, end === -1 ? undefined : end)
		.join('\n')
		.trim();
}

export function releaseNotes(changelog, version) {
	const section = changelogSection(changelog, version);
	if (!section) return undefined;
	return `${section}

**Docker:** \`docker pull wirecore/wirevault:${version}\` or \`docker pull ghcr.io/wirecore/wirevault:${version}\`. Setup: [docs/self-hosting.md](https://github.com/WireCore/WireVault/blob/${version}/docs/self-hosting.md)

**Desktop app:** the installers below are not code-signed yet; how to install them: [docs/desktop.md](https://github.com/WireCore/WireVault/blob/${version}/docs/desktop.md)

**CLI:** the \`wirevault-${version}-<platform>\` binaries below, not code-signed yet: [docs/cli.md](https://github.com/WireCore/WireVault/blob/${version}/docs/cli.md). Update the desktop app and the CLI together: the CLI's desktop mode needs the desktop app of the same release.
`;
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const version = process.argv[2];
	const root = join(dirname(fileURLToPath(import.meta.url)), '..');
	const notes =
		version &&
		releaseNotes(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), version);
	if (!notes) {
		console.error(`no CHANGELOG.md section for "${version ?? ''}"`);
		process.exit(1);
	}
	process.stdout.write(notes);
}
