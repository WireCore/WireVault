<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		CalendarClock,
		History,
		RefreshCw,
		ShieldAlert,
		ShieldCheck,
		ShieldQuestion,
		UserMinus,
		Copy,
		KeyRound,
	} from '@lucide/vue';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AppFrame from '../components/layout/AppFrame.vue';
	import ReportRow from '../components/health/ReportRow.vue';
	import ReportSection from '../components/health/ReportSection.vue';
	import SettingsCard from '../components/settings/SettingsCard.vue';
	import { setStaleDays, staleDays } from '@wirevault/client/lib/health';
	import { useHealthStore } from '@wirevault/client/stores/health';
	import { useItemsStore } from '@wirevault/client/stores/items';

	const { t } = useI18n();
	const health = useHealthStore();
	const items = useItemsStore();
	const failed = ref(false);

	const leaked = computed(() => health.results?.leaked ?? []);
	const weak = computed(() => health.results?.weak ?? []);
	const exposed = computed(() => health.exposed());
	const exposedCount = computed(() =>
		exposed.value.reduce((n, g) => n + g.itemIds.length, 0)
	);
	const vaultOf = (id: string) => items.vaults.find((v) => v.id === id);
	// The passwords the report looked at, for the "all fine" note.
	const checked = computed(
		() =>
			[...items.items.values()]
				.filter((e) => !e.deletedAt)
				.flatMap((e) => e.item.sections.flatMap((s) => s.fields))
				.filter(
					(f) =>
						f.role === 'password' &&
						typeof f.value === 'string' &&
						f.value
				).length
	);
	const clean = computed(
		() =>
			!!health.results &&
			!leaked.value.length &&
			!weak.value.length &&
			!reused.value.length &&
			!exposedCount.value
	);
	const doneError = ref(false);
	async function done(vaultId: string) {
		doneError.value = false;
		try {
			await items.clearExposure(vaultId);
		} catch {
			doneError.value = true;
		}
	}
	const expiring = computed(() => health.results?.expiring ?? []);
	const twoFactor = computed(() => health.results?.twoFactor ?? []);
	// A changed period shows at once; the setting is not reactive.
	const periods = ref(0);
	const stale = computed(() => {
		void periods.value;
		return health.stale();
	});
	function period(vaultId: string, value: string) {
		setStaleDays(vaultId, Number(value));
		periods.value++;
	}
	const date = (at: number) =>
		new Date(at).toLocaleDateString(undefined, { timeZone: 'UTC' });
	const reused = computed(() => [...new Set(health.results?.reused.flat())]);

	async function run() {
		failed.value = false;
		try {
			// Opened directly (reload): the items are not decrypted yet.
			if (!items.vaults.length) await items.load();
			await health.run();
		} catch {
			failed.value = true;
		}
	}
	onMounted(run);
</script>

<template>
	<AppFrame>
		<div class="mx-auto flex w-full max-w-[1040px] flex-col gap-5">
			<header class="flex flex-wrap items-end justify-between gap-4">
				<div class="flex min-w-0 flex-1 basis-96 flex-col gap-1">
					<h1 class="m-0 text-[26px] font-semibold tracking-tight">
						{{ t('health.title') }}
					</h1>
					<p class="m-0 max-w-2xl text-muted">
						{{ t('health.subtitle') }}
					</p>
				</div>
				<div class="flex flex-wrap items-center gap-2">
					<span
						v-if="health.running"
						role="status"
						class="text-[13px] text-muted"
						>{{ t('health.running', health.progress) }}</span
					>
					<Button
						variant="outline"
						size="sm"
						:leading-icon="RefreshCw"
						data-testid="health-rerun"
						:disabled="health.running"
						@click="run"
						>{{ t('health.rerun') }}</Button
					>
				</div>
			</header>

			<Alert v-if="failed" status="danger">{{
				t('health.failed')
			}}</Alert>
			<Alert
				v-if="health.disabled"
				status="info"
				data-testid="health-off"
				>{{ t('health.off') }}</Alert
			>
			<Alert
				v-if="health.results?.unchecked"
				status="warn"
				data-testid="health-unchecked"
				>{{
					t(
						'health.unchecked',
						{ count: health.results.unchecked },
						health.results.unchecked
					)
				}}</Alert
			>

			<template v-if="health.results">
				<dl
					class="m-0 flex flex-wrap gap-3"
					data-testid="health-summary"
				>
					<div
						v-for="tile in [
							['leaked', leaked.length, 'text-danger'],
							['weak', weak.length, 'text-warn'],
							['reused', reused.length, 'text-warn'],
							['exposed', exposedCount, ''],
							['expiring', expiring.length, ''],
							['stale', stale.length, ''],
							['twoFactor', twoFactor.length, ''],
						]"
						:key="tile[0] as string"
						class="flex min-w-[150px] flex-1 flex-col-reverse gap-0.5 rounded-2xl border border-line bg-card px-5 py-4"
					>
						<dt class="text-[13px] text-muted">
							{{ t(`health.${tile[0]}`) }}
						</dt>
						<dd
							class="m-0 text-[32px] font-semibold tracking-tighter"
							:class="tile[2]"
							:data-testid="`count-${tile[0]}`"
						>
							{{ tile[1] }}
						</dd>
					</div>
				</dl>

				<SettingsCard v-if="clean" data-testid="health-clean">
					<div class="flex items-center gap-3">
						<span
							aria-hidden="true"
							class="flex size-8 shrink-0 items-center justify-center rounded-[9px] bg-success/15 text-success"
							><ShieldCheck class="size-4"
						/></span>
						<div class="flex min-w-0 flex-col">
							<h2
								class="m-0 text-base font-semibold tracking-tight"
							>
								{{
									t(
										'health.allFine',
										{ count: checked },
										checked
									)
								}}
							</h2>
							<span class="text-[13px] text-muted">{{
								t('health.allFineHint')
							}}</span>
						</div>
					</div>
				</SettingsCard>

				<ReportSection
					v-if="leaked.length"
					:icon="ShieldAlert"
					tone="danger"
					:title="t('health.leakedHeading')"
					:hint="t('health.leakedHint')"
					data-testid="list-leaked"
				>
					<ul class="m-0 list-none p-0">
						<ReportRow
							v-for="l in leaked"
							:key="l.itemId + l.fieldId"
							:item-id="l.itemId"
							:detail="
								t(
									'health.inBreaches',
									{ count: l.count },
									l.count
								)
							"
						/>
					</ul>
				</ReportSection>

				<ReportSection
					v-if="exposed.length"
					:icon="UserMinus"
					tone="warn"
					:title="t('health.exposedHeading')"
					:hint="t('health.exposedHint')"
					data-testid="list-exposed"
				>
					<Alert v-if="doneError" status="danger">{{
						t('errors.generic')
					}}</Alert>
					<div
						v-for="g in exposed"
						:key="g.vaultId"
						:data-testid="`exposed-${g.vaultId}`"
						class="flex flex-col gap-1"
					>
						<h3 class="m-0 font-medium">
							{{ vaultOf(g.vaultId)?.name }}
						</h3>
						<ul class="m-0 list-none p-0">
							<ReportRow
								v-for="id in g.itemIds"
								:key="id"
								:item-id="id"
							/>
						</ul>
						<div>
							<Button
								v-if="vaultOf(g.vaultId)?.role === 'manage'"
								size="sm"
								variant="secondary"
								:data-testid="`exposed-done-${g.vaultId}`"
								@click="done(g.vaultId)"
								>{{ t('health.exposedDone') }}</Button
							>
						</div>
					</div>
				</ReportSection>

				<ReportSection
					v-if="weak.length"
					:icon="KeyRound"
					tone="warn"
					:title="t('health.weakHeading')"
					:hint="t('health.weakHint')"
					data-testid="list-weak"
				>
					<ul class="m-0 list-none p-0">
						<ReportRow v-for="id in weak" :key="id" :item-id="id" />
					</ul>
				</ReportSection>

				<ReportSection
					v-if="reused.length"
					:icon="Copy"
					tone="warn"
					:title="t('health.reusedHeading')"
					:hint="t('health.reusedHint')"
					data-testid="list-reused"
				>
					<ul class="m-0 list-none p-0">
						<ReportRow
							v-for="id in reused"
							:key="id"
							:item-id="id"
						/>
					</ul>
				</ReportSection>

				<ReportSection
					v-if="expiring.length"
					:icon="CalendarClock"
					tone="warn"
					:title="t('health.expiringHeading')"
					data-testid="list-expiring"
				>
					<ul class="m-0 list-none p-0">
						<ReportRow
							v-for="x in expiring"
							:key="x.itemId + x.fieldId"
							:item-id="x.itemId"
							:detail="
								t(
									x.expired
										? 'health.expired'
										: 'health.expiresOn',
									{
										date: date(x.at),
									}
								)
							"
						/>
					</ul>
				</ReportSection>

				<ReportSection
					:icon="History"
					tone="info"
					:title="t('health.staleHeading')"
					:hint="t('health.staleHint')"
					data-testid="list-stale"
				>
					<label
						v-for="v in items.vaults"
						:key="v.id"
						class="flex flex-wrap items-center gap-2"
					>
						<span class="min-w-0 truncate" :title="v.name">{{
							v.name
						}}</span>
						<select
							:data-testid="`stale-period-${v.id}`"
							:value="staleDays(v.id)"
							class="h-8 rounded-lg border border-line-2 bg-card px-2 text-[13px]"
							@change="
								period(
									v.id,
									($event.target as HTMLSelectElement).value
								)
							"
						>
							<option value="0">
								{{ t('health.staleOff') }}
							</option>
							<option
								v-for="d in [90, 180, 365]"
								:key="d"
								:value="d"
							>
								{{ t('health.staleDays', { count: d }) }}
							</option>
						</select>
					</label>
					<ul class="m-0 list-none p-0">
						<ReportRow
							v-for="id in stale"
							:key="id"
							:item-id="id"
						/>
					</ul>
				</ReportSection>

				<ReportSection
					v-if="twoFactor.length"
					:icon="ShieldQuestion"
					tone="info"
					:title="t('health.twoFactorHeading')"
					data-testid="list-twoFactor"
				>
					<ul class="m-0 list-none p-0">
						<ReportRow
							v-for="id in twoFactor"
							:key="id"
							:item-id="id"
						/>
					</ul>
				</ReportSection>
			</template>
		</div>
	</AppFrame>
</template>
