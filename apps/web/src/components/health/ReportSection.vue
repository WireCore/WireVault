<script setup lang="ts">
	import type { Component } from 'vue';
	import SettingsCard from '../settings/SettingsCard.vue';

	// A group of findings of the security report: the tinted icon tile with
	// the heading and its hint (boards Sicherheit), the rows in the slot.
	defineProps<{
		icon: Component;
		tone: 'danger' | 'warn' | 'info';
		title: string;
		hint?: string;
	}>();
</script>

<template>
	<SettingsCard>
		<header class="flex items-center gap-3">
			<span
				aria-hidden="true"
				class="flex size-8 shrink-0 items-center justify-center rounded-[9px]"
				:class="{
					'bg-danger/15 text-danger': tone === 'danger',
					'bg-warn/15 text-warn': tone === 'warn',
					'bg-info/15 text-info': tone === 'info',
				}"
				><component :is="icon" class="size-4"
			/></span>
			<div class="flex min-w-0 flex-col">
				<h2 class="m-0 text-base font-semibold tracking-tight">
					{{ title }}
				</h2>
				<span v-if="hint" class="text-[13px] text-muted">{{
					hint
				}}</span>
			</div>
		</header>
		<slot />
	</SettingsCard>
</template>
