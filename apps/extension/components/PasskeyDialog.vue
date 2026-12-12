<script lang="ts" setup>
	import { computed, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, NativeSelect } from '@wirecore/wirelayer-vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useClickGate } from '@@/utils/clickGate';
	import type { NewEntry, PasskeyAsk } from '@@/utils/passkeys';

	// The passkey question (utils/passkeys.ts) in the overlay's shadow root:
	// save a new passkey into an entry, or sign in with one. Only the user's
	// own click (the overlay's click gate) saves or signs; "not with
	// WireVault" hands the call to the browser.
	const props = defineProps<{ ask: PasskeyAsk }>();
	const emit = defineEmits<{ pick: [id: string]; off: []; browser: [] }>();
	const { t } = useI18n();
	const errorText = useErrorText();
	const root = ref<HTMLElement | null>(null);

	// A type import only: the background's module stays out of the page.
	const NEW_ENTRY: NewEntry = 'new';
	// Save: the entry of the same user name, else a new one (kept when the
	// question comes again with an error).
	const asked = props.ask;
	const target = ref<string>(
		(asked.kind === 'create' &&
			asked.targets.find((e) => e.user === asked.user)?.id) ||
			NEW_ENTRY
	);
	const targets = computed(() =>
		props.ask.kind === 'create'
			? [
					{ value: NEW_ENTRY, label: t('passkey.newEntry') },
					...props.ask.targets.map((e) => ({
						value: e.id,
						label: [e.title || t('vault.untitled'), e.user]
							.filter(Boolean)
							.join(' · '),
					})),
				]
			: []
	);
	const title = computed(() =>
		props.ask.kind === 'create'
			? t('passkey.save')
			: props.ask.kind === 'exists'
				? t('passkey.exists')
				: props.ask.passkeys.length === 1
					? t('passkey.signInAs', {
							user: props.ask.passkeys[0].user,
						})
					: t('passkey.choose')
	);
	const error = computed(
		() =>
			props.ask.error &&
			errorText({
				code: props.ask.error.code,
				body: { details: props.ask.error.details },
			})
	);

	// The focus goes to the dialog, never to an action: keys the user meant
	// for the page answer nothing; the first action is one Tab away.
	onMounted(() => root.value?.focus());

	const trusted = useClickGate(root, () => props.ask);
	// After the first answer until the background's reply: a double click
	// answers once. The question again (refused save) takes a click again.
	const busy = ref(false);
	watch(
		() => props.ask,
		() => (busy.value = false)
	);
	function pick(id: string, event: MouseEvent) {
		if (busy.value || !trusted(event)) return;
		busy.value = true;
		emit('pick', id);
	}
	function off(event: MouseEvent) {
		if (busy.value || !trusted(event)) return;
		busy.value = true;
		emit('off');
	}
</script>

<template>
	<div
		ref="root"
		role="dialog"
		tabindex="-1"
		:aria-label="title"
		class="fixed top-4 right-4 z-[2147483647] flex w-80 flex-col gap-3 rounded-md border border-line bg-card p-3 shadow-lg"
		data-testid="passkey-dialog"
		@keydown.esc="emit('browser')"
	>
		<p class="font-medium">{{ title }}</p>
		<p class="flex flex-col">
			<span data-testid="passkey-host">{{ ask.host }}</span>
			<span v-if="ask.kind === 'create'" class="text-muted">{{
				ask.user
			}}</span>
		</p>
		<Alert v-if="error" status="danger" data-testid="passkey-error">{{
			error
		}}</Alert>
		<template v-if="ask.kind === 'create'">
			<NativeSelect
				v-model="target"
				:items="targets"
				:aria-label="t('passkey.entry')"
				data-testid="passkey-target"
			/>
			<Button
				data-testid="passkey-confirm"
				@click="pick(target, $event)"
				>{{ t('passkey.saveButton') }}</Button
			>
		</template>
		<Button
			v-else-if="ask.kind === 'exists'"
			data-testid="passkey-confirm"
			@click="pick('ok', $event)"
			>{{ t('passkey.ok') }}</Button
		>
		<Button
			v-else-if="ask.passkeys.length === 1"
			data-testid="passkey-confirm"
			@click="pick(ask.passkeys[0].id, $event)"
			>{{ t('passkey.signIn') }}</Button
		>
		<ul v-else class="flex max-h-64 flex-col gap-1 overflow-auto">
			<li v-for="p in ask.passkeys" :key="p.id">
				<button
					type="button"
					class="flex w-full flex-col items-start rounded p-2 text-left hover:bg-bg-2"
					data-testid="passkey-item"
					@click="pick(p.id, $event)"
				>
					<span class="font-medium">{{ p.user }}</span>
					<span class="text-muted">{{
						p.title || t('vault.untitled')
					}}</span>
				</button>
			</li>
		</ul>
		<div class="flex flex-wrap gap-2">
			<Button
				variant="secondary"
				data-testid="passkey-off"
				@click="off"
				>{{ t('passkey.off') }}</Button
			>
			<Button
				variant="secondary"
				data-testid="passkey-browser"
				@click="emit('browser')"
				>{{ t('passkey.browser') }}</Button
			>
		</div>
	</div>
</template>
