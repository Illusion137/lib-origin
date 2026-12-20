import type { LyricsSync } from '@native/lyrics_sync/lyrics_sync.base';
import { define_native_module } from '@native/native_module';

const lyrics_sync_module = define_native_module<LyricsSync>('lyrics_sync/LyricsSync', {
	WEB: async () => (await import('./lyrics_sync.node.ts')).node_lyrics_sync,
	NODE: async () => (await import('./lyrics_sync.node.ts')).node_lyrics_sync,
	REACT_NATIVE: async () => (await import('./lyrics_sync.mobile.ts')).mobile_lyrics_sync,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<LyricsSync>('lyrics_sync'),
	TAURI: async () => (await import('./lyrics_sync.node.ts')).node_lyrics_sync
});

export async function load_native_lyrics_sync(): Promise<LyricsSync> {
	return await lyrics_sync_module.load();
}

export function lyrics_sync(): LyricsSync {
	return lyrics_sync_module.get();
}
