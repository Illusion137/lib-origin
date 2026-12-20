import { default_ffmpeg_stats, type DataCallback, type FFMPEG, type FFMPEGStatistics, type StatisticsCallback } from '@native/ffmpeg/ffmpeg.base';
import { update_ffmpeg_statistics } from '@native/ffmpeg/ffmpeg_stats';
import { spawn_tool } from '@native/tauri/tauri_process';

export const tauri_ffmpeg: FFMPEG = {
	execute_args: async (args: string[], statistics_callback?: StatisticsCallback, data_callback?: DataCallback) => {
		const start_time = Date.now();
		const stats: FFMPEGStatistics = { ...default_ffmpeg_stats };
		return await spawn_tool('ffmpeg', args, (output) => {
			data_callback?.(output);
			statistics_callback?.(update_ffmpeg_statistics(stats, output, start_time));
		});
	}
};
