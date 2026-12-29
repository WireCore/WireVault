import { invoke } from '@tauri-apps/api/core';

/// A call of an AI program to `wirevault mcp`, as the CLI logged it. The
/// client's name is its own claim.
export type McpCall = {
	time: number;
	client: string;
	tool: string;
	references: string[];
	command?: string;
	failed: boolean;
};
export type McpClient = { name: string; last: number; calls: number };

/// The lines of the log, newest first; a line that is no call is left out.
export function parseLog(text: string): McpCall[] {
	return text
		.split('\n')
		.flatMap((line): McpCall[] => {
			let v: Record<string, unknown> | null;
			try {
				v = JSON.parse(line) as typeof v;
			} catch {
				return [];
			}
			if (typeof v?.time !== 'number' || typeof v.tool !== 'string')
				return [];
			return [
				{
					time: v.time * 1000,
					client: typeof v.client === 'string' ? v.client : 'unknown',
					tool: v.tool,
					references: Array.isArray(v.references)
						? v.references.map(String)
						: [],
					...(typeof v.command === 'string' && {
						command: v.command,
					}),
					failed: v.outcome !== 'ok',
				},
			];
		})
		.reverse();
}

export function clientsOf(calls: McpCall[]): McpClient[] {
	const clients = new Map<string, McpClient>();
	// Newest first: the first call of a client is its last one.
	for (const { client, time } of calls) {
		const known = clients.get(client);
		if (known) known.calls++;
		else clients.set(client, { name: client, last: time, calls: 1 });
	}
	return [...clients.values()];
}

/// The item part of `wv://<vault>/<item>[/<field>]`: an id or a name.
export function itemOf(reference: string): string {
	const part = reference.replace(/^wv:\/\//, '').split('/')[1] ?? '';
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}

export const readLog = async () => parseLog(await invoke<string>('mcp_log'));
