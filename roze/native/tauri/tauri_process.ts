import { illrusti, TauriChannel } from '@native/tauri/tauri_bridge';

type ProcessEvent = { kind: 'stdout'; data: string }
	| { kind: 'stderr'; data: string }
	| { kind: 'exit'; code: number };

export interface TauriProcess {
	retcode: Promise<number>;
	session_id: number;
	logs: () => Promise<string>;
}

const MAX_LOG_CHARS = 256 * 1024;

export async function spawn_tool(tool: 'ffmpeg' | 'ffprobe', args: string[], on_stderr?: (data: string) => void): Promise<TauriProcess> {
	let logs = '';
	let resolve_exit: (code: number) => void = () => undefined;
	const retcode = new Promise<number>(resolve => (resolve_exit = resolve));
	const on_event = new TauriChannel<ProcessEvent>((event) => {
		if (event.kind === 'exit') return resolve_exit(event.code);
		if (event.kind !== 'stderr') return;
		logs = (logs + event.data).slice(-MAX_LOG_CHARS);
		on_stderr?.(event.data);
	});
	try {
		const session_id = await illrusti<number>('process_spawn', { tool, args, on_event });
		return { retcode, session_id, logs: async () => logs };
	} catch (e) {
		const message = (e as Error).message;
		return { retcode: Promise.resolve(1), session_id: -1, logs: async () => message };
	}
}
