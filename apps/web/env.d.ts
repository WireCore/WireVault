/// <reference types="vite/client" />

// For the editor and for eslint's typed rules; vue-tsc reads .vue files itself.
declare module '*.vue' {
	import type { DefineComponent } from 'vue';
	const component: DefineComponent;
	export default component;
}
