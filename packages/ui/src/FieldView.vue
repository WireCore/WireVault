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
	// One value: a click anywhere on the row copies it. Keys, a passkey and
	// yes/no have several values or none.
	const copyable = computed(() =>
		props.field.type === 'address'
			? address.value.length > 0
			: !!text.value &&
				[...SIMPLE, 'concealed', 'url', 'multiline', 'totp'].includes(
					props.field.type
				)
	);
	// Through the copy button, which is also there for the keyboard; links,
	// buttons and selecting text keep working.
	function copyRow(event: MouseEvent) {
		if (
			!copyable.value ||
			(event.target as HTMLElement).closest('a, button') ||
			getSelection()?.toString()
		)
			return;
		(event.currentTarget as HTMLElement)
			.querySelector<HTMLElement>('[data-part=trigger]')
			?.click();
	}
	const copyLabel = (what: string) => t('vault.copy', { label: what });
</script>

<template>
	<div
		:data-testid="`field-${field.id}`"
		class="group flex min-w-0 items-center gap-2 px-4 py-2"
		:class="copyable && 'cursor-pointer transition-colors hover:bg-line/60'"
		@click="copyRow"
	>
		<div class="flex min-w-0 grow flex-col">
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
				<span
					>{{ t('vault.passkeyUser') }}: {{ passkey.userName }}</span
				>
				<span
					>{{ t('vault.passkeyCreated') }}:
					{{ new Date(passkey.createdAt).toLocaleDateString() }}</span
				>
			</template>

			<template v-else-if="field.type === 'totp'">
				<TotpCode
					:secret="text"
					:label="label"
					@copied="emit('copied')"
				/>
			</template>

			<span
				v-else-if="field.type === 'concealed'"
				class="min-w-0 font-mono break-all whitespace-pre-wrap"
				>{{ revealed ? text : '••••••••' }}</span
			>
			<Markdown v-else-if="field.type === 'multiline'" :source="text" />
			<span v-else-if="field.type === 'boolean'">{{
				field.value ? t('vault.yes') : t('vault.no')
			}}</span>
			<template v-else-if="field.type === 'address'">
				<span v-for="line in address" :key="line">{{ line }}</span>
			</template>
			<a
				v-else-if="field.type === 'url' && href"
				:href="href"
				target="_blank"
				rel="noopener noreferrer"
				class="min-w-0 self-start break-all underline"
				>{{ text }}</a
			>
			<span v-else class="min-w-0 break-all">{{ text }}</span>
		</div>
		<!-- With a mouse the buttons show on hover; the TOTP code brings its own. -->
		<div
			v-if="copyable && field.type !== 'totp'"
			class="flex shrink-0 items-center group-hover:opacity-100 focus-within:opacity-100 [@media(hover:hover)]:opacity-0"
		>
			<IconButton
				v-if="field.type === 'concealed'"
				variant="text"
				size="sm"
				:icon="revealed ? EyeOff : Eye"
				:label="revealed ? t('vault.hide') : t('vault.show')"
				@click="revealed = !revealed"
			/>
			<CopyButton
				:value="field.type === 'address' ? address.join('\n') : text"
				:label="copyLabel(label)"
				@click="emit('copied')"
			/>
		</div>
	</div>
</template>
