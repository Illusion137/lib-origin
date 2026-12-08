import type { MMKVModule, MMKVModuleOpts } from '@native/mmkv/mmkv.base';

let key_prefix = 'mmkv.default:';

function prefixed(key: string): string {
	return `${key_prefix}${key}`;
}

function own_keys(): string[] {
	const keys: string[] = [];
	for (let i = 0; i < localStorage.length; i++) {
		const key = localStorage.key(i);
		if (key?.startsWith(key_prefix)) keys.push(key.slice(key_prefix.length));
	}
	return keys;
}

function get_raw(key: string): string | undefined {
	return localStorage.getItem(prefixed(key)) ?? undefined;
}

export const web_mmkv: MMKVModule = {
	load_mmkv: async (opts: Readonly<MMKVModuleOpts>) => {
		key_prefix = `mmkv.${opts.id ?? 'default'}:`;
	},
	set_string: async (key: string, value: string) => {
		localStorage.setItem(prefixed(key), value);
		return value;
	},
	get_string: async (key: string) => {
		return get_raw(key);
	},
	set_boolean: async (key: string, value: boolean) => {
		localStorage.setItem(prefixed(key), String(value));
		return value;
	},
	get_boolean: async (key: string) => {
		const value = get_raw(key);
		if (value === 'true') return true;
		if (value === 'false') return false;
		return undefined;
	},
	set_number: async (key: string, value: number) => {
		localStorage.setItem(prefixed(key), String(value));
		return value;
	},
	get_number: async (key: string) => {
		const value = get_raw(key);
		if (value === undefined) return undefined;
		const number = Number(value);
		return Number.isNaN(number) ? undefined : number;
	},
	contains_key: async (key: string) => {
		return localStorage.getItem(prefixed(key)) !== null;
	},
	get_keys: async () => {
		return own_keys();
	},
	remove_key: async (key: string) => {
		localStorage.removeItem(prefixed(key));
	},
	clear_memory_cache: async () => {
		return;
	},
	clear_all: async () => {
		for (const key of own_keys()) localStorage.removeItem(prefixed(key));
	}
};
