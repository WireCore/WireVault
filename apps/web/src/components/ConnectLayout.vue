<script setup lang="ts">
	import type { Component } from 'vue';
	import { Server } from '@lucide/vue';
	import WvLogo from '@wirevault/ui/Logo.vue';
	import AccountRow from './AccountRow.vue';
	import { useI18n } from 'vue-i18n';

	// The frame of the pages a client app opens to connect (CLI, extension,
	// desktop app), after the boards: logo, a card with the account it acts for,
	// the one thing to do and a note on the session.
	defineProps<{ title: string; subtitle: string; icon: Component }>();
	const { t } = useI18n();
	const host = window.location.host;
</script>

<template>
	<main
		class="flex min-h-screen flex-col items-center justify-center gap-7 bg-bg-2 px-5 py-10 text-fg"
	>
		<div class="flex items-center gap-2.5">
			<WvLogo :size="36" />
			<span class="text-[19px] font-bold tracking-tight">WireVault</span>
		</div>
		<div class="w-full max-w-[420px]">
			<section
				class="flex min-w-0 flex-col gap-5 rounded-[20px] border border-line bg-card p-7"
			>
				<header class="flex flex-col gap-0.5">
					<h1
						class="m-0 text-lg font-semibold tracking-tight [overflow-wrap:anywhere]"
					>
						{{ title }}
					</h1>
					<p
						class="m-0 text-pretty text-sm leading-normal text-muted"
					>
						{{ subtitle }}
					</p>
				</header>
				<AccountRow card>
					<component
						:is="icon"
						aria-hidden="true"
						class="size-[18px] shrink-0 text-muted"
					/>
				</AccountRow>
				<slot />
				<span class="text-[13px] leading-normal text-muted">{{
					t('connect.note')
				}}</span>
			</section>
		</div>
		<span class="flex items-center gap-1.5 text-[13px] text-muted">
			<Server aria-hidden="true" class="size-3.5 shrink-0" />{{ host }}
		</span>
	</main>
</template>
