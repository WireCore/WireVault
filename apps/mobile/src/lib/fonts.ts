import jetBrainsMonoMedium from '../../assets/fonts/JetBrainsMono-Medium.ttf';
import jetBrainsMono from '../../assets/fonts/JetBrainsMono-Regular.ttf';
import jetBrainsMonoSemiBold from '../../assets/fonts/JetBrainsMono-SemiBold.ttf';
import schibstedBold from '../../assets/fonts/SchibstedGrotesk-Bold.ttf';
import schibstedMedium from '../../assets/fonts/SchibstedGrotesk-Medium.ttf';
import schibstedRegular from '../../assets/fonts/SchibstedGrotesk-Regular.ttf';
import schibstedSemiBold from '../../assets/fonts/SchibstedGrotesk-SemiBold.ttf';

// Bundled with the app, never loaded from Google; named as WireLayer's
// `font-*` classes expect (nativeFonts of @wirecore/wirelayer-tokens). Mono
// 500 and 600 (boards) have no class: `font-['JetBrainsMono_600SemiBold']`.
export const fonts = {
	SchibstedGrotesk_400Regular: schibstedRegular,
	SchibstedGrotesk_500Medium: schibstedMedium,
	SchibstedGrotesk_600SemiBold: schibstedSemiBold,
	SchibstedGrotesk_700Bold: schibstedBold,
	JetBrainsMono_400Regular: jetBrainsMono,
	JetBrainsMono_500Medium: jetBrainsMonoMedium,
	JetBrainsMono_600SemiBold: jetBrainsMonoSemiBold,
};
