<script setup lang="ts">
	import { useI18n } from 'vue-i18n';

	// The three steps of creating an account (Login, Master password, Recovery
	// codes); the steps before `current` are done.
	defineProps<{ current: 0 | 1 | 2 }>();
	const { t } = useI18n();
	const steps = ['stepLogin', 'stepMaster', 'stepCodes'] as const;
</script>

<template>
	<ol :aria-label="t('auth.stepsLabel')" class="m-0 flex list-none gap-2 p-0">
		<li
			v-for="(step, i) in steps"
			:key="step"
			:aria-current="i === current ? 'step' : undefined"
			class="flex-1 border-t-[3px] pt-2 text-xs"
			:class="[
				i <= current ? 'border-primary' : 'border-line-2',
				i === current ? 'font-semibold text-fg' : 'text-muted',
			]"
		>
			{{ t(`auth.${step}`) }}
		</li>
	</ol>
</template>
