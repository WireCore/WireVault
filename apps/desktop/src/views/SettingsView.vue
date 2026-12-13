<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { sections } from '../settings/sections';

	const { t } = useI18n();
</script>

<template>
	<main class="mx-auto flex max-w-3xl flex-col gap-8 p-6">
		<header class="flex flex-col gap-1">
			<h1 class="text-xl font-semibold">{{ t('settings.title') }}</h1>
			<RouterLink :to="{ name: 'home' }">{{
				t('settings.back')
			}}</RouterLink>
		</header>
		<component :is="section" v-for="(section, i) in sections" :key="i" />
	</main>
</template>
