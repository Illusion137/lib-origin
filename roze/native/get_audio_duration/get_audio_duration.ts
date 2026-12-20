import type { GetAudioDuration } from '@native/get_audio_duration/get_audio_duration.base';
import { define_native_module } from '@native/native_module';

const get_audio_duration_module = define_native_module<GetAudioDuration>('get_audio_duration/GetAudioDuration', {
	WEB: null,
	NODE: async () => (await import('./get_audio_duration.node.ts')).node_get_audio_duration,
	REACT_NATIVE: async () => (await import('./get_audio_duration.mobile.ts')).mobile_get_audio_duration,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<GetAudioDuration>('get_audio_duration'),
	TAURI: async () => (await import('./get_audio_duration.tauri.ts')).tauri_get_audio_duration
});

export async function load_native_get_audio_duration(): Promise<GetAudioDuration> {
	return await get_audio_duration_module.load();
}

export function get_audio_duration(): GetAudioDuration {
	return get_audio_duration_module.get();
}
