import { spawn } from 'child_process';
import { default_ffmpeg_stats, type DataCallback, type FFMPEG, type FFMPEGStatistics, type StatisticsCallback } from '@native/ffmpeg/ffmpeg.base';
import { update_ffmpeg_statistics } from '@native/ffmpeg/ffmpeg_stats';

export const node_ffmpeg: FFMPEG = {
	execute_args: async (args: string[], statistics_callback?: StatisticsCallback, data_callback?: DataCallback) => {
		const start_time = Date.now();
		const stats: FFMPEGStatistics = { ...default_ffmpeg_stats };

		const ffmpeg_spawn = spawn('ffmpeg', args);
		const ffmpeg_cmd_instance = new Promise<number>((resolve, _) => {
			ffmpeg_spawn.stderr?.on('data', (data) => {
				const output: string = data.toString();
				data_callback?.(output);
				statistics_callback?.(update_ffmpeg_statistics(stats, output, start_time));
			});
			ffmpeg_spawn.on('close', code => resolve(code ?? 1));
			ffmpeg_spawn.on('exit', code => resolve(code ?? 1));
		});

		return {
			retcode: ffmpeg_cmd_instance,
			session_id: ffmpeg_spawn.pid ?? -1,
			logs: async () => ''
		};
	}
};
