import { parse_time } from '@common/utils/parse_util';
import { extract_string_undef } from '@common/utils/util';
import type { FFMPEGBitrateType, FFMPEGSizeType, FFMPEGStatistics } from '@native/ffmpeg/ffmpeg.base';

export function update_ffmpeg_statistics(stats: FFMPEGStatistics, output: string, start_time: number): FFMPEGStatistics {
	stats.command_elapsed_ms = Date.now() - start_time;
	stats.frame = Number(extract_string_undef(output, /frame=\s*([\d.]+)/) ?? stats.frame);
	stats.fps = Number(extract_string_undef(output, /fps=\s*([\d.]+)/) ?? stats.fps);
	stats.q = Number(extract_string_undef(output, /q=\s*([\d.]+)/) ?? stats.q);
	stats.size = Number(extract_string_undef(output, /size=\s*([\d.]+)/) ?? stats.size);
	stats.size_type = extract_string_undef(output, /size=\s*[\d.]+(.+?)\s/) as FFMPEGSizeType ?? 'unknown';
	const time_extracted = extract_string_undef(output, /time=(\d{2}:\d{2}:\d{2}\.\d{2})/);
	stats.time_seconds = time_extracted ? parse_time(time_extracted) : stats.time_seconds;
	stats.bitrate = Number(extract_string_undef(output, /bitrate=\s*([\d.]+)/) ?? stats.bitrate);
	stats.bitrate_type = extract_string_undef(output, /bitrate=\s*[\d.]+(.+?)\s/) as FFMPEGBitrateType ?? 'unknown';
	stats.speed = Number(extract_string_undef(output, /speed=\s*([\d.]+)/) ?? stats.speed);
	return stats;
}
