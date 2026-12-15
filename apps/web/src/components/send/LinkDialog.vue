<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import {
		Button,
		CopyButton,
		Dialog,
		DialogContent,
	} from '@wirecore/wirelayer-vue';

	// The new link, shown this once: its key is stored nowhere. Only Done
	// drops it; Escape and a click outside do nothing.
	const link = defineModel<string>('link', { required: true });
	const { t } = useI18n();
</script>

<template>
	<Dialog
		:open="!!link"
		:close-on-escape="false"
		:close-on-interact-outside="false"
	>
		<DialogContent :title="t('send.linkTitle')" :closable="false">
			<div class="flex flex-col gap-3">
				<p>{{ t('send.linkBody') }}</p>
				<code data-testid="send-link" class="break-all">{{
					link
				}}</code>
				<CopyButton :value="link" :label="t('send.copyLink')" />
			</div>
			<template #footer>
				<Button data-testid="send-link-done" @click="link = ''">{{
					t('send.done')
				}}</Button>
			</template>
		</DialogContent>
	</Dialog>
</template>
