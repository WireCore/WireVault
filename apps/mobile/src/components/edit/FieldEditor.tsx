import {
	Button,
	Drawer,
	IconButton,
	Switch,
	Text,
} from '@wirecore/wirelayer-native';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { errorCode } from '@wirevault/client/lib/errors';
import { leakCheck } from '@wirevault/client/lib/health';
import { score } from '@wirevault/client/lib/passwordStrength';
import type { FieldJs } from '@wirevault/core-wasm';
import { str } from '@wirevault/ui/itemText';
import {
	Check,
	ScanQrCode,
	ShieldAlert,
	ShieldCheck,
	WandSparkles,
	X,
} from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import {
	Pressable,
	TextInput,
	View,
	type KeyboardTypeOptions,
} from 'react-native';
import { t, type TextKey } from '../../i18n';
import { GENERATOR_DEFAULTS, generate } from '../../lib/generator';
import { pendingInput } from '../../lib/pendingInput';
import { useColor } from '../ui/useColor';
import { ChoiceBox, TextBox } from './TextBox';

const KEYBOARDS: Record<string, KeyboardTypeOptions> = {
	url: 'url',
	email: 'email-address',
	phone: 'phone-pad',
	number: 'numeric',
	// No suggestions and no learning from what is typed (Android).
	concealed: 'visible-password',
	totp: 'visible-password',
};
const PLACEHOLDERS: Record<string, TextKey> = {
	url: 'edit.urlPlaceholder',
	totp: 'edit.totpPlaceholder',
	date: 'edit.datePlaceholder',
	monthYear: 'edit.monthPlaceholder',
};
// Secrets over several lines: a single-line input would drop the breaks.
const MULTILINE_SECRETS = ['privateKey', 'kubeconfig'];
const ADDRESS = ['street', 'postalCode', 'city', 'region', 'country'] as const;
const KNOWN = [
	'text',
	'concealed',
	'url',
	'email',
	'phone',
	'number',
	'multiline',
	'totp',
	'date',
	'monthYear',
	'boolean',
	'select',
	'address',
	'sshKey',
];

/// One field of M-Neu and M-Bearbeiten by its type. `custom`: a field the
/// user added (its name editable, removable); `onScan`: the QR scanner
/// for a TOTP secret.
export function FieldEditor({
	field,
	label,
	custom,
	missing,
	onChange,
	onRemove,
	onScan,
}: {
	field: FieldJs;
	label: string;
	custom: boolean;
	missing?: boolean;
	onChange: (field: FieldJs) => void;
	onRemove: () => void;
	onScan: () => void;
}) {
	const setValue = (value: unknown) => onChange({ ...field, value });
	const text = typeof field.value === 'string' ? field.value : '';
	const testID = `edit-${field.id}`;
	const labelSlot = custom ? (
		<CustomLabel
			label={field.label ?? ''}
			onChange={(next) => onChange({ ...field, label: next })}
			onRemove={onRemove}
			testID={testID}
		/>
	) : undefined;

	if (field.type === 'boolean')
		return (
			<View className="gap-1.5">
				{labelSlot}
				<Switch
					checked={!!field.value}
					onCheckedChange={setValue}
					testID={testID}
				>
					{label}
				</Switch>
			</View>
		);
	if (field.type === 'address') {
		const address = (field.value ?? {}) as Record<string, string>;
		return (
			<View className="gap-2">
				{labelSlot ?? (
					<Text className="font-sans-medium text-[13px]">
						{label}
					</Text>
				)}
				{ADDRESS.map((part) => (
					<TextBox
						key={part}
						label={t(`edit.address.${part}`)}
						value={address[part] ?? ''}
						onChangeText={(v) =>
							setValue({ ...address, [part]: v })
						}
						testID={`${testID}-${part}`}
					/>
				))}
			</View>
		);
	}
	if (field.type === 'select')
		return (
			<SelectField
				field={field}
				label={label}
				onChange={setValue}
				testID={testID}
			/>
		);
	if (field.type === 'sshKey')
		return (
			<SshKeyEditor
				id={field.id}
				label={label}
				value={field.value as SshValue | null}
				onChange={setValue}
				testID={testID}
			/>
		);
	if (!KNOWN.includes(field.type)) {
		const passkey = field.value as { rpId?: string; userName?: string };
		return (
			<View className="gap-1.5" testID={testID}>
				<Text className="font-sans-medium text-[13px]">{label}</Text>
				<Text variant="muted" className="text-[15px]">
					{field.type === 'passkey'
						? [passkey?.rpId, passkey?.userName]
								.filter(Boolean)
								.join(', ')
						: field.type === 'reference'
							? str(field)
							: t('edit.unsupported')}
				</Text>
			</View>
		);
	}

	const multiline =
		field.type === 'multiline' ||
		(field.type === 'concealed' && MULTILINE_SECRETS.includes(field.id));
	const secret = field.type === 'concealed' || field.type === 'totp';
	const password = field.type === 'concealed' && field.id === 'password';
	return (
		<View className="gap-2">
			<TextBox
				label={label}
				labelSlot={labelSlot}
				value={text}
				onChangeText={setValue}
				mono={secret}
				multiline={multiline}
				invalid={missing}
				keyboardType={multiline ? 'default' : KEYBOARDS[field.type]}
				autoCapitalize={
					['text', 'multiline'].includes(field.type)
						? 'sentences'
						: 'none'
				}
				autoCorrect={!secret && field.type !== 'url'}
				autoComplete="off"
				importantForAutofill="no"
				placeholder={
					PLACEHOLDERS[field.type] && t(PLACEHOLDERS[field.type])
				}
				testID={testID}
			>
				{password && (
					<IconButton
						icon={WandSparkles}
						label={t('edit.generate')}
						variant="text"
						size="lg"
						onPress={() =>
							void generate(GENERATOR_DEFAULTS)
								.then((g) => setValue(g.value))
								.catch(() => {})
						}
						testID={`${testID}-generate`}
					/>
				)}
				{field.type === 'totp' && (
					<IconButton
						icon={ScanQrCode}
						label={t('edit.scan')}
						variant="text"
						size="lg"
						onPress={onScan}
						testID={`${testID}-scan`}
					/>
				)}
			</TextBox>
			{missing && (
				<Text className="text-[13px] text-danger">
					{t('edit.required')}
				</Text>
			)}
			{password && !!text && <Strength value={text} />}
		</View>
	);
}

/// An added field's name, and its "Entfernen".
function CustomLabel({
	label,
	onChange,
	onRemove,
	testID,
}: {
	label: string;
	onChange: (label: string) => void;
	onRemove: () => void;
	testID: string;
}) {
	const muted = useColor('text-muted');
	return (
		<View className="flex-row items-center gap-1">
			<TextInput
				aria-label={t('edit.fieldName')}
				value={label}
				onChangeText={onChange}
				placeholder={t('edit.fieldName')}
				placeholderTextColor={muted}
				className="h-8 flex-1 p-0 font-sans-medium text-[13px] text-fg"
				testID={`${testID}-label`}
			/>
			<IconButton
				icon={X}
				label={t('edit.removeField', {
					label: label || t('edit.fieldName'),
				})}
				variant="text"
				onPress={onRemove}
				testID={`${testID}-remove`}
			/>
		</View>
	);
}

function SelectField({
	field,
	label,
	onChange,
	testID,
}: {
	field: FieldJs;
	label: string;
	onChange: (value: string) => void;
	testID: string;
}) {
	const [open, setOpen] = useState(false);
	const options = ['', ...(field.options ?? [])];
	const value = str(field);
	return (
		<>
			<ChoiceBox
				label={label}
				value={value || t('edit.noChoice')}
				onPress={() => setOpen(true)}
				testID={testID}
			/>
			<Drawer open={open} onOpenChange={setOpen} title={label}>
				<View>
					{options.map((option) => (
						<Choice
							key={option}
							label={option || t('edit.noChoice')}
							chosen={option === value}
							onPress={() => {
								onChange(option);
								setOpen(false);
							}}
						/>
					))}
				</View>
			</Drawer>
		</>
	);
}

/// One row of a choice sheet (type, vault, option, field type).
export function Choice({
	label,
	chosen,
	onPress,
	testID,
}: {
	label: string;
	chosen?: boolean;
	onPress: () => void;
	testID?: string;
}) {
	const fg = useColor('text-fg');
	return (
		<Pressable
			role="radio"
			aria-checked={!!chosen}
			onPress={onPress}
			testID={testID}
			className="min-h-12 flex-row items-center gap-3 border-b border-line py-2"
		>
			<Text className="flex-1 text-[15px]">{label}</Text>
			{chosen && <Check size={18} color={fg} />}
		</Pressable>
	);
}

type SshValue = {
	privateKey: string | null;
	publicKey: string;
	fingerprint: string;
	keyType: string;
	comment: string;
	certificate?: string;
};
type SshKey = {
	privateOpenssh?: string | null;
	publicOpenssh: string;
	fingerprintSha256: string;
	algorithm: string;
	comment: string;
};

/// The SSH key of an item: a new Ed25519 key from the core, or a pasted
/// private key (with its passphrase when it has one).
function SshKeyEditor({
	id,
	label,
	value,
	onChange,
	testID,
}: {
	id: string;
	label: string;
	value: SshValue | null;
	onChange: (value: SshValue) => void;
	testID: string;
}) {
	const [pasted, setPasted] = useState('');
	const [passphrase, setPassphrase] = useState('');
	const [needsPassphrase, setNeedsPassphrase] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	async function run(work: () => Promise<SshKey>) {
		setBusy(true);
		setError('');
		try {
			const key = await work();
			const next: SshValue = {
				...(value?.certificate && { certificate: value.certificate }),
				privateKey: key.privateOpenssh ?? null,
				publicKey: key.publicOpenssh,
				fingerprint: key.fingerprintSha256,
				keyType: key.algorithm,
				comment: key.comment,
			};
			onChange(next);
			setPasted('');
			setPassphrase('');
			setNeedsPassphrase(false);
			return next;
		} catch (e) {
			if ((e as Error).message === 'SSH_PASSPHRASE_REQUIRED')
				setNeedsPassphrase(true);
			else setError(errorText(e));
			return null;
		} finally {
			setBusy(false);
		}
	}
	const importing = useRef<Promise<SshValue | null> | null>(null);
	function importKey(text: string) {
		const work = run(() =>
			cryptoApi.importSshKey(
				new TextEncoder().encode(text),
				needsPassphrase ? passphrase : undefined
			)
		);
		importing.current = work;
		void work.finally(() => {
			if (importing.current === work) importing.current = null;
		});
		return work;
	}
	// A pasted key is taken over right away. There is no paste event: many
	// characters at once are one.
	function onPasted(text: string) {
		setPasted(text);
		if (!busy && text.length - pasted.length > 40) void importKey(text);
	}
	// Saving takes a key along that is still only text; it never drops it.
	useEffect(() => {
		if (!pasted.trim()) return;
		pendingInput.set(
			id,
			async () => (await importing.current) ?? importKey(pasted)
		);
		return () => void pendingInput.delete(id);
	});
	return (
		<View className="gap-2" testID={testID}>
			<Text className="font-sans-medium text-[13px]">{label}</Text>
			{!!value?.publicKey && (
				<Text
					variant="muted"
					className="font-mono text-[13px]"
					testID={`${testID}-fingerprint`}
				>
					{`${value.keyType} ${value.fingerprint}`}
				</Text>
			)}
			<Button
				variant="secondary"
				loading={busy}
				onPress={() =>
					void run(() =>
						cryptoApi.generateSshKey(
							'ed25519',
							value?.comment ?? ''
						)
					)
				}
				testID={`${testID}-generate`}
			>
				{t('edit.sshGenerate')}
			</Button>
			<TextBox
				label={t('edit.sshPaste')}
				value={pasted}
				onChangeText={onPasted}
				multiline
				mono
				autoCapitalize="none"
				autoCorrect={false}
				testID={`${testID}-paste`}
			/>
			{needsPassphrase && (
				<TextBox
					label={t('edit.sshPassphrase')}
					value={passphrase}
					onChangeText={setPassphrase}
					secureTextEntry
					autoCapitalize="none"
				/>
			)}
			{!!pasted.trim() && (
				<Button
					variant="secondary"
					loading={busy}
					onPress={() => void importKey(pasted)}
					testID={`${testID}-import`}
				>
					{t('edit.sshImport')}
				</Button>
			)}
			{!!error && (
				<Text className="text-[13px] text-danger">{error}</Text>
			)}
		</View>
	);
}

const ERRORS = new Set([
	'ITEM_TOO_LARGE',
	'ITEM_INVALID',
	'TOTP_INVALID',
	'SSH_WRONG_PASSPHRASE',
	'SSH_TOO_LARGE',
	'SSH_UNKNOWN_FORMAT',
	'SSH_UNSUPPORTED',
	'SSH_MALFORMED',
	'SSH_GENERATE',
	'ATTACHMENT_OFFLINE',
	'READ_ONLY',
	'NAME_EMPTY',
	'NAME_TOO_LONG',
	'ITEM_NOT_FOUND',
	'S-CF',
	'CONFLICT',
	'RO-VER',
	'RO-FOLD',
	'ORGANIZE_OFFLINE',
	'MOVE_PLACE_FAILED',
	'FOLDERS_UNREADABLE',
	'FOLDERS_TOO_LARGE',
	'FOLDERS_INVALID',
	'FOLDER_CYCLE',
	'FOLDER_TOO_DEEP',
	'COLLECTION_CYCLE',
	'ORG_META_UNREADABLE',
	'META_LOCKED',
	'DATA_VAULT_LOCKED',
	'TEAM_KEY_NOT_READY',
	'DV-EX',
	'DV-ROLE',
	'WC-SUS',
]);

/// What a screen says about a failure: the core's and the client's codes
/// it knows, otherwise that something went wrong.
export function errorText(e: unknown) {
	const code = errorCode(e) ?? (e instanceof Error ? e.message : '');
	return ERRORS.has(code)
		? t(`edit.errors.${code}` as TextKey)
		: t('edit.error');
}

/// "Stark, in keinem bekannten Datenleck" under the password (M-Bearbeiten):
/// zxcvbn's score and the leak check, half a second after the last change.
function Strength({ value }: { value: string }) {
	const [result, setResult] = useState<{
		score: number;
		leaks: number | null;
	} | null>(null);
	const success = useColor('text-success');
	const warn = useColor('text-warn');
	const danger = useColor('text-danger');
	useEffect(() => {
		let live = true;
		setResult(null);
		const timer = setTimeout(() => {
			void (async () => {
				const strength = await score(value, []).catch(() => null);
				if (strength === null || !live) return;
				// Offline or the check off: the strength alone.
				const found = await leakCheck([value], {
					isCurrent: () => live,
				}).catch(() => null);
				const count = found?.get(value);
				if (live)
					setResult({
						score: strength,
						leaks: typeof count === 'number' ? count : null,
					});
			})();
		}, 500);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [value]);
	if (!result) return null;
	const word = t(
		result.score >= 3
			? 'edit.strong'
			: result.score === 2
				? 'edit.fair'
				: 'edit.weak'
	);
	const leaked = !!result.leaks;
	const color = leaked ? danger : result.score >= 3 ? success : warn;
	const Icon = leaked || result.score < 3 ? ShieldAlert : ShieldCheck;
	return (
		<View className="flex-row items-center gap-1.5" testID="edit-strength">
			<Icon size={15} color={color} />
			<Text className="text-[13px]" style={{ color }}>
				{leaked
					? t('item.breaches', { count: String(result.leaks) })
					: result.leaks === 0
						? t('edit.strengthClean', { strength: word })
						: word}
			</Text>
		</View>
	);
}
