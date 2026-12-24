<script lang="ts" setup>
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Globe } from '@lucide/vue';
	import { Button } from '@wirecore/wirelayer-vue';

	// Filling, saving and passkeys need the scripts on every page, which the
	// background registers once the optional `<all_urls>` is granted
	// (entrypoints/background.ts). Asked here, from the user's click.
	const ALL = { origins: ['<all_urls>'] };
	const { t } = useI18n();
	// Unknown until checked: nothing shown.
	const granted = ref(true);

	onMounted(async () => {
		granted.value = await browser.permissions
			.contains(ALL)
			.catch(() => false);
	});

	// The request must come straight from the click (a user gesture, which
	// Firefox insists on), before anything else is awaited.
	function allow() {
		void browser.permissions
			.request(ALL)
			.then((yes) => (granted.value = yes))
			.catch(() => {});
	}
</script>

<template>
	<section
		v-if="!granted"
		class="flex flex-col gap-2.5 rounded-[14px] border border-line-2 p-4"
		data-testid="site-access"
	>
		<div class="flex items-center gap-2.5">
			<span
				aria-hidden="true"
				class="flex size-[34px] shrink-0 items-center justify-center rounded-[10px] bg-line"
				><Globe class="size-4"
			/></span>
			<h2 class="font-semibold">{{ t('siteAccess.title') }}</h2>
		</div>
		<p class="text-[13px] leading-normal text-muted">
			{{ t('siteAccess.hint') }}
		</p>
		<Button
			block
			size="lg"
			data-testid="site-access-allow"
			@click="allow"
			>{{ t('siteAccess.allow') }}</Button
		>
	</section>
</template>
