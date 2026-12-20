import type { DataCallback, FFPROBE } from '@native/ffprobe/ffprobe.base';
import { spawn_tool } from '@native/tauri/tauri_process';

export const tauri_ffprobe: FFPROBE = {
	execute_args: async (args: string[], data_callback?: DataCallback) => await spawn_tool('ffprobe', args, data_callback)
};
