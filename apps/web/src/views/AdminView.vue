<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import {
		Alert,
		Button,
		Checkbox,
		CopyButton,
		Field,
		Input,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import SiemWebhooks from '../components/settings/SiemWebhooks.vue';
	import * as adminApi from '@wirevault/client/lib/adminApi';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { useSessionStore } from '@wirevault/client/stores/session';

	const { t, locale } = useI18n();
	const router = useRouter();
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
	<main class="mx-auto flex max-w-3xl flex-col gap-8 p-6">
		<header class="flex items-center justify-between">
			<h1 class="text-xl font-semibold">{{ t('admin.title') }}</h1>
			<Button
				variant="secondary"
				@click="router.push({ name: 'home' })"
				>{{ t('admin.back') }}</Button
			>
		</header>

		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<ReauthPrompt
			v-if="pending"
			@done="act(pending!, true)"
			@cancel="pending = null"
		/>

		<section class="flex flex-col gap-2">
			<Checkbox
				:key="toggleKey"
				:checked="!!session.instance?.require2fa"
				@update:checked="setRequire(!!$event)"
				>{{ t('admin.require2fa') }}</Checkbox
			>
			<p>{{ t('admin.require2faHint') }}</p>
		</section>

		<section v-if="limitMax" class="flex flex-col gap-4">
			<h2 class="text-lg font-semibold">{{ t('admin.storageTitle') }}</h2>
			<p>{{ t('admin.storageHint') }}</p>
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
				<Button type="submit" :loading="busy">{{
					t('admin.storageSave')
				}}</Button>
			</form>
			<Alert v-if="limitsSaved" status="success">{{
				t('admin.storageSaved')
			}}</Alert>
			<p v-if="sweep" data-testid="storage-sweep">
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
		</section>

		<section class="flex flex-col gap-4">
			<h2 class="text-lg font-semibold">{{ t('admin.users') }}</h2>
			<table class="w-full text-left">
				<thead>
					<tr>
						<th>{{ t('admin.email') }}</th>
						<th>{{ t('admin.role') }}</th>
						<th>{{ t('admin.keys') }}</th>
						<th>{{ t('admin.twoFactor') }}</th>
						<th></th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="user in users" :key="user.id">
						<td>{{ user.email }}</td>
						<td>{{ user.instanceRole }}</td>
						<td data-testid="has-keys">
							{{ user.hasKeys ? t('admin.yes') : t('admin.no') }}
						</td>
						<td data-testid="two-factor">
							{{
								user.twoFactor ? t('admin.yes') : t('admin.no')
							}}
						</td>
						<td class="flex gap-2">
							<Button
								variant="secondary"
								@click="createReset(user)"
								>{{ t('admin.resetLink') }}</Button
							>
							<Button
								v-if="user.id !== session.user?.id"
								variant="secondary"
								@click="reset2fa(user)"
								>{{ t('admin.reset2fa') }}</Button
							>
						</td>
					</tr>
				</tbody>
			</table>
			<div v-if="reset" class="flex flex-col gap-2">
				<Alert status="warn">{{ t('admin.resetHint') }}</Alert>
				<Alert v-if="reset.mailed" status="success">{{
					t('admin.resetSent')
				}}</Alert>
				<template v-else>
					<p>{{ t('admin.resetFor', { email: reset.email }) }}</p>
					<CopyButton :value="reset.link" show-value />
				</template>
			</div>
		</section>

		<section class="flex flex-col gap-4">
			<h2 class="text-lg font-semibold">{{ t('admin.inviteTitle') }}</h2>
			<form
				data-testid="invite-form"
				class="flex flex-col gap-4"
				@submit.prevent="createInvite"
			>
				<Field :label="t('admin.inviteEmail')">
					<Input v-model="email" type="email" autocomplete="off" />
				</Field>
				<Button type="submit" :loading="busy">{{
					t('admin.inviteSubmit')
				}}</Button>
			</form>
			<div v-if="invite" class="flex flex-col gap-2">
				<Alert v-if="invite.mailed" status="success">{{
					t('admin.inviteSent')
				}}</Alert>
				<template v-else>
					<p>{{ t('admin.inviteLink') }}</p>
					<CopyButton :value="invite.link" show-value />
				</template>
			</div>
		</section>

		<section class="flex flex-col gap-4">
			<h2 class="text-lg font-semibold">{{ t('admin.openInvites') }}</h2>
			<p v-if="!invites.length">{{ t('admin.noInvites') }}</p>
			<ul v-else class="flex flex-col gap-2">
				<li
					v-for="item in invites"
					:key="item.id"
					class="flex items-center justify-between gap-2"
				>
					<span
						>{{ item.email ?? t('admin.anyone') }},
						{{
							t('admin.expires', {
								date: new Date(item.expiresAt).toLocaleString(),
							})
						}}</span
					>
					<Button variant="secondary" @click="revoke(item.id)">{{
						t('admin.revoke')
					}}</Button>
				</li>
			</ul>
		</section>

		<SiemWebhooks />
	</main>
</template>
