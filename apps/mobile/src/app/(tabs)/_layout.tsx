import { BottomNavigation } from '@wirecore/wirelayer-native';
import { Tabs } from 'expo-router/js-tabs';
import {
	Layers,
	Menu,
	ShieldCheck,
	Timer,
	WandSparkles,
} from 'lucide-react-native';
import { t, useLocale, type TextKey } from '../../i18n';
import { useProtectedScreen } from '../../lib/screen';

// The five destinations of M-Tresor's bottom navigation, in its order.
const TABS = [
	{ name: 'vault', icon: Layers },
	{ name: 'codes', icon: Timer },
	{ name: 'generator', icon: WandSparkles },
	{ name: 'security', icon: ShieldCheck },
	{ name: 'more', icon: Menu },
] as const;

/// The unlocked part of the app: rendered only once screenshots are blocked
/// (FLAG_SECURE), so its first frame is already protected; nothing if that
/// failed.
export default function TabsLayout() {
	useLocale();
	if (useProtectedScreen() !== 'on') return null;
	return (
		<Tabs
			screenOptions={{ headerShown: false }}
			tabBar={({ state, navigateToTab, insets }) => (
				<BottomNavigation
					label={t('nav.label')}
					items={TABS.map(({ name, icon }) => ({
						label: t(`nav.${name}` as TextKey),
						href: name,
						icon,
					}))}
					currentHref={state.routes[state.index]?.name}
					onNavigate={(item) => {
						const route = state.routes.find(
							(r) => r.name === item.href
						);
						if (route) navigateToTab(route.key);
					}}
					bottomInset={insets.bottom}
					inline
				/>
			)}
		>
			{TABS.map(({ name }) => (
				<Tabs.Screen key={name} name={name} />
			))}
		</Tabs>
	);
}
