<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import {
		Alert,
		Button,
		Progress,
		SegmentedControl,
		SegmentedControlItem,
		Textarea,
	} from '@wirecore/wirelayer-vue';
	import type { CryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { errorCode } from '@wirevault/client/lib/errors';
	import {
		publicKeyHash,
		requestInfo,
		submitToRequest,
		type RequestInfo,
	} from '@wirevault/client/lib/sendApi';
	import { formatBytes } from '@wirevault/ui/attachments';
	import { locale, t } from '../send/i18n';
	import { publicError } from '../send/model';

	// `/r/:id` without a session: a text or a file, sealed here to the
	// public key of the link's fragment and uploaded with its exact length.
	const props = defineProps<{
		id: string;
		publicKey: Uint8Array | null;
		crypto: CryptoApi;
	}>();

	const info = ref<RequestInfo | null>(null);
	const state = ref<'loading' | 'ready' | 'sending' | 'done' | 'gone'>(
		'loading'
	);
	const error = ref('');
	const mode = ref<'text' | 'file'>('text');
	const text = ref('');
	const file = ref<File | null>(null);
	const share = ref(0);
	const max = computed(() =>
		formatBytes(info.value?.maxFileBytes ?? 0, locale)
	);

	onMounted(async () => {
		if (!props.publicKey) {
			error.value = t('invalid');
			state.value = 'gone';
			return;
		}
		try {
			const found = await requestInfo(props.id);
			// A damaged fragment would seal to a key nobody holds.
			if (
				(await publicKeyHash(props.publicKey)) !== found.publicKeyHash
			) {
				error.value = t('invalid');
				state.value = 'gone';
				return;
			}
			info.value = found;
			state.value = 'ready';
		} catch (e) {
			error.value = publicError(e);
			state.value = errorCode(e) === 'SN-GONE' ? 'gone' : 'ready';
		}
	});

	const picked = (event: Event) =>
		(file.value = (event.target as HTMLInputElement).files?.[0] ?? null);

	async function submit() {
		if (!info.value || !props.publicKey) return;
		const source =
			mode.value === 'file' ? file.value : new Blob([text.value]);
		if (!source || (mode.value === 'text' && !text.value)) return;
		error.value = '';
		if (source.size > info.value.maxFileBytes) {
			error.value = t('tooLarge', { max: max.value });
			return;
		}
		state.value = 'sending';
		share.value = 0;
		try {
			await submitToRequest(
				props.crypto,
				props.id,
				props.publicKey,
				source,
				file.value && mode.value === 'file'
					? {
							kind: 'file',
							name: file.value.name,
							type: file.value.type,
						}
					: { kind: 'text' },
				(done) => (share.value = done)
			);
			state.value = 'done';
		} catch (e) {
			error.value =
				errorCode(e) === 'SN-SIZE'
					? t('tooLarge', { max: max.value })
					: publicError(e);
			state.value = errorCode(e) === 'SN-GONE' ? 'gone' : 'ready';
		}
	}
</script>

<template>
	<section class="flex flex-col gap-4" data-testid="request-public">
		<p v-if="state === 'loading'" role="status">{{ t('loading') }}</p>
		<Alert
			v-if="error"
			:status="state === 'gone' ? 'info' : 'danger'"
			data-testid="request-error"
			>{{ error }}</Alert
		>
		<Alert
			v-if="state === 'done'"
			status="success"
			data-testid="request-sent"
			>{{ t('sent') }}</Alert
		>
		<form
			v-if="info && (state === 'ready' || state === 'sending')"
			class="flex flex-col gap-3"
			@submit.prevent="submit"
		>
			<p>{{ t('requestIntro') }}</p>
			<p class="text-sm">
				{{
					t('expires', {
						date: new Date(info.expiresAt).toLocaleString(locale),
					})
				}}
				·
				{{ t('requestRemaining', { count: info.remaining }) }}
			</p>
			<SegmentedControl
				v-model="mode"
				required
				:label="t('mode')"
				data-testid="request-mode"
			>
				<SegmentedControlItem value="text">{{
					t('modeText')
				}}</SegmentedControlItem>
				<SegmentedControlItem value="file">{{
					t('modeFile')
				}}</SegmentedControlItem>
			</SegmentedControl>
			<label v-if="mode === 'text'" class="flex flex-col gap-1">
				<span class="text-sm font-medium">{{ t('text') }}</span>
				<Textarea v-model="text" data-testid="request-text" :rows="8" />
			</label>
			<label v-else class="flex flex-col gap-1">
				<span class="text-sm font-medium">{{
					t('file', { max })
				}}</span>
				<input
					type="file"
					data-testid="request-file"
					@change="picked"
				/>
			</label>
			<Button
				type="submit"
				data-testid="request-submit"
				:disabled="
					state === 'sending' || (mode === 'text' ? !text : !file)
				"
				>{{ t('submit') }}</Button
			>
			<Progress
				v-if="state === 'sending'"
				:label="t('sending')"
				:value="Math.round(share * 100)"
			/>
		</form>
	</section>
</template>
