import { useResolveClassNames } from 'uniwind';

/// A token colour for icons (lucide takes a colour, not a class).
export const useColor = (className: string) =>
	useResolveClassNames(className).color as string;
