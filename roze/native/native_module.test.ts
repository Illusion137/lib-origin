import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { native_module_registry, type NativeModule } from '@native/native_module';
import { electron_native_modules } from '@native/electron/electron_main';

const native_root = __dirname;

const electron_unsupported: Record<string, string> = {};

const electron_main_provided: Record<string, string> = {
	document_picker: 'node has no picker; the electron app passes one to register_electron_native'
};

const module_names = readdirSync(native_root, { withFileTypes: true })
	.filter(entry => entry.isDirectory() && existsSync(join(native_root, entry.name, `${entry.name}.ts`)))
	.map(entry => entry.name);

async function native_module_of(name: string): Promise<NativeModule<unknown> | undefined> {
	await import(`./${name}/${name}.ts`);
	return [...native_module_registry.values()].find(native_module => native_module.name.startsWith(`${name}/`));
}

describe('native modules', () => {
	it.each(module_names)('%s is defined with define_native_module', async (name) => {
		expect(await native_module_of(name), `${name}/${name}.ts must use define_native_module('${name}/<Interface>', ...)`).toBeDefined();
	});

	it.each(module_names)('%s supports the electron renderer', async (name) => {
		const native_module = await native_module_of(name);
		if (name in electron_unsupported) return;
		expect(native_module?.loaders.ELECTRON_RENDERER, `${name} has no ELECTRON_RENDERER loader; implement one or add it to electron_unsupported with a reason`).not.toBeNull();
	});

	it.each(module_names)('%s supports tauri', async (name) => {
		const native_module = await native_module_of(name);
		expect(native_module?.loaders.TAURI, `${name} has no TAURI loader; implement one (roze/native/${name}/${name}.tauri.ts) or reuse the web one`).not.toBeNull();
	});

	it.each(Object.keys(electron_native_modules))('%s can run in the electron main process', async (name) => {
		const native_module = await native_module_of(name);
		if (native_module === undefined || name in electron_main_provided) return;
		expect(native_module.loaders.NODE, `${name} is proxied to electron main but has no NODE loader; add it to electron_main_provided if the app supplies it`).not.toBeNull();
	});
});
