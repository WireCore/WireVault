let t: (key: string) => string = (key) => key;

/// Sets the host app's translation, for the few texts the stores write
/// themselves (the default vault name and the placeholder of an unreadable one).
export function setTranslate(translation: (key: string) => string) {
	t = translation;
}

export const translate = (key: string) => t(key);
