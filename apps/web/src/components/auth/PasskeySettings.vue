<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Field,
		Input,
		confirm,
		prompt,
	} from '@wirecore/wirelayer-vue';
	import { authClient } from '../../lib/authClient';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import ReauthPrompt from './ReauthPrompt.vue';

	const { t } = useI18n();
	const session = useSessionStore();

	const name = ref('');
	const error = ref('');
	const busy = ref(false);
	// The registration waits for a fresh session (403 A-RA), then runs again.
	const reauth = ref(false);

	async function guarded(action: () => Promise<void>) {
		error.value = '';
		busy.value = true;
		try {
			await action();
			await session.refreshPasskeys();
		} catch {
			error.value = t('errors.generic');
		} finally {
			busy.value = false;
		}
	}

	onMounted(() => guarded(async () => {}));

	const add = () =>
		guarded(async () => {
			const { error: e } = await authClient.passkey.addPasskey({
				name: name.value.trim() || undefined,
			});
			if (!e) name.value = '';
			else if (errorCode(e) === 'A-RA') reauth.value = true;
			else error.value = t('passkey.failed');
		});

	function reauthDone() {
		reauth.value = false;
		return add();
	}

	const rename = (id: string, current?: string | null) =>
		guarded(async () => {
			const next = await prompt({
				title: t('passkey.renameTitle'),
				label: t('passkey.nameLabel'),
				defaultValue: current ?? '',
				confirmLabel: t('passkey.rename'),
				cancelLabel: t('twoFactor.cancel'),
			});
			if (!next) return;
			const { error: e } = await authClient.passkey.updatePasskey({
				id,
				name: next,
			});
			if (e) error.value = t('errors.generic');
		});

	const remove = (id: string) =>
		guarded(async () => {
			const sure = await confirm({
				title: t('passkey.deleteTitle'),
				description: t('passkey.deleteBody'),
				confirmLabel: t('passkey.delete'),
				cancelLabel: t('twoFactor.cancel'),
				status: 'danger',
			});
			if (!sure) return;
			const { error: e } = await authClient.passkey.deletePasskey({ id });
			if (errorCode(e) === 'A-2FL') error.value = t('passkey.last');
			else if (e) error.value = t('errors.generic');
		});
</script>

<template>
	<section data-testid="passkeys" class="flex flex-col gap-4">
		<h2 class="text-lg font-semibold">{{ t('passkey.title') }}</h2>
		<p>{{ t('passkey.intro') }}</p>
		<Alert v-if="error" status="danger">{{ error }}</Alert>

		<ReauthPrompt
			v-if="reauth"
			@done="reauthDone"
			@cancel="reauth = false"
		/>
		<template v-else>
			<p v-if="!session.passkeys.length">{{ t('passkey.none') }}</p>
			<ul v-else class="flex flex-col gap-2">
				<li
					v-for="item in session.passkeys"
					:key="item.id"
					class="flex items-center justify-between gap-2"
				>
					<span>{{ item.name || t('passkey.unnamed') }}</span>
					<span class="flex gap-2">
						<Button
							variant="secondary"
							:disabled="busy"
							@click="rename(item.id, item.name)"
							>{{ t('passkey.rename') }}</Button
						>
						<Button
							variant="secondary"
							:disabled="busy"
							@click="remove(item.id)"
							>{{ t('passkey.delete') }}</Button
						>
					</span>
				</li>
			</ul>
			<Field :label="t('passkey.nameLabel')">
				<Input v-model="name" autocomplete="off" />
			</Field>
			<div>
				<Button :loading="busy" @click="add">{{
					t('passkey.add')
				}}</Button>
			</div>
		</template>
	</section>
</template>
