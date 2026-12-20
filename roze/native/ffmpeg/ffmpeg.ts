import type { FFMPEG } from '@native/ffmpeg/ffmpeg.base';
import { define_native_module } from '@native/native_module';

const ffmpeg_module = define_native_module<FFMPEG>('ffmpeg/FFMPEG', {
	WEB: null,
	NODE: async () => (await import('./ffmpeg.node.ts')).node_ffmpeg,
	REACT_NATIVE: async () => (await import('./ffmpeg.mobile.ts')).mobile_ffmpeg,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<FFMPEG>('ffmpeg'),
	TAURI: async () => (await import('./ffmpeg.tauri.ts')).tauri_ffmpeg
});

export async function load_native_ffmpeg(): Promise<FFMPEG> {
	return await ffmpeg_module.load();
}

export function ffmpeg(): FFMPEG {
	return ffmpeg_module.get();
}
