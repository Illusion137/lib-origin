import type { SQLiteModule } from '@native/sqlite/sqlite.base';
import { define_native_module } from '@native/native_module';

const sqlite_module = define_native_module<SQLiteModule>('sqlite/SQLiteModule', {
	WEB: async () => await (await import('./sqlite.web.ts')).create_web_sqlite(),
	NODE: async () => (await import('./sqlite.node.ts')).node_sqlite,
	REACT_NATIVE: async () => (await import('./sqlite.mobile.ts')).mobile_sqlite,
	ELECTRON_RENDERER: async () => await (await import('./sqlite.electron.ts')).create_electron_sqlite(),
	TAURI: async () => await (await import('./sqlite.web.ts')).create_web_sqlite({ require_bundled_wasm: true })
});

export async function load_native_sqlite(): Promise<SQLiteModule> {
	return await sqlite_module.load();
}

export function sqlite(): SQLiteModule {
	return sqlite_module.get();
}
