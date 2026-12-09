<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import {
		Alert,
		Button,
		CopyButton,
		Field,
		Input,
	} from '@wirecore/wirelayer-vue';
	import * as adminApi from '../lib/adminApi';

	const { t } = useI18n();
	const router = useRouter();

	const users = ref<adminApi.AdminUser[]>([]);
	const invites = ref<adminApi.Invite[]>([]);
	const email = ref('');
	const error = ref('');
	const busy = ref(false);
	const invite = ref<adminApi.Link | null>(null);
	const reset = ref<(adminApi.Link & { email: string }) | null>(null);

	async function load() {
		[users.value, invites.value] = await Promise.all([
			adminApi.listUsers(),
			adminApi.listInvites(),
		]);
	}

	async function act(action: () => Promise<void>) {
		error.value = '';
		busy.value = true;
		try {
			await action();
		} catch {
			error.value = t('errors.generic');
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

		<section class="flex flex-col gap-4">
			<h2 class="text-lg font-semibold">{{ t('admin.users') }}</h2>
			<table class="w-full text-left">
				<thead>
					<tr>
						<th>{{ t('admin.email') }}</th>
						<th>{{ t('admin.role') }}</th>
						<th>{{ t('admin.keys') }}</th>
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
						<td>
							<Button
								variant="secondary"
								@click="createReset(user)"
								>{{ t('admin.resetLink') }}</Button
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
	</main>
</template>
