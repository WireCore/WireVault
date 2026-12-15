<script setup lang="ts">
	import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
	import {
		Alert,
		Button,
		CopyButton,
		PasswordInput,
		Progress,
	} from '@wirecore/wirelayer-vue';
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
		info.value ? new Date(info.value.expiresAt).toLocaleString(locale) : ''
	);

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
	<section class="flex flex-col gap-4" data-testid="send-public">
		<p v-if="state === 'loading'" role="status">{{ t('loading') }}</p>
		<Alert
			v-if="error"
			:status="state === 'gone' ? 'info' : 'danger'"
			data-testid="send-error"
			>{{ error }}</Alert
		>
		<template v-if="info && (state === 'ready' || state === 'opening')">
			<dl class="flex flex-col gap-1" data-testid="send-info">
				<dd>{{ t(info.kind === 'file' ? 'kindFile' : 'kindText') }}</dd>
				<dd>{{ t('size', { size }) }}</dd>
				<dd>{{ t('expires', { date: expires }) }}</dd>
			</dl>
			<form class="flex flex-col gap-3" @submit.prevent="open">
				<template v-if="info.password">
					<p>{{ t('passwordNeeded') }}</p>
					<label class="flex flex-col gap-1">
						<span class="text-sm font-medium">{{
							t('password')
						}}</span>
						<PasswordInput
							v-model="password"
							data-testid="send-password"
							autocomplete="off"
							required
						/>
					</label>
				</template>
				<Alert status="warn" data-testid="send-warning">{{
					t('openWarning')
				}}</Alert>
				<Button
					type="submit"
					data-testid="send-open"
					:disabled="state === 'opening'"
					>{{ t(state === 'opening' ? 'opening' : 'open') }}</Button
				>
				<Progress
					v-if="state === 'opening'"
					:label="t('opening')"
					:value="Math.round(share * 100)"
				/>
			</form>
		</template>
		<template v-if="state === 'done'">
			<h2 v-if="title" class="font-semibold" data-testid="send-title">
				{{ title }}
			</h2>
			<p v-if="sender" data-testid="send-sender">
				{{ t('from', { sender }) }}
			</p>
			<template v-if="text !== null">
				<pre
					data-testid="send-text"
					class="max-h-[60vh] overflow-auto rounded border p-2 whitespace-pre-wrap"
					>{{ text }}</pre>
				<CopyButton :value="text" :label="t('copy')" />
			</template>
			<template v-if="file">
				<p>{{ t('downloadHint') }}</p>
				<a
					:href="file.url"
					:download="file.name"
					data-testid="send-download"
					class="underline"
					>{{ t('download', { name: file.name }) }}</a
				>
			</template>
		</template>
	</section>
</template>
