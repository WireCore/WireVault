<script setup lang="ts">
	import { computed } from 'vue';
	import { Server } from '@lucide/vue';
	import WvLogo from '@wirevault/ui/Logo.vue';
	import AuthHero from './AuthHero.vue';
	import { useAppHost } from '../host';

	// The frame of the signed-out screens, after the boards: logo, heading and
	// the form on the left, the brand panel on the right (hidden below 1000 px),
	// the instance at the bottom. `footer` holds the links under the form.
	const props = withDefaults(
		defineProps<{
			title: string;
			subtitle?: string;
			scene?: 'login' | 'unlock' | 'wrong' | 'down';
			// The width of the column in px; the boards use four.
			width?: 380 | 420 | 440 | 460;
		}>(),
		{ subtitle: '', scene: 'login', width: 380 }
	);
	const max = computed(() => ({ maxWidth: `${props.width}px` }));
	// The desktop app's own address means nothing to the user.
	const host = useAppHost().kind === 'web' ? window.location.host : '';
</script>

<template>
	<div class="flex min-h-screen bg-bg text-fg">
		<main
			class="flex min-w-0 flex-1 basis-[42%] flex-col justify-between gap-8 px-6 py-10"
		>
			<div class="mx-auto flex w-full items-center gap-2.5" :style="max">
				<WvLogo :size="36" />
				<span class="text-base font-bold tracking-tight"
					>WireVault</span
				>
			</div>
			<div
				class="mx-auto flex w-full min-w-0 flex-col gap-5"
				:style="max"
			>
				<header class="flex flex-col gap-1.5">
					<h1
						class="m-0 text-balance text-[28px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]"
					>
						{{ title }}
					</h1>
					<p
						v-if="subtitle"
						class="m-0 text-pretty text-[15px] leading-normal text-muted"
					>
						{{ subtitle }}
					</p>
				</header>
				<slot />
				<div
					v-if="$slots.footer"
					class="flex flex-col items-center gap-2 text-sm"
				>
					<slot name="footer" />
				</div>
			</div>
			<div
				class="mx-auto flex min-h-5 w-full items-center gap-1.5 text-[13px] text-muted"
				:style="max"
			>
				<template v-if="host">
					<Server aria-hidden="true" class="size-3.5 shrink-0" />
					<span class="truncate">{{ host }}</span>
				</template>
				<div class="ms-auto"><slot name="bottom" /></div>
			</div>
		</main>
		<AuthHero class="hidden min-[1000px]:flex" :scene="scene" />
	</div>
</template>
