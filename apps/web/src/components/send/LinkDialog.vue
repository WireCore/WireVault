<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Check, Copy, Link } from '@lucide/vue';
	import {
		Button,
		CopyButton,
		Dialog,
		DialogContent,
	} from '@wirecore/wirelayer-vue';

	// The new link, shown this once: its key is stored nowhere. Only Done
	// drops it; Escape and a click outside do nothing. `details`: what the
	// link was made with (title, availability, password yes or no).
	const link = defineModel<string>('link', { required: true });
	defineProps<{ details?: { label: string; value: string }[] }>();
	const { t } = useI18n();

	const copied = ref(false);
	async function copy() {
		await navigator.clipboard.writeText(link.value);
		copied.value = true;
		setTimeout(() => (copied.value = false), 2000);
	}
</script>

<template>
	<Dialog
		:open="!!link"
		:close-on-escape="false"
		:close-on-interact-outside="false"
	>
		<DialogContent
			:title="t('send.linkTitle')"
			:icon="Link"
			:closable="false"
		>
			<div class="flex flex-col gap-3">
				<p class="m-0 text-muted">{{ t('send.linkBody') }}</p>
				<div
					class="flex items-center gap-2 rounded-xl border border-line bg-bg-2 py-2 ps-3.5 pe-2"
				>
					<code
						data-testid="send-link"
						class="min-w-0 flex-1 font-mono text-[13px] leading-normal [overflow-wrap:anywhere]"
						>{{ link }}</code
					>
					<CopyButton :value="link" :label="t('send.copy')" />
				</div>
				<dl
					v-if="details?.length"
					class="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm"
				>
					<template v-for="d in details" :key="d.label">
						<dt class="text-muted">{{ d.label }}</dt>
						<dd class="m-0 min-w-0 [overflow-wrap:anywhere]">
							{{ d.value }}
						</dd>
					</template>
				</dl>
			</div>
			<template #footer>
				<Button
					variant="outline"
					data-testid="send-link-done"
					@click="link = ''"
					>{{ t('send.done') }}</Button
				>
				<Button
					:leading-icon="copied ? Check : Copy"
					data-testid="send-link-copy"
					@click="copy"
					>{{ t(copied ? 'send.copied' : 'send.copyLink') }}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
