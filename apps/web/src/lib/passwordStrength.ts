let factory: Promise<{ check(p: string, u: string[]): { score: number } }>;

/// zxcvbn score 0..4. Library and dictionaries (large) load on the first call.
export async function score(password: string, userInputs: string[]) {
	factory ??= Promise.all([
		import('@zxcvbn-ts/core'),
		import('@zxcvbn-ts/language-common'),
		import('@zxcvbn-ts/language-en'),
		import('@zxcvbn-ts/language-de'),
	]).then(
		([core, common, en, de]) =>
			new core.ZxcvbnFactory({
				graphs: common.adjacencyGraphs,
				dictionary: {
					...common.dictionary,
					...en.dictionary,
					...de.dictionary,
				},
			})
	);
	return (await factory).check(password, userInputs).score;
}
