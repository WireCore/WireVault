<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { File, FileText, Inbox, Plus, Send, Trash2 } from '@lucide/vue';
	import {
		Alert,
		Button,
		EmptyState,
		IconButton,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import { errorCode } from '@wirevault/client/lib/errors';
	import type { SendRequestDto } from '@wirevault/client/lib/sendApi';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useSendsStore } from '@wirevault/client/stores/sends';
	import { formatBytes } from '@wirevault/ui/attachments';
	import { useErrorText } from '@wirevault/ui/errorText';
	import AppFrame from '../components/layout/AppFrame.vue';
	import ListRow from '../components/ListRow.vue';
	import LinkDialog from '../components/send/LinkDialog.vue';
	import RequestDialog from '../components/send/RequestDialog.vue';
	import SendDialog from '../components/send/SendDialog.vue';
	import SubmissionsDialog from '../components/send/SubmissionsDialog.vue';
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
	const loaded = ref(false);
	const sendOpen = ref(false);
	const requestOpen = ref(false);
	const viewed = ref<SendRequestDto | null>(null);
	const link = ref('');
	const linkDetails = ref<{ label: string; value: string }[]>([]);
	const created = (
		url: string,
		details: { label: string; value: string }[] = []
	) => {
		link.value = url;
		linkDetails.value = details;
	};

	const date = (iso: string) =>
		new Date(iso).toLocaleDateString(locale.value);
	const kind = (k: string) =>
		t(k === 'file' ? 'send.kindFile' : 'send.kindText');
	const size = (sealed: number) =>
		formatBytes(plainSize(sealed), locale.value);
	const vaultName = (id: string) =>
		items.vaults.find((v) => v.id === id)?.name ?? '–';
	const requestName = (r: SendRequestDto) =>
		sends.owned.get(r.id)?.label || vaultName(r.vaultId);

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
			loaded.value = true;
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
			forget(requestId, submissionId);
		});
	}

	/// A submission that failed before is taken in or discarded now.
	const forget = (requestId: string, submissionId: string) =>
		failures.value.set(
			requestId,
			(failures.value.get(requestId) ?? []).filter(
				(f) => f.id !== submissionId
			)
		);
</script>

<template>
	<AppFrame>
		<div class="mx-auto flex w-full max-w-4xl flex-col gap-6">
			<header class="flex flex-col gap-1">
				<h1 class="m-0 text-2xl font-semibold tracking-tight">
					{{ t('send.title') }}
				</h1>
				<p class="m-0 text-muted">{{ t('send.subtitle') }}</p>
			</header>
			<Alert v-if="error" status="danger" data-testid="sends-error">{{
				error
			}}</Alert>
			<Alert v-if="notice" status="success" data-testid="sends-notice">{{
				notice
			}}</Alert>

			<div
				v-if="loaded && !sends.sends.length && !sends.requests.length"
				class="grid gap-4 md:grid-cols-2"
			>
				<section
					class="rounded-2xl border border-line"
					data-testid="send-empty"
				>
					<EmptyState
						:icon="Send"
						:title="t('send.emptySendTitle')"
						:description="t('send.emptySendBody')"
						:heading-level="2"
					>
						<template #actions>
							<Button
								:leading-icon="Plus"
								data-testid="send-new"
								@click="sendOpen = true"
								>{{ t('send.newSend') }}</Button
							>
						</template>
					</EmptyState>
				</section>
				<section class="rounded-2xl border border-line">
					<EmptyState
						:icon="Inbox"
						:title="t('send.emptyRequestTitle')"
						:description="t('send.emptyRequestBody')"
						:heading-level="2"
					>
						<template #actions>
							<Button
								:leading-icon="Plus"
								data-testid="request-new"
								@click="requestOpen = true"
								>{{ t('send.newRequest') }}</Button
							>
						</template>
					</EmptyState>
				</section>
			</div>
			<template v-else-if="loaded">
				<section class="flex flex-col gap-3">
					<div
						class="flex flex-wrap items-center justify-between gap-2"
					>
						<h2 class="m-0 text-lg font-semibold">
							{{ t('send.sends') }}
						</h2>
						<Button
							variant="outline"
							:leading-icon="Plus"
							data-testid="send-new"
							@click="sendOpen = true"
							>{{ t('send.newSend') }}</Button
						>
					</div>
					<p v-if="!sends.sends.length" class="m-0 text-muted">
						{{ t('send.noSends') }}
					</p>
					<ul class="m-0 flex list-none flex-col gap-2 p-0">
						<ListRow
							v-for="s in sends.sends"
							:key="s.id"
							data-testid="send-row"
							:icon="s.kind === 'file' ? File : FileText"
							:title="
								sends.owned.get(s.id)?.title || kind(s.kind)
							"
							:subtitle="
								[
									...(sends.owned.get(s.id)?.title
										? [kind(s.kind)]
										: []),
									size(s.size),
									t('send.expires', {
										date: date(s.expiresAt),
									}),
									...(s.password
										? [t('send.withPassword')]
										: []),
								].join(', ')
							"
							title-testid="send-row-title"
						>
							<span
								class="text-sm text-muted"
								data-testid="send-views"
								>{{
									s.maxViews
										? t('send.views', {
												views: s.views,
												max: s.maxViews,
											})
										: t(
												'send.viewsUnlimited',
												{ count: s.views },
												s.views
											)
								}}</span
							>
							<IconButton
								variant="text"
								:icon="Trash2"
								:label="
									t('send.deleteFor', {
										name:
											sends.owned.get(s.id)?.title ||
											kind(s.kind),
									})
								"
								data-testid="send-delete"
								:disabled="busy"
								@click="removeSend(s.id)"
							/>
						</ListRow>
					</ul>
				</section>

				<section class="flex flex-col gap-3">
					<div
						class="flex flex-wrap items-start justify-between gap-2"
					>
						<div class="flex flex-col gap-0.5">
							<h2 class="m-0 text-lg font-semibold">
								{{ t('send.requests') }}
							</h2>
							<p class="m-0 text-sm text-muted">
								{{ t('send.requestsHint') }}
							</p>
						</div>
						<Button
							variant="outline"
							:leading-icon="Plus"
							data-testid="request-new"
							@click="requestOpen = true"
							>{{ t('send.newRequest') }}</Button
						>
					</div>
					<p v-if="!sends.requests.length" class="m-0 text-muted">
						{{ t('send.noRequests') }}
					</p>
					<ul class="m-0 flex list-none flex-col gap-2 p-0">
						<ListRow
							v-for="r in sends.requests"
							:key="r.id"
							data-testid="request-row"
							:icon="Inbox"
							:title="requestName(r)"
							title-testid="request-row-label"
							:subtitle="
								[
									...(sends.owned.get(r.id)?.label
										? [
												t('send.inVault', {
													vault: vaultName(r.vaultId),
												}),
											]
										: []),
									t('send.expires', {
										date: date(r.expiresAt),
									}),
									t('send.submissions', {
										count: r.submissions,
										max: r.maxSubmissions,
									}),
								].join(', ')
							"
						>
							<Button
								v-if="r.pending"
								size="sm"
								variant="outline"
								data-testid="request-view"
								:disabled="busy"
								@click="viewed = r"
								>{{ t('send.view') }}</Button
							>
							<Button
								size="sm"
								:variant="r.pending ? 'primary' : 'outline'"
								data-testid="request-intake"
								:disabled="busy"
								@click="intake(r)"
								><span data-testid="request-pending">{{
									t('send.pending', { count: r.pending })
								}}</span></Button
							>
							<IconButton
								variant="text"
								:icon="Trash2"
								:label="
									t('send.deleteFor', {
										name: requestName(r),
									})
								"
								data-testid="request-delete"
								:disabled="busy"
								@click="removeRequest(r.id)"
							/>
							<template v-if="failures.get(r.id)?.length" #after>
								<ul
									class="m-0 flex list-none flex-col gap-1 p-0"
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
											variant="outline"
											size="sm"
											data-testid="intake-discard"
											:disabled="busy"
											@click="discard(r.id, f.id)"
											>{{ t('send.discard') }}</Button
										>
									</li>
								</ul>
							</template>
						</ListRow>
					</ul>
				</section>
			</template>
		</div>

		<SendDialog v-model:open="sendOpen" @created="created" />
		<RequestDialog v-model:open="requestOpen" @created="created" />
		<SubmissionsDialog
			v-model:request="viewed"
			:title="viewed ? requestName(viewed) : ''"
			:reason="reason"
			@settled="(id: string) => viewed && forget(viewed.id, id)"
		/>
		<LinkDialog v-model:link="link" :details="linkDetails" />
	</AppFrame>
</template>
