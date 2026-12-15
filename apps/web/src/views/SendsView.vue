<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, confirm } from '@wirecore/wirelayer-vue';
	import { errorCode } from '@wirevault/client/lib/errors';
	import type { SendRequestDto } from '@wirevault/client/lib/sendApi';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useSendsStore } from '@wirevault/client/stores/sends';
	import { formatBytes } from '@wirevault/ui/attachments';
	import { useErrorText } from '@wirevault/ui/errorText';
	import LinkDialog from '../components/send/LinkDialog.vue';
	import RequestDialog from '../components/send/RequestDialog.vue';
	import SendDialog from '../components/send/SendDialog.vue';
	import { plainSize } from '../send/model';

	// The own Sends and Reverse Send requests. A new link is shown once
	// (`LinkDialog`): its key is stored nowhere, so the list cannot show it
	// again. Titles and labels come from the owner's sealed `ownerMeta`.
	const { t, locale } = useI18n();
	const errorText = useErrorText();
	const items = useItemsStore();
	const sends = useSendsStore();

	const error = ref('');
	const notice = ref('');
	const busy = ref(false);
	const sendOpen = ref(false);
	const requestOpen = ref(false);
	const link = ref('');

	const date = (iso: string) => new Date(iso).toLocaleString(locale.value);
	const size = (sealed: number) =>
		formatBytes(plainSize(sealed), locale.value);
	const vaultName = (id: string) =>
		items.vaults.find((v) => v.id === id)?.name ?? '–';

	async function run(action: () => Promise<unknown>) {
		if (busy.value) return;
		busy.value = true;
		error.value = notice.value = '';
		try {
			await action();
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}

	// Opened directly (reload): the vaults are not loaded yet.
	onMounted(() =>
		run(async () => {
			if (!items.vaults.length) await items.load();
			await sends.load();
		})
	);

	async function removeSend(id: string) {
		const sure = await confirm({
			title: t('send.deleteTitle'),
			description: t('send.deleteBody'),
			confirmLabel: t('send.delete'),
			cancelLabel: t('send.cancel'),
			status: 'danger',
		});
		if (sure) await run(() => sends.deleteSend(id));
	}

	async function removeRequest(id: string) {
		const sure = await confirm({
			title: t('send.deleteRequestTitle'),
			description: t('send.deleteRequestBody'),
			confirmLabel: t('send.delete'),
			cancelLabel: t('send.cancel'),
			status: 'danger',
		});
		if (sure) await run(() => sends.deleteRequest(id));
	}

	// Submissions the last intake could not take in, by request: they stay
	// on the server until taken in or discarded.
	const failures = ref(
		new Map<string, { id: string; createdAt: string; reason: string }[]>()
	);

	// A submission that does not open (garbage, or sealed for another key)
	// gets its own text; anything else the usual one.
	const DAMAGED = [
		'DECRYPT_FAILED',
		'INVALID_ENVELOPE',
		'INVALID_PUBLIC_KEY',
	];
	const reason = (e: unknown) =>
		e instanceof SyntaxError ||
		(!errorCode(e) && DAMAGED.includes((e as Error | null)?.message ?? ''))
			? t('send.undecryptable')
			: errorText(e);

	const intake = (r: SendRequestDto) =>
		run(async () => {
			const { taken, failed } = await sends.intake(r);
			failures.value.set(
				r.id,
				failed.map((f) => ({
					id: f.id,
					createdAt: f.createdAt,
					reason: reason(f.error),
				}))
			);
			notice.value = failed.length
				? t('send.intakeMixed', { taken, failed: failed.length })
				: t('send.intaken', { count: taken });
		});

	async function discard(requestId: string, submissionId: string) {
		const sure = await confirm({
			title: t('send.discardTitle'),
			description: t('send.discardBody'),
			confirmLabel: t('send.discard'),
			cancelLabel: t('send.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		await run(async () => {
			await sends.discardSubmission(requestId, submissionId);
			failures.value.set(
				requestId,
				(failures.value.get(requestId) ?? []).filter(
					(f) => f.id !== submissionId
				)
			);
		});
	}
</script>

<template>
	<main class="mx-auto flex max-w-3xl flex-col gap-6 p-6">
		<header class="flex flex-col gap-1">
			<h1 class="text-xl font-semibold">{{ t('send.title') }}</h1>
			<p>{{ t('send.subtitle') }}</p>
			<RouterLink :to="{ name: 'home' }">{{ t('send.back') }}</RouterLink>
		</header>
		<Alert v-if="error" status="danger" data-testid="sends-error">{{
			error
		}}</Alert>
		<Alert v-if="notice" status="success" data-testid="sends-notice">{{
			notice
		}}</Alert>

		<section class="flex flex-col gap-3">
			<div class="flex items-center justify-between gap-2">
				<h2 class="font-semibold">{{ t('send.sends') }}</h2>
				<Button data-testid="send-new" @click="sendOpen = true">{{
					t('send.newSend')
				}}</Button>
			</div>
			<p class="text-sm">{{ t('send.linkOnce') }}</p>
			<p v-if="!sends.sends.length">{{ t('send.noSends') }}</p>
			<ul class="flex flex-col gap-2">
				<li
					v-for="s in sends.sends"
					:key="s.id"
					data-testid="send-row"
					class="flex flex-wrap items-center gap-2"
				>
					<span class="font-medium" data-testid="send-row-title">{{
						sends.owned.get(s.id)?.title ||
						t(s.kind === 'file' ? 'send.kindFile' : 'send.kindText')
					}}</span>
					<span v-if="sends.owned.get(s.id)?.title" class="text-sm">{{
						t(s.kind === 'file' ? 'send.kindFile' : 'send.kindText')
					}}</span>
					<span class="text-sm">{{ size(s.size) }}</span>
					<span class="text-sm">{{
						t('send.expires', { date: date(s.expiresAt) })
					}}</span>
					<span class="text-sm" data-testid="send-views">{{
						s.maxViews
							? t('send.views', {
									views: s.views,
									max: s.maxViews,
								})
							: t('send.viewsUnlimited', { views: s.views })
					}}</span>
					<span v-if="s.password" class="text-sm">{{
						t('send.withPassword')
					}}</span>
					<Button
						variant="secondary"
						size="sm"
						data-testid="send-delete"
						:disabled="busy"
						@click="removeSend(s.id)"
						>{{ t('send.delete') }}</Button
					>
				</li>
			</ul>
		</section>

		<section class="flex flex-col gap-3">
			<div class="flex items-center justify-between gap-2">
				<h2 class="font-semibold">{{ t('send.requests') }}</h2>
				<Button data-testid="request-new" @click="requestOpen = true">{{
					t('send.newRequest')
				}}</Button>
			</div>
			<p class="text-sm">{{ t('send.requestsHint') }}</p>
			<p v-if="!sends.requests.length">{{ t('send.noRequests') }}</p>
			<ul class="flex flex-col gap-2">
				<li
					v-for="r in sends.requests"
					:key="r.id"
					data-testid="request-row"
					class="flex flex-wrap items-center gap-2"
				>
					<span class="font-medium" data-testid="request-row-label">{{
						sends.owned.get(r.id)?.label || vaultName(r.vaultId)
					}}</span>
					<span v-if="sends.owned.get(r.id)?.label" class="text-sm">{{
						vaultName(r.vaultId)
					}}</span>
					<span class="text-sm">{{
						t('send.expires', { date: date(r.expiresAt) })
					}}</span>
					<span class="text-sm">{{
						t('send.submissions', {
							count: r.submissions,
							max: r.maxSubmissions,
						})
					}}</span>
					<span class="text-sm" data-testid="request-pending">{{
						t('send.pending', { count: r.pending })
					}}</span>
					<Button
						size="sm"
						data-testid="request-intake"
						:disabled="busy"
						@click="intake(r)"
						>{{ t('send.intake') }}</Button
					>
					<Button
						variant="secondary"
						size="sm"
						data-testid="request-delete"
						:disabled="busy"
						@click="removeRequest(r.id)"
						>{{ t('send.delete') }}</Button
					>
					<ul
						v-if="failures.get(r.id)?.length"
						class="flex w-full flex-col gap-1"
					>
						<li
							v-for="f in failures.get(r.id)"
							:key="f.id"
							data-testid="intake-failure"
							class="flex flex-wrap items-center gap-2 text-sm"
						>
							<span>{{
								t('send.failedSubmission', {
									date: date(f.createdAt),
									reason: f.reason,
								})
							}}</span>
							<Button
								variant="secondary"
								size="sm"
								data-testid="intake-discard"
								:disabled="busy"
								@click="discard(r.id, f.id)"
								>{{ t('send.discard') }}</Button
							>
						</li>
					</ul>
				</li>
			</ul>
		</section>

		<SendDialog v-model:open="sendOpen" @created="link = $event" />
		<RequestDialog v-model:open="requestOpen" @created="link = $event" />
		<LinkDialog v-model:link="link" />
	</main>
</template>
