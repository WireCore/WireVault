<script setup lang="ts">
	import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
	import {
		Alert,
		Button,
		PasswordInput,
		Progress,
	} from '@wirecore/wirelayer-vue';
	import { Check, Copy, Download } from '@lucide/vue';
	import type { CryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { errorCode } from '@wirevault/client/lib/errors';
	import {
		joinText,
		openPublicSend,
		sendInfo,
		type SendInfo,
	} from '@wirevault/client/lib/sendApi';
	import { formatBytes } from '@wirevault/ui/attachments';
	import { locale, t } from '../send/i18n';
	import PublicCard from '../send/PublicCard.vue';
	import { useCopy } from '../send/useCopy';
	import { plainSize, publicError } from '../send/model';

	// `/s/:id` without a session: the info first, then an explicit open
	// (one view), then the content, decrypted here. A file is offered for
	// download only once the block reader finished, and never shown.
	const props = defineProps<{
		id: string;
		linkKey: Uint8Array | null;
		crypto: CryptoApi;
	}>();

	const info = ref<SendInfo | null>(null);
	const state = ref<'loading' | 'ready' | 'opening' | 'done' | 'gone'>(
		'loading'
	);
	const error = ref('');
	const password = ref('');
	const share = ref(0);
	const sender = ref<string | null>(null);
	const title = ref('');
	const text = ref<string | null>(null);
	const file = ref<{ url: string; name: string } | null>(null);

	const size = computed(() =>
		formatBytes(plainSize(info.value?.size ?? 0), locale)
	);
	const expires = computed(() =>
		info.value
			? new Date(info.value.expiresAt).toLocaleDateString(locale)
			: ''
	);
	const {
		state: copyState,
		status: copyStatus,
		copy,
	} = useCopy(() => text.value ?? '', {
		copied: t('copied'),
		failed: t('copyFailed'),
	});

	onMounted(async () => {
		if (!props.linkKey) {
			error.value = t('invalid');
			state.value = 'gone';
			return;
		}
		try {
			info.value = await sendInfo(props.id);
			state.value = 'ready';
		} catch (e) {
			error.value = publicError(e);
			state.value = errorCode(e) === 'SN-GONE' ? 'gone' : 'ready';
		}
	});

	async function open() {
		if (!info.value || !props.linkKey) return;
		state.value = 'opening';
		error.value = '';
		share.value = 0;
		try {
			const sealed = info.value.size || 1;
			const opened = await openPublicSend(
				props.crypto,
				props.id,
				props.linkKey,
				info.value,
				password.value,
				(bytes) => (share.value = bytes / sealed)
			);
			sender.value = opened.sender;
			title.value = opened.meta.title ?? '';
			if (opened.kind === 'text') text.value = joinText(opened.parts);
			else
				file.value = {
					// Never a type the browser would render.
					url: URL.createObjectURL(
						new Blob(opened.parts, {
							type: 'application/octet-stream',
						})
					),
					name: opened.meta.name || 'download',
				};
			state.value = 'done';
			// Spent: the view is used. The page's copy is zeroed; the
			// worker's message copies are left to garbage collection.
			// eslint-disable-next-line vue/no-mutating-props -- zeroing the key in place on purpose
			props.linkKey.fill(0);
		} catch (e) {
			const gone = errorCode(e) === 'SN-GONE';
			error.value = publicError(e);
			// A wrong password counts no view: the form stays.
			state.value = gone && !info.value.password ? 'gone' : 'ready';
		} finally {
			password.value = '';
		}
	}

	onBeforeUnmount(() => {
		if (file.value) URL.revokeObjectURL(file.value.url);
	});
</script>

<template>
	<PublicCard
		v-if="state === 'loading'"
		:title="t('loading')"
		role="status"
	/>
	<PublicCard v-else-if="state === 'gone'" :title="t('goneTitle')">
		<p
			class="m-0 text-sm leading-normal text-muted"
			data-testid="send-error"
		>
			{{ error }}
		</p>
		<span class="text-sm leading-normal text-muted">{{
			t('goneHint')
		}}</span>
	</PublicCard>
	<PublicCard v-else-if="!info" :title="t('title')">
		<Alert status="danger" data-testid="send-error">{{ error }}</Alert>
	</PublicCard>
	<PublicCard
		v-else-if="state === 'ready' || state === 'opening'"
		data-testid="send-public"
		:title="t('title')"
		:subtitle="
			t('summary', {
				kind: t(info.kind === 'file' ? 'kindFile' : 'kindText'),
				size,
				date: expires,
			})
		"
		subtitle-testid="send-info"
	>
		<Alert v-if="error" status="danger" data-testid="send-error">{{
			error
		}}</Alert>
		<form class="flex flex-col gap-5" @submit.prevent="open">
			<label v-if="info.password" class="flex flex-col gap-1.5">
				<span class="text-[13px] font-medium">{{ t('password') }}</span>
				<PasswordInput
					v-model="password"
					data-testid="send-password"
					autocomplete="off"
					:placeholder="t('passwordPlaceholder')"
					required
				/>
			</label>
			<Button
				type="submit"
				size="lg"
				block
				data-testid="send-open"
				:disabled="state === 'opening'"
				>{{ t(state === 'opening' ? 'opening' : 'open') }}</Button
			>
			<Progress
				v-if="state === 'opening'"
				:label="t('opening')"
				:value="Math.round(share * 100)"
			/>
			<span
				class="text-[13px] leading-normal text-muted"
				data-testid="send-warning"
				>{{ t('openWarning') }}</span
			>
		</form>
	</PublicCard>
	<PublicCard
		v-else-if="state === 'done'"
		wide
		data-testid="send-public"
		:title="title || t('title')"
		title-testid="send-title"
		:subtitle="
			sender
				? t('fromUntil', { sender, date: expires })
				: t('expires', { date: expires })
		"
		subtitle-testid="send-sender"
	>
		<template v-if="text !== null">
			<pre
				data-testid="send-text"
				class="m-0 max-h-[60vh] overflow-auto rounded-xl border border-line bg-bg-2 px-4 py-3.5 font-mono text-sm leading-[1.7] whitespace-pre-wrap [overflow-wrap:anywhere]"
				>{{ text }}</pre>
			<Button
				size="lg"
				block
				:leading-icon="copyState === 'copied' ? Check : Copy"
				data-testid="send-copy"
				@click="copy"
				>{{
					t(
						copyState === 'copied'
							? 'copied'
							: copyState === 'failed'
								? 'copyFailed'
								: 'copy'
					)
				}}</Button
			>
			<span class="sr-only" role="status">{{ copyStatus }}</span>
		</template>
		<template v-if="file">
			<span class="text-sm leading-normal text-muted">{{
				t('downloadHint')
			}}</span>
			<Button size="lg" block as-child>
				<a
					:href="file.url"
					:download="file.name"
					data-testid="send-download"
					class="min-w-0"
					><Download
						aria-hidden="true"
						class="size-[18px] shrink-0"
					/><span class="truncate">{{
						t('download', { name: file.name })
					}}</span></a
				>
			</Button>
		</template>
	</PublicCard>
</template>
