import type { RecipesProviderProps } from '@wirecore/wirelayer-vue';

/// The app-wide defaults of the WireLayer components (web and desktop).
export const recipes: RecipesProviderProps['recipes'] = {
	// A dialog's title sits in the row of its close button.
	dialog: { defaultVariants: { titleInHeader: true } },
};
