<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Check } from '@lucide/vue';
	import SettingsCard from './SettingsCard.vue';
	import { COLOR_MODES, colorMode, setColorMode } from '../../lib/colorMode';

	// The colour scheme (board Einst-Darstellung), also in the desktop app.
	const { t } = useI18n();
	const current = ref(colorMode());

	function choose(mode: (typeof COLOR_MODES)[number]) {
		current.value = mode;
		setColorMode(mode);
	}
</script>

<template>
	<SettingsCard :title="t('settings.modeTitle')">
		<div
			role="radiogroup"
			:aria-label="t('settings.modeTitle')"
			class="flex flex-wrap gap-3"
		>
			<label
				v-for="mode in COLOR_MODES"
				:key="mode"
				class="flex flex-[1_1_140px] cursor-pointer flex-col gap-2.5 rounded-[14px] border border-line-2 p-2.5 hover:border-line-strong has-checked:border-primary has-checked:ring-1 has-checked:ring-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-fg"
			>
				<input
					type="radio"
					name="color-mode"
					class="sr-only"
					:value="mode"
					:checked="current === mode"
					:data-testid="`mode-${mode}`"
					@change="choose(mode)"
				/>
				<!-- A small picture of the app in that mode. -->
				<span
					aria-hidden="true"
					:data-mode="mode === 'system' ? undefined : mode"
					class="flex h-21 gap-2 rounded-lg border border-line-2 p-2.5"
					:class="
						mode === 'system'
							? 'bg-origin-border bg-[linear-gradient(90deg,#fff_50%,#050505_50%)] text-[#777]'
							: 'bg-bg text-fg'
					"
				>
					<span
						class="w-1/4 rounded-sm bg-current opacity-[0.12]"
					></span>
					<span class="flex flex-1 flex-col gap-1.5">
						<span class="h-2 w-3/5 rounded-full bg-current"></span>
						<span
							class="h-2 rounded-full bg-current opacity-25"
						></span>
						<span
							class="h-2 w-4/5 rounded-full bg-current opacity-25"
						></span>
					</span>
				</span>
				<span
					class="flex items-center justify-center gap-1.5 text-sm font-semibold"
				>
					<Check
						v-if="current === mode"
						:size="15"
						aria-hidden="true"
					/>
					{{ t(`settings.mode.${mode}`) }}
				</span>
			</label>
		</div>
	</SettingsCard>
</template>
