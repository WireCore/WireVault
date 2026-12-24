<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Eye, EyeOff } from '@lucide/vue';
	import {
		Alert,
		CopyButton,
		IconButton,
		Markdown,
	} from '@wirecore/wirelayer-vue';
	import type { FieldJs } from '@wirevault/core-wasm';
	import TotpCode from './TotpCode.vue';

	type SshKey = {
		privateKey: string | null;
		publicKey: string;
		fingerprint: string;
		keyType: string;
		comment?: string;
		certificate?: string;
	};

	const props = defineProps<{
		field: FieldJs;
		label: string;
		leak?: number;
	}>();
	// Fired when the user copies a value.
	const emit = defineEmits<{ copied: [] }>();
	// The SSH key export is the caller's (the web app downloads files), as is
	// the certificate's status (the core's check).
	defineSlots<{
		'ssh-export'?(props: { ssh: SshKey }): unknown;
		'ssh-certificate'?(props: { ssh: SshKey }): unknown;
	}>();
	const { t } = useI18n();

	const revealed = ref(false);
	const text = computed(() =>
		typeof props.field.value === 'string' ? props.field.value : ''
	);
	// Only web links become links: no `javascript:` from a shared item, no
	// regular expression (matching, global constraints).
	const href = computed(() => {
		if (props.field.match === 'regex') return '';
		try {
			const url = new URL(text.value);
			return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
		} catch {
			return '';
		}
	});
	const ssh = computed(() => props.field.value as SshKey);
	// Never the private key.
	const passkey = computed(
		() =>
			props.field.value as {
				rpId: string;
				userName: string;
				createdAt: string;
			}
	);
	const address = computed(() => {
		const a = (props.field.value ?? {}) as Record<string, string>;
		return [
			a.street,
			[a.postalCode, a.city].filter(Boolean).join(' '),
			a.region,
			a.country,
		].filter(Boolean);
	});
	const SIMPLE = [
		'text',
		'email',
		'phone',
		'number',
		'date',
		'monthYear',
		'select',
		'reference',
	];
	const known = computed(() =>
		[
			...SIMPLE,
			'concealed',
			'url',
			'multiline',
			'totp',
			'boolean',
			'address',
			'sshKey',
			'passkey',
		].includes(props.field.type)
	);
	const copyLabel = (what: string) => t('vault.copy', { label: what });
</script>

<template>
	<div
		:data-testid="`field-${field.id}`"
		class="flex min-w-0 flex-col gap-1 px-4 py-3"
	>
		<span class="text-xs text-muted">{{ label }}</span>
		<Alert v-if="leak" status="warn" data-testid="leak-notice">{{
			t('health.leakNotice', { count: leak }, leak)
		}}</Alert>
		<p v-if="!known">{{ t('vault.unsupportedField') }}</p>

		<template v-else-if="field.type === 'sshKey'">
			<template v-if="ssh">
				<span>{{ t('vault.sshType') }}: {{ ssh.keyType }}</span>
				<span class="break-all"
					>{{ t('vault.sshFingerprint') }}:
					{{ ssh.fingerprint }}</span
				>
				<CopyButton
					:value="ssh.publicKey"
					show-value
					:label="copyLabel(t('vault.sshPublic'))"
					@click="emit('copied')"
				/>
				<template v-if="ssh.certificate">
					<span class="text-xs text-muted">{{
						t('vault.sshCertificate')
					}}</span>
					<CopyButton
						:value="ssh.certificate"
						show-value
						:label="copyLabel(t('vault.sshCertificate'))"
						data-testid="ssh-certificate"
						@click="emit('copied')"
					/>
					<slot name="ssh-certificate" :ssh="ssh" />
				</template>
				<slot name="ssh-export" :ssh="ssh" />
				<div v-if="ssh.privateKey" class="flex flex-col gap-1">
					<span class="text-xs text-muted">{{
						t('vault.sshPrivate')
					}}</span>
					<pre
						v-if="revealed"
						class="break-all whitespace-pre-wrap"
						>{{ ssh.privateKey }}</pre>
					<span v-else>••••••••</span>
					<div class="flex gap-2">
						<IconButton
							variant="text"
							:icon="revealed ? EyeOff : Eye"
							:label="
								revealed ? t('vault.hide') : t('vault.show')
							"
							@click="revealed = !revealed"
						/>
						<CopyButton
							:value="ssh.privateKey"
							:label="copyLabel(t('vault.sshPrivate'))"
							@click="emit('copied')"
						/>
					</div>
				</div>
			</template>
		</template>

		<template v-else-if="field.type === 'passkey'">
			<span>{{ t('vault.passkeyRp') }}: {{ passkey.rpId }}</span>
			<span>{{ t('vault.passkeyUser') }}: {{ passkey.userName }}</span>
			<span
				>{{ t('vault.passkeyCreated') }}:
				{{ new Date(passkey.createdAt).toLocaleDateString() }}</span
			>
		</template>

		<template v-else-if="field.type === 'totp'">
			<TotpCode :secret="text" :label="label" @copied="emit('copied')" />
		</template>

		<div
			v-else-if="field.type === 'concealed'"
			class="flex items-center justify-between gap-2"
		>
			<span class="min-w-0 font-mono break-all whitespace-pre-wrap">{{
				revealed ? text : '••••••••'
			}}</span>
			<div class="flex shrink-0 items-center">
				<IconButton
					variant="text"
					:icon="revealed ? EyeOff : Eye"
					:label="revealed ? t('vault.hide') : t('vault.show')"
					@click="revealed = !revealed"
				/>
				<CopyButton
					:value="text"
					:label="copyLabel(label)"
					@click="emit('copied')"
				/>
			</div>
		</div>

		<div
			v-else-if="field.type === 'multiline'"
			class="flex items-start gap-2"
		>
			<Markdown :source="text" class="grow" />
			<CopyButton
				:value="text"
				:label="copyLabel(label)"
				@click="emit('copied')"
			/>
		</div>
		<span v-else-if="field.type === 'boolean'">{{
			field.value ? t('vault.yes') : t('vault.no')
		}}</span>
		<div
			v-else-if="field.type === 'address'"
			class="flex items-start gap-2"
		>
			<div class="grow">
				<div v-for="line in address" :key="line">{{ line }}</div>
			</div>
			<CopyButton
				:value="address.join('\n')"
				:label="copyLabel(label)"
				@click="emit('copied')"
			/>
		</div>

		<div v-else class="flex items-center justify-between gap-2">
			<a
				v-if="field.type === 'url' && href"
				:href="href"
				target="_blank"
				rel="noopener noreferrer"
				class="min-w-0 break-all underline"
				>{{ text }}</a
			>
			<span v-else class="min-w-0 break-all">{{ text }}</span>
			<CopyButton
				v-if="text"
				:value="text"
				:label="copyLabel(label)"
				@click="emit('copied')"
			/>
		</div>
	</div>
</template>
