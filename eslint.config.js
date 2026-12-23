import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import security from 'eslint-plugin-security';
import vue from 'eslint-plugin-vue';
import prettierRecommended from 'eslint-plugin-prettier/recommended';

export default defineConfig(
	globalIgnores([
		'**/dist/**',
		'**/coverage/**',
		'**/.output/**',
		'**/.wxt/**',
		'target/**',
		'db-data/**',
		'packages/core-wasm/pkg/**',
		'apps/server/src/generated/**',
		'apps/mobile/modules/core/src/**',
		'apps/mobile/uniwind-types.d.ts',
		// Git-ignored scratch space (e.g. the mobile spike app).
		'tmp/**',
	]),
	js.configs.recommended,
	// Rules that know the types — they catch an un-awaited promise in a route,
	// which the untyped rules cannot see.
	tseslint.configs.recommendedTypeChecked,
	{
		languageOptions: {
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
	{
		// `<script lang="ts">` in single-file components.
		files: ['**/*.vue'],
		languageOptions: {
			parserOptions: {
				parser: tseslint.parser,
				extraFileExtensions: ['.vue'],
			},
		},
		// TypeScript knows the browser globals.
		rules: { 'no-undef': 0 },
	},
	security.configs.recommended,
	vue.configs['flat/recommended'],
	prettierRecommended,
	{
		// Plain JavaScript (this file, scripts/) has no types to check.
		files: ['**/*.js', '**/*.mjs'],
		extends: [tseslint.configs.disableTypeChecked],
	},
	{
		// Metro and Expo's prebuild load these with require().
		files: ['apps/mobile/metro.config.js', 'apps/mobile/plugins/*.js'],
		languageOptions: {
			sourceType: 'commonjs',
			globals: { __dirname: 'readonly' },
		},
		rules: { '@typescript-eslint/no-require-imports': 0 },
	},
	{
		rules: {
			'no-console': 2,
			'no-tabs': ['error', { allowIndentationTabs: true }],
			'@typescript-eslint/no-explicit-any': 1,
			// Handlers and hooks are async because Fastify expects a promise
			// there, not because they forgot an `await`.
			'@typescript-eslint/require-await': 0,
		},
	},
	{
		// Responses from `inject().json()` are untyped by design.
		files: ['**/test/**/*.ts'],
		rules: {
			'security/detect-object-injection': 0,
			'security/detect-non-literal-fs-filename': 0,
			'@typescript-eslint/no-unsafe-member-access': 0,
			'@typescript-eslint/no-unsafe-assignment': 0,
			'@typescript-eslint/no-unsafe-return': 0,
		},
	},
	{
		// Secret bytes must stay inside WASM; apps only get opaque handles.
		files: [
			'apps/**/*.{ts,vue}',
			'packages/client/**/*.ts',
			'packages/ui/**/*.{ts,vue}',
		],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					paths: [
						{
							name: '@wirevault/core-wasm',
							importNames: [
								'unsafeDeriveKey',
								'unsafeGenerateKeyPair',
								'unsafeUnwrapKey',
								'unsafeOpen',
							],
							message:
								'unsafe* functions hand secret bytes to JS; use key handles.',
						},
					],
				},
			],
			// `import * as w` would bypass the import ban above.
			'no-restricted-syntax': [
				'error',
				{
					selector: 'MemberExpression[property.name=/^unsafe/]',
					message: 'unsafe* functions hand secret bytes to JS.',
				},
				{
					selector: 'ImportSpecifier[imported.name=/^unsafe/]',
					message: 'unsafe* functions hand secret bytes to JS.',
				},
				// `w['unsafeX']`, w[`unsafeX`] and `const { unsafeX } = w`.
				{
					selector:
						'MemberExpression[computed=true][property.value=/^unsafe/]',
					message: 'unsafe* functions hand secret bytes to JS.',
				},
				{
					selector:
						'MemberExpression[computed=true][property.type="TemplateLiteral"][property.quasis.0.value.cooked=/^unsafe/]',
					message: 'unsafe* functions hand secret bytes to JS.',
				},
				{
					selector:
						'ObjectPattern > Property[key.name=/^unsafe/], ObjectPattern > Property[key.value=/^unsafe/]',
					message: 'unsafe* functions hand secret bytes to JS.',
				},
			],
		},
	},
	{
		files: [
			'scripts/**/*.{ts,mjs}',
			'.docker/prod/*.mjs',
			'apps/desktop/e2e/*.mjs',
			'apps/mobile/e2e/*.mjs',
		],
		rules: {
			'no-console': 0,
			'no-undef': 0,
			'security/detect-non-literal-fs-filename': 0,
		},
	}
);
