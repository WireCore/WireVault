<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import {
		Alert,
		Avatar,
		Badge,
		Button,
		CopyButton,
		Field,
		Input,
		Switch,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import SettingsCard from '../components/settings/SettingsCard.vue';
	import SettingsFrame from '../components/settings/SettingsFrame.vue';
	import SiemWebhooks from '../components/settings/SiemWebhooks.vue';
	import * as adminApi from '@wirevault/client/lib/adminApi';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { useSessionStore } from '@wirevault/client/stores/session';

	const { t, locale } = useI18n();
	const items = useItemsStore();
	// Opened first (a reload): the sidebar needs the vaults.
	onMounted(() => {
		if (!items.vaults.length) void items.load().catch(() => {});
	});
	const session = useSessionStore();

	const users = ref<adminApi.AdminUser[]>([]);
	const invites = ref<adminApi.Invite[]>([]);
	const email = ref('');
	const error = ref('');
	const busy = ref(false);
	const invite = ref<adminApi.Link | null>(null);
	const reset = ref<(adminApi.Link & { email: string }) | null>(null);

	// The file limits, edited in MiB (the API speaks bytes).
	const MiB = 1024 * 1024;
	const limitNames = [
		'sendMaxFileBytes',
		'sendQuotaPerAccountBytes',
		'attachmentMaxFileBytes',
		'attachmentQuotaPerOwnerBytes',
	] as const;
	const limits = ref<Record<string, string>>({});
	const limitMax = ref<adminApi.StorageLimits | null>(null);
	const limitsSaved = ref(false);
	const sweep = ref<{ at: string | null; missingFiles: number } | null>(null);

	async function load() {
		let storage;
		[users.value, invites.value, storage, sweep.value] = await Promise.all([
			adminApi.listUsers(),
			adminApi.listInvites(),
			adminApi.getStorageLimits(),
			adminApi.getStorageSweep(),
		]);
		limitMax.value = storage.max;
		limits.value = Object.fromEntries(
			limitNames.map((name) => [
				name,
				// eslint-disable-next-line security/detect-object-injection -- name from limitNames
				String(Math.round(storage.limits[name] / MiB)),
			])
		);
	}

	// Set when the server wants a fresh session (403 A-RA): the action runs
	// again after the login password.
	const pending = ref<(() => Promise<void>) | null>(null);

	async function act(action: () => Promise<void>, retry = false) {
		error.value = '';
		busy.value = true;
		try {
			await action();
			pending.value = null;
		} catch (e) {
			const code = errorCode(e);
			if (code === 'A-RA' && !retry) pending.value = action;
			else {
				pending.value = null;
				error.value =
					code === 'A-2FS'
						? t('admin.selfFirst')
						: t('errors.generic');
			}
		} finally {
			busy.value = false;
		}
	}

	onMounted(() => act(load));

	const createInvite = () =>
		act(async () => {
			invite.value = await adminApi.createInvite(
				email.value || undefined
			);
			email.value = '';
			invites.value = await adminApi.listInvites();
		});

	const revoke = (id: string) =>
		act(async () => {
			await adminApi.revokeInvite(id);
			invites.value = await adminApi.listInvites();
		});

	// Bumped to redraw the checkbox when the change was refused.
	const toggleKey = ref(0);
	const setRequire = (enabled: boolean) =>
		act(async () => {
			try {
				await adminApi.setRequire2fa(enabled);
				session.instance!.require2fa = enabled;
				// The router must know a passkey-only admin has 2FA.
				if (enabled) await session.refreshPasskeys();
			} catch (e) {
				toggleKey.value++;
				throw e;
			}
		});

	async function reset2fa(user: adminApi.AdminUser) {
		const sure = await confirm({
			title: t('admin.reset2faTitle'),
			description: t('admin.reset2faBody', { email: user.email }),
			confirmLabel: t('admin.reset2fa'),
			cancelLabel: t('twoFactor.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		await act(async () => {
			await adminApi.reset2fa(user.id);
			users.value = await adminApi.listUsers();
		});
	}

	const saveLimits = () =>
		act(async () => {
			limitsSaved.value = false;
			await adminApi.setStorageLimits(
				Object.fromEntries(
					limitNames.map((name) => [
						name,
						// eslint-disable-next-line security/detect-object-injection -- name from limitNames
						Number(limits.value[name]) * MiB,
					])
				) as adminApi.StorageLimits
			);
			limitsSaved.value = true;
		});

	const createReset = (user: adminApi.AdminUser) =>
		act(async () => {
			reset.value = {
				...(await adminApi.createPasswordReset(user.id)),
				email: user.email,
			};
		});
</script>

<template>
	<SettingsFrame current="admin" :subtitle="t('admin.subtitle')">
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<ReauthPrompt
			v-if="pending"
			@done="act(pending!, true)"
			@cancel="pending = null"
		/>

		<SettingsCard :title="t('admin.users')">
			<div class="overflow-x-auto">
				<table class="w-full border-collapse text-left">
					<thead>
						<tr class="text-[13px] text-muted">
							<th class="py-2 pe-3 font-medium">
								{{ t('admin.account') }}
							</th>
							<th class="py-2 pe-3 font-medium">
								{{ t('admin.role') }}
							</th>
							<th class="py-2 pe-3 font-medium">
								{{ t('admin.keys') }}
							</th>
							<th class="py-2 pe-3 font-medium">
								{{ t('admin.twoFactor') }}
							</th>
							<th class="py-2"></th>
						</tr>
					</thead>
					<tbody>
						<tr
							v-for="user in users"
							:key="user.id"
							class="border-t border-line"
						>
							<td class="py-2.5 pe-3">
								<span class="flex min-w-0 items-center gap-3">
									<Avatar :name="user.email" />
									<span class="break-all">{{
										user.email
									}}</span>
								</span>
							</td>
							<td class="py-2.5 pe-3">
								{{
									user.instanceRole === 'admin'
										? t('admin.roleAdmin')
										: t('admin.roleUser')
								}}
							</td>
							<td class="py-2.5 pe-3" data-testid="has-keys">
								{{
									user.hasKeys
										? t('admin.yes')
										: t('admin.no')
								}}
							</td>
							<td class="py-2.5 pe-3" data-testid="two-factor">
								<Badge
									:variant="
										user.twoFactor ? 'success' : 'warn'
									"
									>{{
										user.twoFactor
											? t('admin.on')
											: t('admin.missing')
									}}</Badge
								>
							</td>
							<td class="py-2.5">
								<span class="flex flex-wrap justify-end gap-2">
									<Button
										size="sm"
										variant="secondary"
										@click="createReset(user)"
										>{{ t('admin.resetLink') }}</Button
									>
									<Button
										v-if="user.id !== session.user?.id"
										size="sm"
										variant="secondary"
										@click="reset2fa(user)"
										>{{ t('admin.reset2fa') }}</Button
									>
								</span>
							</td>
						</tr>
					</tbody>
				</table>
			</div>
			<div v-if="reset" class="flex flex-col gap-2">
				<Alert status="warn">{{ t('admin.resetHint') }}</Alert>
				<Alert v-if="reset.mailed" status="success">{{
					t('admin.resetSent')
				}}</Alert>
				<template v-else>
					<p class="m-0">
						{{ t('admin.resetFor', { email: reset.email }) }}
					</p>
					<CopyButton :value="reset.link" show-value />
				</template>
			</div>
		</SettingsCard>

		<SettingsCard :title="t('admin.inviteTitle')">
			<form
				data-testid="invite-form"
				class="flex flex-col gap-4"
				@submit.prevent="createInvite"
			>
				<Field :label="t('admin.inviteEmail')">
					<Input v-model="email" type="email" autocomplete="off" />
				</Field>
				<div>
					<Button type="submit" :loading="busy">{{
						t('admin.inviteSubmit')
					}}</Button>
				</div>
			</form>
			<div v-if="invite" class="flex flex-col gap-2">
				<Alert v-if="invite.mailed" status="success">{{
					t('admin.inviteSent')
				}}</Alert>
				<template v-else>
					<p class="m-0">{{ t('admin.inviteLink') }}</p>
					<CopyButton :value="invite.link" show-value />
				</template>
			</div>
			<h3 class="m-0 mt-2 font-semibold">{{ t('admin.openInvites') }}</h3>
			<p v-if="!invites.length" class="m-0 text-muted">
				{{ t('admin.noInvites') }}
			</p>
			<ul v-else class="m-0 flex list-none flex-col gap-2 p-0">
				<li
					v-for="item in invites"
					:key="item.id"
					class="flex flex-wrap items-center justify-between gap-2"
				>
					<span class="min-w-0 break-all"
						>{{ item.email ?? t('admin.anyone') }},
						{{
							t('admin.expires', {
								date: new Date(item.expiresAt).toLocaleString(),
							})
						}}</span
					>
					<Button
						size="sm"
						variant="secondary"
						@click="revoke(item.id)"
						>{{ t('admin.revoke') }}</Button
					>
				</li>
			</ul>
		</SettingsCard>

		<SettingsCard :title="t('admin.instance')">
			<div class="flex flex-col gap-1">
				<Switch
					:key="toggleKey"
					:checked="!!session.instance?.require2fa"
					@update:checked="setRequire(!!$event)"
					>{{ t('admin.require2fa') }}</Switch
				>
				<p class="m-0 text-muted">{{ t('admin.require2faHint') }}</p>
			</div>
		</SettingsCard>

		<SettingsCard
			v-if="limitMax"
			:title="t('admin.storageTitle')"
			:hint="t('admin.storageHint')"
		>
			<form
				data-testid="storage-form"
				class="flex flex-col gap-4"
				@submit.prevent="saveLimits"
			>
				<Field
					v-for="name in limitNames"
					:key="name"
					:label="t(`admin.${name}`)"
					:helper-text="
						t('admin.storageMax', { max: limitMax[name] / MiB })
					"
				>
					<Input
						v-model="limits[name]"
						:data-testid="name"
						type="number"
						min="1"
						step="1"
						:max="limitMax[name] / MiB"
					/>
				</Field>
				<div>
					<Button type="submit" :loading="busy">{{
						t('admin.storageSave')
					}}</Button>
				</div>
			</form>
			<Alert v-if="limitsSaved" status="success">{{
				t('admin.storageSaved')
			}}</Alert>
			<p v-if="sweep" class="m-0 text-muted" data-testid="storage-sweep">
				{{
					sweep.at
						? t('admin.sweepAt', {
								at: new Date(sweep.at).toLocaleString(locale),
							})
						: t('admin.sweepNever')
				}}
			</p>
			<Alert
				v-if="sweep?.missingFiles"
				status="warn"
				data-testid="storage-missing"
				>{{ t('admin.sweepMissing', { n: sweep.missingFiles }) }}</Alert
			>
		</SettingsCard>

		<SettingsCard><SiemWebhooks /></SettingsCard>
	</SettingsFrame>
</template>
