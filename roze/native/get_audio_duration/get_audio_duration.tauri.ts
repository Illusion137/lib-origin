import type { GetAudioDuration } from '@native/get_audio_duration/get_audio_duration.base';
import { illrusti } from '@native/tauri/tauri_bridge';

export const tauri_get_audio_duration: GetAudioDuration = {
	get_audio_duration: async (path: string) => {
		try {
			return await illrusti<number>('audio_get_duration', { path });
		} catch (_) {
			return 0;
		}
	}
};
