<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { RouterLink } from 'vue-router';
	import {
		ArrowLeftRight,
		KeyRound,
		Lock,
		MonitorSmartphone,
		Palette,
		Shapes,
		ShieldUser,
		Timer,
	} from '@lucide/vue';
	import { SidebarNav, type SidebarNavItem } from '@wirecore/wirelayer-vue';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useAppHost } from '../../host';
	import AppFrame from '../layout/AppFrame.vue';

	// The frame of the settings and its neighbours (boards Einstellungen,
	// Import, Verwaltung): title and subtitle, the section navigation left,
	// the sections right. Account sections are tabs of `/settings`
	// (`?tab=`); import and administration are pages of their own.
	const props = defineProps<{
		// The tab or page shown: a `settings` tab, `transfer` or `admin`.
		current: string;
		title?: string;
		subtitle?: string;
	}>();
	const { t } = useI18n();
	const session = useSessionStore();

	// Only the web app has the account sections and the administration; the
	// desktop app reuses the import page with its own settings page.
	const web = useAppHost().kind === 'web';
	const tab = (key: string, label: string, icon: SidebarNavItem['icon']) => ({
		label,
		icon,
		to: { name: 'settings', query: key === 'account' ? {} : { tab: key } },
		current: props.current === key,
	});
	const items = computed<SidebarNavItem[]>(() => [
		...(web
			? [
					tab('account', t('settings.tabAccount'), KeyRound),
					tab('master', t('settings.tabMaster'), Lock),
					tab('lock', t('settings.tabLock'), Timer),
					tab(
						'sessions',
						t('settings.tabSessions'),
						MonitorSmartphone
					),
					tab('types', t('settings.tabTypes'), Shapes),
				]
			: []),
		{
			label: t('settings.tabTransfer'),
			to: { name: 'transfer' },
			icon: ArrowLeftRight,
			current: props.current === 'transfer',
		},
		...(web
			? [
					tab('appearance', t('settings.tabAppearance'), Palette),
					...(session.user?.instanceRole === 'admin' &&
					!session.wirecloud
						? [
								{
									label: t('home.admin'),
									to: { name: 'admin' },
									icon: ShieldUser,
									current: props.current === 'admin',
								},
							]
						: []),
				]
			: []),
	]);
</script>

<template>
	<AppFrame>
		<div class="mx-auto flex w-full max-w-[1040px] flex-col gap-5">
			<header class="flex flex-col gap-1">
				<h1 class="m-0 text-[26px] font-semibold tracking-tight">
					{{
						title ??
						(web ? t('settings.title') : t('transfer.title'))
					}}
				</h1>
				<p v-if="web" class="m-0 max-w-2xl text-muted">
					{{
						subtitle ??
						t('settings.subtitle', { email: session.user?.email })
					}}
				</p>
			</header>
			<div class="flex flex-wrap items-start gap-7">
				<SidebarNav
					v-if="web"
					:items="items"
					:label="t('settings.title')"
					:link-as="RouterLink"
					class="max-w-[220px] min-w-[190px] flex-1"
				/>
				<div class="flex min-w-0 flex-[999_1_480px] flex-col gap-5">
					<slot />
				</div>
			</div>
		</div>
	</AppFrame>
</template>
