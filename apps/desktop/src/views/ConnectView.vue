<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Field,
		Input,
		Spinner,
	} from '@wirecore/wirelayer-vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import AuthLayout from '@web/components/AuthLayout.vue';
	import {
		cancel,
		disconnect,
		finish,
		session,
		start,
		type Started,
	} from '../session';

	const i18n = useI18n();
	const { t } = i18n;
	const errorText = useErrorText();

	const address = ref(session.server ?? '');
	const error = ref('');
	const busy = ref(false);
	// Set while the browser is open: the checked server.
	const waiting = ref<Started | null>(null);

	// Rust rejects with a name, the server with an ApiError.
	function describe(e: unknown) {
		if (typeof e !== 'string') return errorText(e);
		return i18n.te(`connect.errors.${e}`)
			? t(`connect.errors.${e}`)
			: t('connect.errors.failed');
	}

	async function connect() {
		error.value = '';
		busy.value = true;
		try {
			waiting.value = await start(address.value);
			await finish(waiting.value.server);
		} catch (e) {
			if (e !== 'cancelled') error.value = describe(e);
		} finally {
			busy.value = false;
			waiting.value = null;
		}
	}
</script>

<template>
	<AuthLayout :title="t('connect.title')" :subtitle="t('connect.subtitle')">
		<div class="flex flex-col gap-4">
			<template v-if="session.state === 'expired'">
				<Alert status="info" data-testid="connect-expired">{{
					t('connect.expired', { server: session.server })
				}}</Alert>
				<!-- Drops the account's local data instead of connecting again. -->
				<Button
					variant="secondary"
					data-testid="connect-disconnect"
					@click="disconnect()"
					>{{ t('desktop.disconnect') }}</Button
				>
			</template>
			<Alert
				v-if="session.noKeystore"
				status="warn"
				data-testid="connect-no-keystore"
				>{{ t('connect.noKeystore') }}</Alert
			>
			<Alert
				v-if="session.leftovers.length"
				status="warn"
				data-testid="connect-leftovers"
				>{{
					t('connect.leftovers', {
						names: session.leftovers.join(', '),
					})
				}}</Alert
			>
			<Alert v-if="error" status="danger" data-testid="connect-error">{{
				error
			}}</Alert>
			<template v-if="waiting">
				<Alert
					v-if="waiting.insecure"
					status="warn"
					data-testid="connect-insecure"
					>{{
						t('connect.insecure', { server: waiting.server })
					}}</Alert
				>
				<p
					class="m-0 flex items-center justify-center gap-2 text-[13px] text-muted"
				>
					<Spinner size="sm" />{{ t('connect.waiting') }}
				</p>
				<Button
					variant="secondary"
					data-testid="connect-cancel"
					@click="cancel"
					>{{ t('connect.cancel') }}</Button
				>
			</template>
			<form
				v-else
				class="flex flex-col gap-4"
				data-testid="connect-form"
				@submit.prevent="connect"
			>
				<Field
					:label="t('connect.server')"
					:helper-text="t('connect.serverHint')"
				>
					<Input
						v-model="address"
						autocomplete="url"
						placeholder="https://vault.example.com"
						required
					/>
				</Field>
				<Button type="submit" size="lg" block :loading="busy">{{
					t('connect.start')
				}}</Button>
			</form>
		</div>
	</AuthLayout>
</template>
