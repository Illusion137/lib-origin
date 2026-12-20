import { SabrStream } from 'googlevideo/sabr-stream';
import { EnabledTrackTypes } from 'googlevideo/utils';
import type { SabrDownloader } from './sabr_downloader.base';
import { catch_log } from '@common/utils/error_util';
import { illrusti, raw_body } from '@native/tauri/tauri_bridge';

export const tauri_sabr_downloader: SabrDownloader = {
	download_sabr: async (params, output_path, on_progress) => {
		const sabr_stream = new SabrStream(params);
		sabr_stream.on('abort', () => console.log('[SABR] aborted'));

		const { audioStream, selectedFormats } = sabr_stream.start({
			isPostLiveDvr: false,
			enabledTrackTypes: EnabledTrackTypes.AUDIO_ONLY,
			audioPreferences: { preferredAudioCodec: 'opus', dynamicRangeCompression: false, voiceBoost: false }
		});
		const content_length = selectedFormats.audioFormat.contentLength;

		const writer = await illrusti<number>('fs_open_writer', { path: output_path });
		const reader = audioStream.getReader();
		let bytes_received = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				await illrusti('fs_write_chunk', raw_body(value), { 'x-illrusti-writer': String(writer) });
				bytes_received += value.byteLength;
				if (on_progress && content_length && content_length > 0) on_progress(bytes_received / content_length);
			}
		} catch (e) {
			reader.cancel().catch(catch_log);
			throw e;
		} finally {
			await illrusti('fs_close_writer', { id: writer });
		}
	}
};
