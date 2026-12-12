<script lang="ts" setup>
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, NativeSelect } from '@wirecore/wirelayer-vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useClickGate } from '@@/utils/clickGate';
	import type { Offer } from '@@/utils/saving';

	// The question after a sign-in (utils/saving.ts), in the overlay's
	// shadow root: save the login or update the entry's password. Only the
	// user's own click (the overlay's click gate) saves. Both questions are
	// the same size (a page could probe where the dialog covers it, and
	// learn whether an entry exists for a user name it chose).
	const props = defineProps<{ offer: Offer }>();
	const emit = defineEmits<{
		save: [vault: string];
		never: [];
		dismiss: [];
	}>();
	const { t } = useI18n();
	const errorText = useErrorText();
	const root = ref<HTMLElement | null>(null);
	const vault = ref('');
	watch(
		() => props.offer,
		(offer) => (vault.value = offer.kind === 'save' ? offer.vault : ''),
		{ immediate: true }
	);
	const vaults = computed(() =>
		props.offer.kind === 'save'
			? props.offer.vaults.map((v) => ({
					value: v.id,
					label: v.name || t('vault.untitled'),
				}))
			: []
	);
	const error = computed(
		() =>
			props.offer.error &&
			errorText({
				code: props.offer.error.code,
				body: { details: props.offer.error.details },
			})
	);

	// A new question (after a 409) waits its 300 ms again.
	const trusted = useClickGate(root, () => props.offer);
	// After the first answer until the background's reply: a double click
	// saves once. The question again (changed, refused) takes a click again.
	const busy = ref(false);
	// A regex entry on an http page: the first click asks, the next one
	// (after the overlay settled again) updates.
	const asking = ref(false);
	watch(
		() => props.offer,
		() => {
			busy.value = false;
			asking.value = false;
		}
	);
	function confirm(event: MouseEvent) {
		if (busy.value || !trusted(event)) return;
		if (props.offer.kind === 'update' && props.offer.downgrade) {
			if (!asking.value) return void (asking.value = true);
		}
		busy.value = true;
		emit('save', vault.value);
	}
	function never(event: MouseEvent) {
		if (busy.value || !trusted(event)) return;
		busy.value = true;
		emit('never');
	}
</script>

<template>
	<div
		ref="root"
		role="dialog"
		:aria-label="t(`save.${offer.kind}`)"
		class="fixed top-4 right-4 z-[2147483647] flex w-80 flex-col gap-3 rounded-md border border-line bg-card p-3 shadow-lg"
		data-testid="save-dialog"
		@keydown.esc="emit('dismiss')"
	>
		<p class="font-medium">{{ t(`save.${offer.kind}`) }}</p>
		<p class="flex flex-col">
			<span data-testid="save-host">{{ offer.host }}</span>
			<span class="text-muted" data-testid="save-user">{{
				offer.user
			}}</span>
		</p>
		<Alert v-if="offer.changed" status="warn" data-testid="save-changed">{{
			t('save.changed')
		}}</Alert>
		<Alert v-if="asking" status="warn" data-testid="save-downgrade">{{
			t('save.downgradeRegex')
		}}</Alert>
		<Alert v-if="error" status="danger" data-testid="save-error">{{
			error
		}}</Alert>
		<!-- Its place kept where there is no choice: the same size. -->
		<NativeSelect
			v-model="vault"
			:items="vaults"
			:aria-label="t('save.vault')"
			:class="{ invisible: vaults.length < 2 }"
			data-testid="save-vault"
		/>
		<div class="flex flex-col gap-2">
			<Button
				data-testid="save-confirm"
				:disabled="busy"
				@click="confirm"
				>{{ t(`save.${offer.kind}Button`) }}</Button
			>
			<Button
				variant="secondary"
				data-testid="save-never"
				:disabled="busy"
				@click="never"
				>{{ t('save.never') }}</Button
			>
			<Button
				variant="secondary"
				data-testid="save-dismiss"
				@click="emit('dismiss')"
				>{{ t('save.notNow') }}</Button
			>
		</div>
	</div>
</template>
