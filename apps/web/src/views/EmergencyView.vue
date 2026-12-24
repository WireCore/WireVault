<script setup lang="ts">
	import { computed, onMounted, reactive, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Ellipsis, UserPlus } from '@lucide/vue';
	import {
		Alert,
		Button,
		Checkbox,
		Field,
		FormatDateTime,
		IconButton,
		Input,
		Menu,
		NativeSelect,
		PasswordInput,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import WvLogo from '@wirevault/ui/Logo.vue';
	import AppFrame from '../components/layout/AppFrame.vue';
	import ListRow from '../components/ListRow.vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import Fingerprint from '../components/org/Fingerprint.vue';
	import OpenInWebApp from '../components/OpenInWebApp.vue';
	import { useAppHost } from '../host';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { errorCode } from '@wirevault/client/lib/errors';
	import type {
		EmergencyKind,
		OwnedContactDto,
		TrustedContactDto,
	} from '@wirevault/client/lib/emergencyApi';
	import {
		dueContacts,
		useEmergencyStore,
	} from '@wirevault/client/stores/emergency';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useSessionStore } from '@wirevault/client/stores/session';

	// Emergency access: the own trusted people (invite, state, reject,
	// approve early, end) and the contacts that name the user ("for others":
	// accept, request, read, take over). The mails link here.
	const { t, locale } = useI18n();
	const errorText = useErrorText();
	const emergency = useEmergencyStore();
	const items = useItemsStore();
	const session = useSessionStore();
	const orgs = useOrgsStore();
	// The takeover needs a fresh cookie session: the desktop app leaves it to
	// the web app.
	const desktop = useAppHost().kind === 'desktop';

	const email = ref('');
	const kind = ref<EmergencyKind>('view');
	const waitDays = ref('7');
	const error = ref('');
	const info = ref('');
	const busy = ref(false);
	// Set when the server wants a fresh session (403 A-RA).
	const pending = ref<(() => Promise<void>) | null>(null);
	// Orgs only the user holds the org key of (for the takeover warning), and
	// those that could not be checked.
	const soleOrgs = ref<{ sole: string[]; unchecked: string[] }>({
		sole: [],
		unchecked: [],
	});
	// The takeover form of each granted takeover contact.
	const forms = reactive(
		new Map<string, { password: string; repeat: string }>()
	);
	const form = (id: string) => {
		if (!forms.has(id)) forms.set(id, { password: '', repeat: '' });
		return forms.get(id)!;
	};
	// The takeover screen of one granted takeover contact (board
	// Konto-uebernehmen), with its "I understood" box.
	const takeoverId = ref('');
	const understood = ref(false);
	const takeoverContact = computed(() =>
		emergency.trusted.find((c) => c.id === takeoverId.value)
	);
	const startTakeover = (id: string) => {
		understood.value = false;
		error.value = '';
		takeoverId.value = id;
	};
	// Requests in their waiting time: the banner (board Notfallzugriff).
	const requested = computed(() =>
		emergency.contacts.filter(
			(c) => c.state === 'requested' && c.waitEndsAt
		)
	);
	const kindLine = (c: { kind: EmergencyKind; waitDays: number }) =>
		`${t(`emergency.kinds.${c.kind}`)}, ${t('emergency.days', { count: c.waitDays }, c.waitDays)}`;
	// The owner whose account was taken over here.
	const takenOver = ref('');
	const noMail = computed(() => session.instance?.mail === false);

	const kinds = computed(() =>
		(['view', 'takeover'] as const).map((value) => ({
			value,
			label: t(`emergency.kinds.${value}`),
		}))
	);

	async function run(action: () => Promise<void>, retry = false) {
		error.value = '';
		info.value = '';
		busy.value = true;
		try {
			await action();
			pending.value = null;
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !retry) pending.value = action;
			else {
				pending.value = null;
				const message = (e as Error).message;
				error.value =
					message === 'WEAK_PASSWORD'
						? t('vault.weak')
						: errorText(e);
			}
		} finally {
			busy.value = false;
		}
	}

	onMounted(() =>
		run(async () => {
			// Opened directly: the orgs (for the warning) are not loaded yet.
			if (!items.vaults.length) await items.load().catch(() => {});
			await emergency.refresh();
		})
	);

	// Again once the orgs are there (a page opened from a mail link loads
	// them after the choice).
	let checking = 0;
	watch([kind, () => orgs.orgs.map((o) => o.id).join()], async ([now]) => {
		const mine = ++checking;
		const found =
			now === 'takeover'
				? await emergency.soleKeyOrgs()
				: { sole: [], unchecked: [] };
		if (mine === checking) soleOrgs.value = found;
	});

	const invite = () =>
		run(async () => {
			await emergency.invite(
				email.value,
				kind.value,
				Number(waitDays.value)
			);
			email.value = '';
			info.value = t('emergency.invited');
		});

	const contactName = (c: OwnedContactDto) =>
		c.grantee?.name || c.grantee?.email || c.email;
	const ownerName = (c: TrustedContactDto) => c.owner.name || c.owner.email;
	const due = computed(
		() =>
			new Set(
				dueContacts(emergency.contacts, emergency.pinned).map(
					(c) => c.id
				)
			)
	);
	const remaining = (c: { waitEndsAt: string | null }) =>
		Math.max(
			0,
			Math.ceil(
				(Date.parse(c.waitEndsAt ?? '') - Date.now()) / 86_400_000
			)
		);

	async function sure(title: string, description: string, danger = true) {
		return confirm({
			title,
			description,
			confirmLabel: t('emergency.confirm'),
			cancelLabel: t('emergency.cancel'),
			status: danger ? 'danger' : 'warn',
		});
	}

	async function revoke(c: OwnedContactDto) {
		const name = contactName(c);
		const body = [t('emergency.revokeBody', { name })];
		if (c.kind === 'takeover' && c.state === 'granted')
			body.push(t('emergency.revokeTakeover', { name }));
		if (await sure(t('emergency.revokeTitle'), body.join(' ')))
			await run(() => emergency.end(c.id));
	}
	async function approve(c: OwnedContactDto) {
		const name = contactName(c);
		if (
			await sure(
				t('emergency.approveTitle'),
				t(
					c.kind === 'takeover'
						? 'emergency.approveTakeover'
						: 'emergency.approveBody',
					{ name }
				)
			)
		)
			await run(() => emergency.approve(c.id));
	}
	async function leave(c: TrustedContactDto) {
		if (
			await sure(
				t('emergency.leaveTitle'),
				t('emergency.leaveBody', { name: ownerName(c) }),
				false
			)
		)
			await run(() => emergency.end(c.id));
	}

	async function confirmKey(c: OwnedContactDto) {
		const key = c.grantee?.key;
		if (!key) return;
		if (
			await sure(
				t('emergency.confirmKeyTitle'),
				t('emergency.confirmKeyBody', { name: contactName(c) }),
				false
			)
		)
			await run(() => emergency.confirmKey(c.id, key));
	}

	async function takeover(c: TrustedContactDto) {
		const values = form(c.id);
		if (values.password !== values.repeat) {
			error.value = t('vault.mismatch');
			return;
		}
		const name = ownerName(c);
		if (
			!(await sure(
				t('emergency.takeoverConfirmTitle', { name }),
				t('emergency.takeoverConfirmBody')
			))
		)
			return;
		await run(async () => {
			await emergency.takeover(c.id, values.password);
			values.password = values.repeat = '';
			takenOver.value = name;
			takeoverId.value = '';
		});
	}
</script>

<template>
	<div
		v-if="takeoverContact"
		class="flex min-h-screen flex-col items-center justify-center gap-7 bg-bg-2 px-5 py-10 text-fg"
	>
		<div class="flex items-center gap-2.5">
			<WvLogo :size="36" />
			<span class="text-[19px] font-bold tracking-tight">WireVault</span>
		</div>
		<section
			class="flex w-full max-w-[420px] min-w-0 flex-col gap-5 rounded-[20px] border border-line bg-card p-7"
		>
			<header class="flex flex-col gap-0.5">
				<h1
					class="m-0 text-lg font-semibold tracking-tight [overflow-wrap:anywhere]"
				>
					{{
						t('emergency.takeoverCardTitle', {
							name: ownerName(takeoverContact),
						})
					}}
				</h1>
				<p class="m-0 text-pretty text-sm leading-normal text-muted">
					{{ t('emergency.takeoverIntro') }}
				</p>
			</header>
			<Alert v-if="error" status="danger" data-testid="emergency-error">{{
				error
			}}</Alert>
			<ReauthPrompt
				v-if="pending"
				@done="run(pending!, true)"
				@cancel="pending = null"
			/>
			<form
				data-testid="takeover-form"
				class="flex flex-col gap-5"
				@submit.prevent="takeover(takeoverContact)"
			>
				<Field :label="t('vault.newMasterPassword')">
					<PasswordInput
						v-model="form(takeoverContact.id).password"
						autocomplete="new-password"
						required
					/>
				</Field>
				<Field :label="t('vault.masterConfirm')">
					<PasswordInput
						v-model="form(takeoverContact.id).repeat"
						autocomplete="new-password"
						required
					/>
				</Field>
				<Alert
					status="danger"
					:title="t('emergency.takeoverIrreversible')"
					>{{
						t('emergency.takeoverIrreversibleBody', {
							name: ownerName(takeoverContact),
						})
					}}</Alert
				>
				<Checkbox
					v-model:checked="understood"
					data-testid="takeover-understood"
					>{{ t('emergency.takeoverUnderstood') }}</Checkbox
				>
				<Button
					type="submit"
					size="lg"
					block
					:loading="busy"
					:disabled="!understood"
					data-testid="takeover-submit"
					>{{ t('emergency.takeoverSubmit') }}</Button
				>
				<Button
					variant="outline"
					size="lg"
					block
					data-testid="takeover-cancel"
					@click="takeoverId = ''"
					>{{ t('emergency.cancel') }}</Button
				>
			</form>
		</section>
	</div>
	<AppFrame v-else>
		<div class="mx-auto flex w-full max-w-5xl flex-col gap-6">
			<header class="flex flex-col gap-1">
				<h1 class="m-0 text-2xl font-semibold tracking-tight">
					{{ t('emergency.title') }}
				</h1>
				<p class="m-0 text-muted">{{ t('emergency.subtitle') }}</p>
			</header>

			<Alert v-if="info" status="success" data-testid="emergency-info">{{
				info
			}}</Alert>
			<Alert v-if="error" status="danger" data-testid="emergency-error">{{
				error
			}}</Alert>
			<Alert
				v-if="takenOver"
				status="info"
				data-testid="emergency-takeover-done"
				>{{ t('emergency.takeoverDone', { name: takenOver }) }}</Alert
			>
			<ReauthPrompt
				v-if="pending"
				@done="run(pending!, true)"
				@cancel="pending = null"
			/>
			<Alert
				v-for="c in requested"
				:key="c.id"
				status="warn"
				:title="t('emergency.requestedTitle', { name: contactName(c) })"
				:data-testid="`contact-request-${c.email}`"
			>
				{{
					t(
						c.kind === 'takeover'
							? 'emergency.requestedBodyTakeover'
							: 'emergency.requestedBody',
						{
							name: contactName(c),
							date: new Date(
								c.waitEndsAt ?? ''
							).toLocaleDateString(locale),
						}
					)
				}}
				{{
					t(
						'emergency.requestedRemaining',
						{ count: remaining(c) },
						remaining(c)
					)
				}}
				<template #actions>
					<Button
						size="sm"
						variant="outline"
						:loading="busy"
						data-testid="contact-reject"
						@click="run(() => emergency.reject(c.id))"
						>{{ t('emergency.reject') }}</Button
					>
					<Button
						size="sm"
						:loading="busy"
						data-testid="contact-approve"
						@click="approve(c)"
						>{{ t('emergency.approve') }}</Button
					>
				</template>
			</Alert>

			<div class="grid items-start gap-6 lg:grid-cols-[3fr_2fr]">
				<section
					class="flex flex-col gap-3"
					data-testid="emergency-own"
				>
					<div class="flex flex-col gap-0.5">
						<h2 class="m-0 text-lg font-semibold">
							{{ t('emergency.ownTitle') }}
						</h2>
						<p class="m-0 text-sm text-muted">
							{{ t('emergency.ownHint') }}
						</p>
					</div>
					<Alert
						v-if="noMail"
						status="warn"
						data-testid="emergency-no-mail"
						>{{ t('emergency.noMail') }}</Alert
					>
					<Alert
						v-if="emergency.wrapError"
						status="warn"
						data-testid="emergency-wrap-error"
						>{{
							t('emergency.wrapFailed', {
								error: errorText(emergency.wrapError),
							})
						}}</Alert
					>
					<p
						v-if="emergency.loaded && !emergency.contacts.length"
						class="m-0 text-muted"
					>
						{{ t('emergency.noContacts') }}
					</p>
					<ul class="m-0 flex list-none flex-col gap-2 p-0">
						<ListRow
							v-for="c in emergency.contacts"
							:key="c.id"
							:data-testid="`contact-${c.email}`"
							:person="contactName(c)"
							:title="contactName(c)"
							:subtitle="`${kindLine(c)} · ${c.email}`"
						>
							<span
								class="text-sm text-muted"
								data-testid="contact-state"
								>{{ t(`emergency.state.${c.state}`) }}</span
							>
							<Button
								v-if="emergency.needsConfirm.get(c.id)"
								size="sm"
								variant="outline"
								:loading="busy"
								data-testid="contact-confirm-key"
								@click="confirmKey(c)"
								>{{ t('emergency.confirmKey') }}</Button
							>
							<Menu
								v-if="c.state !== 'revoked'"
								:items="[
									{
										value: 'revoke',
										label: t('emergency.revoke'),
										danger: true,
									},
								]"
								placement="bottom-end"
								@select="revoke(c)"
							>
								<IconButton
									variant="text"
									:icon="Ellipsis"
									:label="
										t('emergency.moreFor', {
											name: contactName(c),
										})
									"
									:disabled="busy"
									data-testid="contact-more"
								/>
							</Menu>
							<template #after>
								<div
									class="flex flex-col gap-1 text-[13px] text-muted"
								>
									<p
										v-if="
											c.state === 'requested' &&
											c.waitEndsAt
										"
										class="m-0"
									>
										{{ t('emergency.waitEnds') }}
										<FormatDateTime :value="c.waitEndsAt" />
										({{
											t(
												'emergency.remaining',
												{ count: remaining(c) },
												remaining(c)
											)
										}})
									</p>
									<p
										v-if="
											c.grantee?.key &&
											c.state !== 'revoked'
										"
										class="m-0"
									>
										{{ t('emergency.fingerprint') }}
										<Fingerprint
											class="font-mono"
											:public-key="
												c.grantee.key.publicKey
											"
										/>
									</p>
									<template
										v-if="emergency.needsConfirm.get(c.id)"
									>
										<Alert
											v-if="
												emergency.needsConfirm.get(
													c.id
												) === 'changed'
											"
											status="danger"
											data-testid="contact-key-changed"
											>{{
												t('emergency.keyChanged', {
													name: contactName(c),
												})
											}}</Alert
										>
										<p
											v-else
											class="m-0"
											data-testid="contact-key-new"
										>
											{{
												t('emergency.keyNew', {
													name: contactName(c),
												})
											}}
										</p>
									</template>
									<p
										v-else-if="due.has(c.id)"
										class="m-0"
										data-testid="contact-due"
									>
										{{ t('emergency.wrapsDue') }}
									</p>
								</div>
							</template>
						</ListRow>
					</ul>
				</section>

				<div class="flex flex-col gap-6">
					<section
						class="flex flex-col gap-3 rounded-2xl border border-line p-5"
					>
						<h2 class="m-0 text-lg font-semibold">
							{{ t('emergency.inviteTitle') }}
						</h2>
						<form
							data-testid="emergency-invite"
							class="flex flex-col gap-4"
							@submit.prevent="invite"
						>
							<Field :label="t('emergency.email')">
								<Input
									v-model="email"
									type="email"
									required
									:placeholder="
										t('emergency.emailPlaceholder')
									"
									data-testid="emergency-email"
								/>
							</Field>
							<div class="grid gap-4 sm:grid-cols-2">
								<Field :label="t('emergency.kind')">
									<NativeSelect
										v-model="kind"
										:items="kinds"
										data-testid="emergency-kind"
									/>
								</Field>
								<Field :label="t('emergency.waitDays')">
									<Input
										v-model="waitDays"
										type="number"
										min="1"
										max="30"
										required
										data-testid="emergency-wait"
									/>
								</Field>
							</div>
							<span
								class="text-[13px] leading-normal text-muted"
								>{{ t(`emergency.kindHints.${kind}`) }}</span
							>
							<Alert
								v-if="kind === 'takeover'"
								status="danger"
								data-testid="emergency-takeover-warning"
								>{{ t('emergency.takeoverWarning') }}</Alert
							>
							<Alert
								v-if="
									kind === 'takeover' && soleOrgs.sole.length
								"
								status="danger"
								data-testid="emergency-sole-orgs"
								>{{
									t('emergency.soleKeyOrgs', {
										orgs: soleOrgs.sole.join(', '),
									})
								}}</Alert
							>
							<Alert
								v-if="
									kind === 'takeover' &&
									soleOrgs.unchecked.length
								"
								status="warn"
								data-testid="emergency-sole-unchecked"
								>{{
									t('emergency.soleUnchecked', {
										orgs: soleOrgs.unchecked.join(', '),
									})
								}}</Alert
							>
							<Button
								type="submit"
								:leading-icon="UserPlus"
								:loading="busy"
								data-testid="emergency-invite-submit"
								>{{ t('emergency.invite') }}</Button
							>
						</form>
					</section>

					<section
						class="flex flex-col gap-3"
						data-testid="emergency-trusted"
					>
						<div class="flex flex-col gap-0.5">
							<h2 class="m-0 text-lg font-semibold">
								{{ t('emergency.trustedTitle') }}
							</h2>
							<p class="m-0 text-sm text-muted">
								{{ t('emergency.trustedHint') }}
							</p>
						</div>
						<p
							v-if="emergency.loaded && !emergency.trusted.length"
							class="m-0 text-muted"
						>
							{{ t('emergency.noTrusted') }}
						</p>
						<ul class="m-0 flex list-none flex-col gap-2 p-0">
							<ListRow
								v-for="c in emergency.trusted"
								:key="c.id"
								:data-testid="`trusted-${c.owner.email}`"
								:person="ownerName(c)"
								:title="ownerName(c)"
								:subtitle="`${kindLine(c)} · ${c.owner.email}`"
							>
								<span
									class="text-sm text-muted"
									data-testid="trusted-state"
									>{{ t(`emergency.state.${c.state}`) }}</span
								>
								<template v-if="c.state !== 'revoked'">
									<template v-if="c.state === 'invited'">
										<Button
											size="sm"
											:loading="busy"
											data-testid="trusted-accept"
											@click="
												run(() =>
													emergency.accept(c.id)
												)
											"
											>{{ t('emergency.accept') }}</Button
										>
										<Button
											size="sm"
											variant="outline"
											:loading="busy"
											data-testid="trusted-decline"
											@click="
												run(() => emergency.end(c.id))
											"
											>{{
												t('emergency.decline')
											}}</Button
										>
									</template>
									<template v-else>
										<Button
											v-if="
												c.state === 'ready' ||
												c.state === 'rejected'
											"
											size="sm"
											:loading="busy"
											data-testid="trusted-request"
											@click="
												run(() =>
													emergency.request(c.id)
												)
											"
											>{{
												t('emergency.request')
											}}</Button
										>
										<Button
											v-if="
												c.state === 'granted' &&
												c.kind === 'view'
											"
											size="sm"
											as-child
										>
											<RouterLink
												:to="{
													name: 'emergency-vault',
													params: { contactId: c.id },
												}"
												data-testid="trusted-open"
												>{{
													t('emergency.open')
												}}</RouterLink
											>
										</Button>
										<template
											v-if="
												c.state === 'granted' &&
												c.kind === 'takeover'
											"
										>
											<OpenInWebApp
												v-if="desktop"
												path="/emergency"
												:label="
													t(
														'emergency.takeoverDesktop'
													)
												"
											/>
											<Button
												v-else
												size="sm"
												data-testid="trusted-takeover"
												@click="startTakeover(c.id)"
												>{{
													t('emergency.takeoverTitle')
												}}</Button
											>
										</template>
										<Button
											size="sm"
											variant="text"
											:loading="busy"
											data-testid="trusted-leave"
											@click="leave(c)"
											>{{ t('emergency.leave') }}</Button
										>
									</template>
								</template>
								<template #after>
									<div
										class="flex flex-col gap-1 text-[13px] text-muted"
									>
										<p
											v-if="
												c.state === 'requested' &&
												c.waitEndsAt
											"
											class="m-0"
										>
											{{ t('emergency.waitEnds') }}
											<FormatDateTime
												:value="c.waitEndsAt"
											/>
											<span
												data-testid="trusted-remaining"
											>
												({{
													t(
														'emergency.remaining',
														{ count: remaining(c) },
														remaining(c)
													)
												}})</span
											>
										</p>
										<p
											v-if="c.state === 'accepted'"
											class="m-0"
											data-testid="trusted-waiting"
										>
											{{
												t('emergency.waitingForOwner', {
													name: ownerName(c),
												})
											}}
										</p>
										<Alert
											v-if="
												emergency.outdated.has(c.id) &&
												c.state === 'granted'
											"
											status="warn"
											data-testid="trusted-outdated"
											>{{
												t('emergency.keysOutdated', {
													name: ownerName(c),
												})
											}}</Alert
										>
										<p
											v-if="
												c.owner.key &&
												c.state !== 'revoked'
											"
											class="m-0"
										>
											{{
												t('emergency.ownerFingerprint')
											}}
											<Fingerprint
												class="font-mono"
												:public-key="
													c.owner.key.publicKey
												"
											/>
										</p>
									</div>
								</template>
							</ListRow>
						</ul>
					</section>
				</div>
			</div>
		</div>
	</AppFrame>
</template>
