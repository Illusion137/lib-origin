import type { SabrDownloader } from '@native/sabr_downloader/sabr_downloader.base';
import { define_native_module } from '@native/native_module';

const sabr_downloader_module = define_native_module<SabrDownloader>('sabr_downloader/SabrDownloader', {
	WEB: null,
	NODE: async () => (await import('./sabr_downloader.node.ts')).node_sabr_downloader,
	REACT_NATIVE: async () => (await import('./sabr_downloader.mobile.ts')).mobile_sabr_downloader,
	ELECTRON_RENDERER: async () => await (await import('../electron/electron_renderer.ts')).load_electron_native<SabrDownloader>('sabr_downloader'),
	TAURI: async () => (await import('./sabr_downloader.tauri.ts')).tauri_sabr_downloader
});

export async function load_native_sabr_downloader(): Promise<SabrDownloader> {
	return await sabr_downloader_module.load();
}

export function sabr_downloader(): SabrDownloader {
	return sabr_downloader_module.get();
}
