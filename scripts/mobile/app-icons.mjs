// Renders the app icons in apps/mobile/assets from apps/mobile/assets/logo.svg
// (the logo of M-Verbinden). sharp is not a dependency of the repository;
// in the mobile container:
//   npm install --prefix tmp/sharp --no-save sharp
//   SHARP=/workspace/tmp/sharp/node_modules/sharp/dist/index.mjs node scripts/mobile/app-icons.mjs
import { readFileSync } from 'node:fs';

const { default: sharp } = await import(process.env.SHARP ?? 'sharp');
const assets = new URL('../../apps/mobile/assets/', import.meta.url).pathname;
const logo = readFileSync(`${assets}logo.svg`);
// The logo's dark fill; also the adaptive icon's background in app.json.
const DARK = '#0B0E14';

// The logo at `size` px, centred on a transparent square of 1024 px.
const centred = async (size) =>
	sharp({
		create: {
			width: 1024,
			height: 1024,
			channels: 4,
			background: { r: 0, g: 0, b: 0, alpha: 0 },
		},
	}).composite([
		{
			input: await sharp(logo, { density: 600 })
				.resize(size, size)
				.png()
				.toBuffer(),
			gravity: 'centre',
		},
	]);

// iOS wants an opaque square: the logo on its own dark colour.
await (
	await centred(800)
)
	.flatten({ background: DARK })
	.png()
	.toFile(`${assets}icon.png`);
// Android adaptive foreground: inside the central 66 % safe zone.
await (await centred(600)).png().toFile(`${assets}adaptive-icon.png`);
