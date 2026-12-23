import { BottomNavigation } from '@wirecore/wirelayer-native';
import { Tabs } from 'expo-router/js-tabs';
import {
	Layers,
	Menu,
	ShieldCheck,
	Timer,
	WandSparkles,
} from 'lucide-react-native';
import { useHealthStore } from '@wirevault/client/stores/health';
import { useEffect } from 'react';
import { t, useLocale, type TextKey } from '../../../i18n';
import { leakedItems } from '../../../lib/security';
import { useStore } from '../../../lib/storeBridge';
import { forgetVaultData, loadVault } from '../../../lib/vaultData';

// The five destinations of M-Tresor's bottom navigation, in its order.
const TABS = [
	{ name: 'vault', icon: Layers },
	{ name: 'codes', icon: Timer },
	{ name: 'generator', icon: WandSparkles },
	{ name: 'security', icon: ShieldCheck },
	{ name: 'more', icon: Menu },
] as const;

const selectLeaked = (h: ReturnType<typeof useHealthStore>) =>
	leakedItems(h.results).size;

/// The five tabs (protected by the unlocked group's layout). The vault
/// loads once they open; a lock unmounts them and forgets it. The security
/// tab counts the leaked items of the last check (M-Tresor's mark).
export default function TabsLayout() {
	useLocale();
	const leaked = useStore(useHealthStore(), selectLeaked);
	useEffect(() => {
		void loadVault();
		return forgetVaultData;
	}, []);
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
						...(name === 'security' &&
							leaked > 0 && { badge: leaked }),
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
