import { get_native_platform, type NativePlatform } from '@native/native_mode';

export type NativeModuleLoader<T> = (() => Promise<T>) | null;
export type NativeModuleLoaders<T> = Record<NativePlatform, NativeModuleLoader<T>>;

export interface NativeModule<T> {
	name: string;
	loaders: NativeModuleLoaders<T>;
	load: () => Promise<T>;
	get: () => T;
}

export const native_module_registry = new Map<string, NativeModule<unknown>>();

export function define_native_module<T>(name: string, loaders: NativeModuleLoaders<T>): NativeModule<T> {
	let instance: T | undefined;
	const native_module: NativeModule<T> = {
		name,
		loaders,
		load: async () => {
			if (instance) return instance;
			const platform = get_native_platform();
			const loader = loaders[platform];
			if (!loader) {
				console.error(`${platform} Native Module [${name}] is NOT implemented`);
				return instance as T;
			}
			try {
				instance = await loader();
			} catch (e) { console.error(e); }
			return instance as T;
		},
		get: () => {
			if (instance) return instance;
			console.error(new Error(`Native Module [${name}] is NOT loaded`));
			return instance as T;
		}
	};
	native_module_registry.set(name, native_module as NativeModule<unknown>);
	return native_module;
}
