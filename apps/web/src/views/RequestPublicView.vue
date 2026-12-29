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
	import { Send } from '@lucide/vue';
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
	import FilePick from '../send/FilePick.vue';
	import { publicError } from '../send/model';
	import PublicCard from '../send/PublicCard.vue';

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
	const fileHint = computed(() =>
		file.value
			? t('fileHint', {
					size: formatBytes(file.value.size, locale),
					max: max.value,
				})
			: t('fileHintEmpty', { max: max.value })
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
	<PublicCard
		v-if="state === 'loading'"
		:title="t('loading')"
		role="status"
	/>
	<PublicCard v-else-if="state === 'gone'" wide :title="t('goneTitle')">
		<p
			class="m-0 text-sm leading-normal text-muted"
			data-testid="request-error"
		>
			{{ error }}
		</p>
		<span class="text-sm leading-normal text-muted">{{
			t('goneHint')
		}}</span>
	</PublicCard>
	<PublicCard v-else-if="!info" wide :title="t('requestTitle')">
		<Alert status="danger" data-testid="request-error">{{ error }}</Alert>
	</PublicCard>
	<PublicCard
		v-else-if="state === 'done'"
		wide
		data-testid="request-public"
		:title="t('requestTitle')"
	>
		<Alert status="success" data-testid="request-sent">{{
			t('sent')
		}}</Alert>
	</PublicCard>
	<PublicCard
		v-else
		wide
		data-testid="request-public"
		:title="t('requestTitle')"
		:subtitle="t('requestIntro')"
	>
		<Alert v-if="error" status="danger" data-testid="request-error">{{
			error
		}}</Alert>
		<form class="flex flex-col gap-5" @submit.prevent="submit">
			<SegmentedControl
				v-model="mode"
				required
				:label="t('mode')"
				data-testid="request-mode"
				class="w-full"
			>
				<SegmentedControlItem
					value="text"
					class="flex-1 justify-center"
					>{{ t('modeText') }}</SegmentedControlItem
				>
				<SegmentedControlItem
					value="file"
					class="flex-1 justify-center"
					>{{ t('modeFile') }}</SegmentedControlItem
				>
			</SegmentedControl>
			<label v-if="mode === 'text'" class="flex flex-col gap-1.5">
				<span class="text-[13px] font-medium">{{ t('text') }}</span>
				<Textarea v-model="text" data-testid="request-text" :rows="8" />
			</label>
			<FilePick
				v-else
				v-model="file"
				testid="request-file"
				:prompt="t('pickFile')"
				:drop="t('dropFile')"
				:other="t('otherFile')"
				:hint="fileHint"
			/>
			<Button
				type="submit"
				size="lg"
				block
				:leading-icon="Send"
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
			<span class="text-[13px] leading-normal text-muted">
				{{
					t('expires', {
						date: new Date(info.expiresAt).toLocaleDateString(
							locale
						),
					})
				}}
				·
				{{ t('requestRemaining', { count: info.remaining }) }}
			</span>
		</form>
	</PublicCard>
</template>
