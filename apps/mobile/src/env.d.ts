// global.css is compiled by Uniwind (Metro); the import only has side effects.
declare module '*.css';
// Metro hands out bundled assets (fonts) as numeric ids.
declare module '*.ttf' {
	const asset: number;
	export default asset;
}
// punycode has no types; the one function the app uses.
declare module 'punycode/punycode.js' {
	const punycode: { toUnicode(domain: string): string };
	export default punycode;
}
