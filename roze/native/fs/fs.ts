import type { FileSystem } from '@native/fs/fs.base';
import { define_native_module } from '@native/native_module';

const fs_module = define_native_module<FileSystem>('fs/FileSystem', {
	WEB: null,
	NODE: async () => (await import('./fs.node.ts')).node_fs,
	REACT_NATIVE: async () => (await import('./fs.mobile.ts')).mobile_fs,
	ELECTRON_RENDERER: async () => await (await import('./fs.electron.ts')).create_electron_fs(),
	TAURI: async () => (await import('./fs.tauri.ts')).tauri_fs
});

export async function load_native_fs(): Promise<FileSystem> {
	return await fs_module.load();
}

export function fs(): FileSystem {
	return fs_module.get();
}
