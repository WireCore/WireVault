// global.css is compiled by Uniwind (Metro); the import only has side effects.
declare module '*.css';
// Metro hands out bundled assets (fonts) as numeric ids.
declare module '*.ttf' {
	const asset: number;
	export default asset;
}
