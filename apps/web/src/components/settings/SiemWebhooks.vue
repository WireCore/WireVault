<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Badge,
		Button,
		CopyButton,
		FormatDateTime,
		Input,
		Switch,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import ReauthPrompt from '../auth/ReauthPrompt.vue';
	import { errorCode } from '@wirevault/client/lib/errors';
	import {
		createWebhook,
		deleteWebhook,
		listWebhooks,
		setWebhookEnabled,
		testWebhook,
		type WebhookDeliveryDto,
		type WebhookDto,
	} from '@wirevault/client/lib/webhookApi';
	import { useErrorText } from '@wirevault/ui/errorText';

	// SIEM webhooks of an org, or of the instance without `orgId`.
	const props = defineProps<{ orgId?: string }>();
	const i18n = useI18n();
	const { t } = i18n;
	const errorText = useErrorText();

	const hooks = ref<WebhookDto[]>([]);
	const url = ref('');
	const error = ref('');
	const busy = ref(false);
	// Set on 403 A-RA: the call runs again after the login password.
	const pending = ref<(() => Promise<void>) | null>(null);
	// Shown once, in memory only, until dismissed.
	const secret = ref('');
	const tested = ref<Record<string, WebhookDeliveryDto>>({});

	async function load() {
		hooks.value = await listWebhooks(props.orgId);
	}

	async function act(action: () => Promise<void>, retry = false) {
		error.value = '';
		busy.value = true;
		try {
			await action();
			pending.value = null;
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !retry) pending.value = action;
			else {
				pending.value = null;
				error.value = errorText(e);
			}
		} finally {
			busy.value = false;
		}
	}
	onMounted(() => act(load));

	const add = () =>
		act(async () => {
			const created = await createWebhook(props.orgId, url.value.trim());
			secret.value = created.secret;
			url.value = '';
			await load();
		});

	const toggle = (hook: WebhookDto, enabled: boolean) =>
		act(async () => {
			await setWebhookEnabled(props.orgId, hook.id, enabled);
			await load();
		});

	const test = (hook: WebhookDto) =>
		act(async () => {
			tested.value[hook.id] = await testWebhook(props.orgId, hook.id);
			await load();
		});

	async function remove(hook: WebhookDto) {
		if (
			!(await confirm({
				title: t('webhooks.deleteTitle'),
				description: t('webhooks.deleteBody', { url: hook.url }),
				confirmLabel: t('webhooks.delete'),
				cancelLabel: t('webhooks.cancel'),
				status: 'danger',
			}))
		)
			return;
		await act(async () => {
			await deleteWebhook(props.orgId, hook.id);
			await load();
		});
	}

	// The HTTP status, or the class of the error (`timeout`, `private`, ...).
	// A known class has a text (`secret`: the stored secret cannot be read).
	const result = (d: WebhookDeliveryDto) =>
		[
			d.status,
			d.error && i18n.te(`webhooks.errors.${d.error}`)
				? t(`webhooks.errors.${d.error}`)
				: d.error,
		]
			.filter((x) => x !== null)
			.join(' ') || '–';
</script>

<template>
	<section class="flex flex-col gap-3" data-testid="webhooks">
		<h3 class="m-0 text-lg font-semibold tracking-tight">
			{{ t('webhooks.title') }}
		</h3>
		<p>
			{{
				t('webhooks.hint', {
					scope: orgId
						? t('webhooks.scopeOrg')
						: t('webhooks.scopeInstance'),
				})
			}}
		</p>
		<Alert v-if="error" status="danger" data-testid="wh-error">{{
			error
		}}</Alert>
		<ReauthPrompt
			v-if="pending"
			@done="act(pending!, true)"
			@cancel="pending = null"
		/>

		<div
			v-if="secret"
			class="flex flex-col gap-2"
			data-testid="wh-secret-box"
		>
			<Alert status="warn">{{ t('webhooks.secretOnce') }}</Alert>
			<code data-testid="wh-secret" class="break-all">{{ secret }}</code>
			<div class="flex gap-2">
				<CopyButton :value="secret" :label="t('webhooks.copy')" />
				<Button
					variant="secondary"
					data-testid="wh-secret-done"
					@click="secret = ''"
					>{{ t('webhooks.done') }}</Button
				>
			</div>
		</div>

		<ul class="flex flex-col gap-4">
			<li
				v-for="hook in hooks"
				:key="hook.id"
				:data-testid="`wh-${hook.id}`"
				class="flex flex-col gap-2"
			>
				<div class="flex flex-wrap items-center gap-2">
					<span class="font-medium break-all">{{ hook.url }}</span>
					<Badge data-testid="wh-state">{{
						hook.enabled ? t('webhooks.on') : t('webhooks.off')
					}}</Badge>
				</div>
				<p
					v-if="hook.failingSince"
					class="text-sm"
					data-testid="wh-failing"
				>
					{{ t('webhooks.failingSince') }}
					<FormatDateTime :value="hook.failingSince" />
				</p>
				<div class="flex flex-wrap items-center gap-2">
					<Switch
						:checked="hook.enabled"
						:disabled="busy"
						data-testid="wh-enabled"
						@update:checked="toggle(hook, !!$event)"
						>{{ t('webhooks.enabled') }}</Switch
					>
					<Button
						size="sm"
						variant="secondary"
						:disabled="busy"
						data-testid="wh-test"
						@click="test(hook)"
						>{{ t('webhooks.test') }}</Button
					>
					<Button
						size="sm"
						variant="secondary"
						:disabled="busy"
						data-testid="wh-delete"
						@click="remove(hook)"
						>{{ t('webhooks.delete') }}</Button
					>
				</div>
				<Alert
					v-if="tested[hook.id]"
					:status="
						tested[hook.id].state === 'delivered'
							? 'success'
							: 'danger'
					"
					data-testid="wh-test-result"
					>{{
						tested[hook.id].state === 'delivered'
							? t('webhooks.testOk', {
									status: tested[hook.id].status,
								})
							: t('webhooks.testFailed', {
									result: result(tested[hook.id]),
								})
					}}</Alert
				>
				<p v-if="!hook.deliveries.length" class="text-sm">
					{{ t('webhooks.noDeliveries') }}
				</p>
				<table v-else class="w-full text-left text-sm">
					<caption class="sr-only">
						{{
							t('webhooks.deliveries')
						}}
					</caption>
					<thead>
						<tr>
							<th>{{ t('webhooks.time') }}</th>
							<th>{{ t('webhooks.kind') }}</th>
							<th>{{ t('webhooks.state') }}</th>
							<th>{{ t('webhooks.result') }}</th>
							<th>{{ t('webhooks.attempts') }}</th>
						</tr>
					</thead>
					<tbody>
						<tr
							v-for="d in hook.deliveries"
							:key="d.id"
							data-testid="wh-delivery"
						>
							<td>
								<FormatDateTime
									:value="d.lastAt ?? d.createdAt"
								/>
							</td>
							<td>{{ d.kind }}</td>
							<td>{{ t(`webhooks.states.${d.state}`) }}</td>
							<td>{{ result(d) }}</td>
							<td>{{ d.attempts }}</td>
						</tr>
					</tbody>
				</table>
			</li>
		</ul>

		<form class="flex flex-wrap items-end gap-2" @submit.prevent="add">
			<label class="flex grow flex-col gap-1">
				<span class="text-sm font-medium">{{ t('webhooks.url') }}</span>
				<Input
					v-model="url"
					type="url"
					required
					maxlength="2048"
					placeholder="https://siem.example.com/wirevault"
					data-testid="wh-url"
				/>
			</label>
			<Button
				type="submit"
				:loading="busy"
				:disabled="!url.trim()"
				data-testid="wh-create"
				>{{ t('webhooks.create') }}</Button
			>
		</form>
	</section>
</template>
