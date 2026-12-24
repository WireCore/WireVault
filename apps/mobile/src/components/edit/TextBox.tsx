import { Text } from '@wirecore/wirelayer-native';
import { ChevronDown } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Pressable, TextInput, View, type TextInputProps } from 'react-native';
import { useColor } from '../ui/useColor';

/// The boards' form field (M-Neu, M-Bearbeiten): the label above a 48 px
/// box with the input and, at its end, an icon button.
export function TextBox({
	label,
	labelSlot,
	mono,
	invalid,
	children,
	multiline,
	...input
}: TextInputProps & {
	label: string;
	// In place of the label: an added field's own name, editable.
	labelSlot?: ReactNode;
	mono?: boolean;
	invalid?: boolean;
	children?: ReactNode;
}) {
	const placeholder = useColor('text-muted');
	return (
		<View className="gap-1.5">
			{labelSlot ?? (
				<Text className="font-sans-medium text-[13px]">{label}</Text>
			)}
			<View
				className={`flex-row gap-2 rounded-[10px] border bg-bg pl-3 ${children ? 'pr-1' : 'pr-3'} ${multiline ? 'min-h-24 items-start py-2' : 'h-12 items-center'} ${invalid ? 'border-danger' : 'border-line-strong'}`}
			>
				<TextInput
					aria-label={label}
					aria-invalid={invalid}
					placeholderTextColor={placeholder}
					multiline={multiline}
					textAlignVertical={multiline ? 'top' : 'center'}
					className={`flex-1 text-base text-fg ${mono ? 'font-mono' : 'font-sans'}`}
					{...input}
				/>
				{children}
			</View>
		</View>
	);
}

/// A box that opens a choice (Typ, Tresor): the value and a chevron.
export function ChoiceBox({
	label,
	value,
	onPress,
	testID,
	disabled,
}: {
	label: string;
	value: string;
	onPress: () => void;
	testID?: string;
	disabled?: boolean;
}) {
	const muted = useColor('text-muted');
	return (
		<View className="flex-1 gap-1.5">
			<Text className="font-sans-medium text-[13px]">{label}</Text>
			<Pressable
				role="button"
				aria-label={`${label}: ${value}`}
				disabled={disabled}
				onPress={onPress}
				testID={testID}
				className="h-12 flex-row items-center justify-between gap-2 rounded-[10px] border border-line-strong bg-bg px-3"
			>
				<Text numberOfLines={1} className="shrink text-[15px]">
					{value}
				</Text>
				{!disabled && <ChevronDown size={16} color={muted} />}
			</Pressable>
		</View>
	);
}
