<script lang="ts" setup>
	import { computed, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { KeyRound, X } from '@lucide/vue';
	import {
		Alert,
		Avatar,
		Button,
		Field,
		IconButton,
		NativeSelect,
	} from '@wirecore/wirelayer-vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import Logo from '@wirevault/ui/Logo.vue';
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
		class="fixed top-4 right-4 z-[2147483647] flex w-[380px] max-w-[calc(100vw-2rem)] flex-col rounded-[14px] border border-line-2 bg-card shadow-lg"
		data-testid="passkey-dialog"
		@keydown.esc="emit('browser')"
	>
		<div class="flex items-center gap-2.5 pt-3 pr-2 pl-3.5">
			<Logo :size="20" />
			<h2 class="flex-1 text-base font-semibold tracking-tight">
				{{ title }}
			</h2>
			<IconButton
				:icon="X"
				:label="t('close')"
				variant="text"
				size="sm"
				@click="emit('browser')"
			/>
		</div>
		<div class="flex flex-col gap-3 px-3.5 pt-3 pb-3.5">
			<div class="flex items-center gap-3">
				<Avatar
					aria-hidden="true"
					shape="square"
					:icon="KeyRound"
					size="lg"
					class="shrink-0"
				/>
				<p class="flex min-w-0 flex-col">
					<span
						v-if="ask.kind === 'create'"
						class="font-semibold break-all"
						:title="ask.user"
						>{{ ask.user }}</span
					>
					<span
						class="break-all text-[13px] text-muted"
						data-testid="passkey-host"
						>{{ ask.host }}</span
					>
				</p>
			</div>
			<Alert v-if="error" status="danger" data-testid="passkey-error">{{
				error
			}}</Alert>
			<Field v-if="ask.kind === 'create'" :label="t('passkey.entry')">
				<NativeSelect
					v-model="target"
					:items="targets"
					data-testid="passkey-target"
				/>
			</Field>
			<ul
				v-else-if="ask.kind === 'get' && ask.passkeys.length > 1"
				class="flex max-h-64 flex-col gap-0.5 overflow-auto"
			>
				<li v-for="p in ask.passkeys" :key="p.id">
					<button
						type="button"
						class="flex min-h-[54px] w-full flex-col items-start justify-center rounded-[10px] px-2.5 text-left hover:bg-line focus-visible:outline-2 focus-visible:outline-fg"
						data-testid="passkey-item"
						@click="pick(p.id, $event)"
					>
						<span
							class="max-w-full truncate font-semibold"
							:title="p.user"
							>{{ p.user }}</span
						>
						<span
							class="max-w-full truncate text-xs text-muted"
							:title="p.title"
							>{{ p.title || t('vault.untitled') }}</span
						>
					</button>
				</li>
			</ul>
		</div>
		<div
			class="flex flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2.5"
		>
			<span class="flex flex-1 flex-wrap gap-1">
				<Button
					variant="text"
					size="sm"
					data-testid="passkey-browser"
					@click="emit('browser')"
					>{{ t('passkey.browser') }}</Button
				>
				<Button
					variant="text"
					size="sm"
					data-testid="passkey-off"
					@click="off"
					>{{ t('passkey.off') }}</Button
				>
			</span>
			<Button
				v-if="ask.kind === 'create'"
				size="sm"
				data-testid="passkey-confirm"
				@click="pick(target, $event)"
				>{{ t('passkey.saveButton') }}</Button
			>
			<Button
				v-else-if="ask.kind === 'exists'"
				size="sm"
				data-testid="passkey-confirm"
				@click="pick('ok', $event)"
				>{{ t('passkey.ok') }}</Button
			>
			<Button
				v-else-if="ask.passkeys.length === 1"
				size="sm"
				data-testid="passkey-confirm"
				@click="pick(ask.passkeys[0].id, $event)"
				>{{ t('passkey.signIn') }}</Button
			>
		</div>
	</div>
</template>
