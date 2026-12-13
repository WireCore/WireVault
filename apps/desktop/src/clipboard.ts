import { invoke } from '@tauri-apps/api/core';

/// Every copy in the app (copy buttons, recovery codes) goes through Rust
/// (`clipboard.rs`): kept out of clipboard histories, and gone after 30 s if
/// the clipboard still holds it. Rejects if the clipboard cannot be written.
export function copyThroughRust() {
	Object.defineProperty(navigator, 'clipboard', {
		configurable: true,
		value: {
			writeText: (text: string) =>
				invoke<void>('clipboard_copy', { text }),
		},
	});
}
