import { Alert, Button, Drawer, Text } from '@wirecore/wirelayer-native';
import { pathOptions, subtree } from '@wirevault/client/lib/tree';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useState } from 'react';
import { FlatList, ScrollView, View, useWindowDimensions } from 'react-native';
import { t } from '../../i18n';
import {
	areaKey,
	nodesOf,
	saveNode,
	type Area,
	type NodeEdit,
} from '../../lib/places';
import { Choice, errorText } from '../edit/FieldEditor';
import { ChoiceBox, TextBox } from '../edit/TextBox';

const TITLES = {
	folder: {
		new: 'organize.folderNew',
		rename: 'organize.folderRename',
		move: 'organize.folderMove',
		delete: 'organize.folderDelete',
	},
	collection: {
		new: 'organize.collectionNew',
		rename: 'organize.collectionRename',
		move: 'organize.collectionMove',
		delete: 'organize.collectionDelete',
	},
} as const;

/// Creates, renames, moves or deletes a folder or collection (`edit`; null:
/// closed): name and place, as far as each needs them. `areas`: where a new
/// one may go. It asks and shows its errors itself, so it can lie above
/// another sheet.
export function NameSheet({
	edit,
	areas = [],
	onClose,
	onSaved,
}: {
	edit: NodeEdit | null;
	areas?: Area[];
	onClose: () => void;
	onSaved?: (saved: NodeEdit) => void;
}) {
	return (
		<Drawer
			open={!!edit}
			onOpenChange={(open) => !open && onClose()}
			title={edit ? t(TITLES[edit.area.kind][edit.mode]) : ''}
			// Tall where a name is typed, so it all lies above the keyboard: a
			// modal does not learn of that on Android.
			size={
				edit?.mode === 'new' || edit?.mode === 'rename'
					? 'xl'
					: undefined
			}
		>
			{edit && (
				<Form
					key={`${edit.mode} ${edit.id}`}
					edit={edit}
					areas={areas}
					onSaved={(saved) => {
						onClose();
						onSaved?.(saved);
					}}
				/>
			)}
		</Drawer>
	);
}

const areaName = (area: Area) => {
	const id = areaKey(area);
	if (area.kind === 'folder')
		return useItemsStore().vaults.find((v) => v.id === id)?.name ?? '';
	return area.scope.kind === 'user'
		? t('vault.ownCollections')
		: (useOrgsStore().orgs.find((o) => o.id === id)?.name ?? '');
};

// The codes of a folder tree the core refuses; their usual text is an
// entry's.
const REFUSED: Record<string, string> = {
	ITEM_TOO_LARGE: 'FOLDERS_TOO_LARGE',
	ITEM_INVALID: 'FOLDERS_INVALID',
};

function Form({
	edit,
	areas,
	onSaved,
}: {
	edit: NodeEdit;
	areas: Area[];
	onSaved: (saved: NodeEdit) => void;
}) {
	const { mode, id } = edit;
	const { kind } = edit.area;
	const [name, setName] = useState(edit.name);
	const [area, setArea] = useState(edit.area);
	const [parentId, setParentId] = useState(edit.parentId);
	const [choosing, setChoosing] = useState<'area' | 'parent' | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const nodes = nodesOf(area);
	// Never into itself or one below it.
	const parents = [
		{ value: '', label: t('organize.topLevel') },
		...pathOptions(nodes, id),
	];
	const parent = parents.find((p) => p.value === parentId) ?? parents[0];
	const below = subtree(id, nodes).size - 1;

	async function submit() {
		if (busy) return;
		setBusy(true);
		setError('');
		const next = { ...edit, area, name, parentId };
		try {
			await saveNode(next);
			onSaved(next);
		} catch (e) {
			const refused = REFUSED[(e as Error).message];
			setError(
				errorText(refused && kind === 'folder' ? new Error(refused) : e)
			);
			// The chosen parent is gone: back to what the box shows.
			if (!nodesOf(area).some((n) => n.id === parentId))
				setParentId(null);
			setBusy(false);
		}
	}

	return (
		<View className="gap-4 px-3 py-2">
			{mode === 'delete' && (
				<Text className="text-[15px] leading-[22px]">
					{t(
						below === 0
							? `organize.${kind}DeleteBody`
							: below === 1
								? `organize.${kind}DeleteBodyOne`
								: `organize.${kind}DeleteBodyMany`,
						{ name: edit.name, count: String(below) }
					)}
				</Text>
			)}
			{(mode === 'new' || mode === 'rename') && (
				<TextBox
					label={t('organize.name')}
					value={name}
					onChangeText={setName}
					autoFocus
					returnKeyType="done"
					onSubmitEditing={() => void submit()}
					testID="node-name"
				/>
			)}
			{mode === 'new' && areas.length > 1 && (
				<View className="flex-row">
					<ChoiceBox
						label={t(
							kind === 'folder' ? 'edit.vault' : 'organize.area'
						)}
						value={areaName(area)}
						onPress={() => setChoosing('area')}
						testID="node-area"
					/>
				</View>
			)}
			{(mode === 'move' || (mode === 'new' && parents.length > 1)) && (
				<View className="flex-row">
					<ChoiceBox
						label={t(`organize.${kind}Parent`)}
						value={parent.label}
						onPress={() => setChoosing('parent')}
						testID="node-parent"
					/>
				</View>
			)}
			{!!error && (
				<Alert status="danger" variant="simple" testID="node-error">
					{error}
				</Alert>
			)}
			<Button
				size="lg"
				color={mode === 'delete' ? 'danger' : undefined}
				loading={busy}
				onPress={() => void submit()}
				testID="node-save"
			>
				{t(mode === 'delete' ? 'organize.delete' : 'edit.save')}
			</Button>
			<OptionSheet
				open={choosing === 'area'}
				title={t(kind === 'folder' ? 'edit.vault' : 'organize.area')}
				options={areas.map((a) => ({
					value: areaKey(a),
					label: areaName(a),
				}))}
				chosen={areaKey(area)}
				onClose={() => setChoosing(null)}
				onChoose={(key) => {
					setChoosing(null);
					if (key === areaKey(area)) return;
					setArea(areas.find((a) => areaKey(a) === key)!);
					setParentId(null);
				}}
				testID="node-area"
			/>
			<OptionSheet
				open={choosing === 'parent'}
				title={t(`organize.${kind}Parent`)}
				options={parents}
				chosen={parent.value}
				onClose={() => setChoosing(null)}
				onChoose={(value) => {
					setChoosing(null);
					setParentId(value || null);
				}}
				testID="node-parent"
			/>
		</View>
	);
}

/// A sheet with one choice. A vault can have 1000 folders, so it renders only
/// the rows in view (as VaultSwitch, with the same context against React
/// Native's warning). `testID`: `<testID>-<label>` per row.
export function OptionSheet({
	open,
	title,
	options,
	chosen,
	onClose,
	onChoose,
	testID,
}: {
	open: boolean;
	title: string;
	options: { value: string; label: string }[];
	chosen: string;
	onClose: () => void;
	onChoose: (value: string) => void;
	testID: string;
}) {
	const { height } = useWindowDimensions();
	return (
		<Drawer
			open={open}
			onOpenChange={(next) => !next && onClose()}
			title={title}
		>
			<ScrollView.Context.Provider value={null}>
				<FlatList
					data={options}
					keyExtractor={(o) => o.value}
					style={{ maxHeight: height * 0.5 }}
					nestedScrollEnabled
					renderItem={({ item }) => (
						<Choice
							label={item.label}
							chosen={item.value === chosen}
							onPress={() => onChoose(item.value)}
							testID={`${testID}-${item.label}`}
						/>
					)}
				/>
			</ScrollView.Context.Provider>
		</Drawer>
	);
}
