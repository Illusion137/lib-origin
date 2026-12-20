import type { MMKVModule } from '@native/mmkv/mmkv.base';
import { illrusti } from '@native/tauri/tauri_bridge';

async function get_typed<T>(key: string, type: 'string' | 'boolean' | 'number'): Promise<T | undefined> {
	const value = await illrusti<unknown>('kv_get', { key });
	return typeof value === type ? value as T : undefined;
}

export const tauri_mmkv: MMKVModule = {
	load_mmkv: async opts => await illrusti('kv_load', { opts }),
	set_string: async (key, value) => await illrusti<string>('kv_set', { key, value }),
	get_string: async key => await get_typed<string>(key, 'string'),
	set_boolean: async (key, value) => await illrusti<boolean>('kv_set', { key, value }),
	get_boolean: async key => await get_typed<boolean>(key, 'boolean'),
	set_number: async (key, value) => await illrusti<number>('kv_set', { key, value }),
	get_number: async key => await get_typed<number>(key, 'number'),
	contains_key: async key => await illrusti<boolean>('kv_contains', { key }),
	get_keys: async () => await illrusti<string[]>('kv_keys'),
	remove_key: async key => void await illrusti('kv_remove', { key }),
	clear_memory_cache: async () => void await illrusti('kv_clear_memory_cache'),
	clear_all: async () => void await illrusti('kv_clear_all')
};
