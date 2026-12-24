<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import AppFrame from '@web/components/layout/AppFrame.vue';
	import { sections } from '../settings/sections';

	// The desktop app's own settings (board Desktop-Integration): title and
	// subtitle, then one card per section.
	const { t } = useI18n();
</script>

<template>
	<AppFrame>
		<div class="mx-auto flex w-full max-w-[760px] flex-col gap-5">
			<header class="flex flex-col gap-1">
				<h1 class="m-0 text-[26px] font-semibold tracking-tight">
					{{ t('settings.title') }}
				</h1>
				<p class="m-0 max-w-2xl text-muted">
					{{ t('desktopSettings.subtitle') }}
				</p>
			</header>
			<component
				:is="section"
				v-for="(section, i) in sections"
				:key="i"
			/>
		</div>
	</AppFrame>
</template>
