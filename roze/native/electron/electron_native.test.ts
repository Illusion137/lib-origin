import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { register_electron_native, type ElectronIpcMain, type ElectronIpcMainEvent, type ElectronIpcSender } from '@native/electron/electron_main';
import { create_electron_native_bridge, type ElectronIpcRenderer } from '@native/electron/electron_preload';
import { ELECTRON_NATIVE_BRIDGE_KEY } from '@native/electron/electron_protocol';
import { load_electron_native } from '@native/electron/electron_renderer';
import { get_native_platform } from '@native/native_mode';
import { create_electron_fs } from '@native/fs/fs.electron';
import { create_electron_sqlite } from '@native/sqlite/sqlite.electron';
import type { FFMPEG, FFMPEGStatistics } from '@native/ffmpeg/ffmpeg.base';
import { default_ffmpeg_stats } from '@native/ffmpeg/ffmpeg.base';
import type { FileSystem } from '@native/fs/fs.base';
import type { Zip } from '@native/zip/zip.base';

vi.mock('better-sqlite3', async () => await import('better-sqlite3-node25'));

type Listener = (event: any, ...args: any[]) => any;

function create_fake_electron() {
	const handlers = new Map<string, Listener>();
	const main_listeners = new Map<string, Listener>();
	const renderer_listeners = new Map<string, Listener>();
	const sender: ElectronIpcSender = {
		id: 1,
		send: (channel, ...args) => queueMicrotask(() => renderer_listeners.get(channel)?.({}, ...structuredClone(args))),
		isDestroyed: () => false,
		once: () => undefined
	};
	const ipc_main: ElectronIpcMain = {
		handle: (channel, listener) => void handlers.set(channel, listener),
		removeHandler: channel => void handlers.delete(channel),
		on: (channel, listener) => main_listeners.set(channel, listener),
		removeListener: channel => main_listeners.delete(channel)
	};
	const ipc_renderer: ElectronIpcRenderer = {
		invoke: async (channel, ...args) => structuredClone(await handlers.get(channel)?.({ sender }, ...structuredClone(args))),
		sendSync: (channel, ...args) => {
			const event = { sender, returnValue: undefined } as ElectronIpcMainEvent;
			main_listeners.get(channel)?.(event, ...structuredClone(args));
			return structuredClone(event.returnValue);
		},
		send: (channel, ...args) => queueMicrotask(() => main_listeners.get(channel)?.({ sender, returnValue: undefined }, ...structuredClone(args))),
		on: (channel, listener) => renderer_listeners.set(channel, listener)
	};
	return { ipc_main, ipc_renderer };
}

const fake_ffmpeg: FFMPEG = {
	execute_args: async (args, statistics_callback, data_callback) => {
		data_callback?.(args.join(' '));
		statistics_callback?.({ ...default_ffmpeg_stats, frame: 42 });
		return { retcode: new Promise(resolve => setTimeout(() => resolve(7), 10)), session_id: 3, logs: async () => 'done' };
	}
};

describe('electron native bridge', () => {
	let directory: string;
	let unregister: () => void;

	beforeAll(async () => {
		directory = await mkdtemp(join(tmpdir(), 'roze-electron-'));
		const { ipc_main, ipc_renderer } = create_fake_electron();
		unregister = register_electron_native(ipc_main, {
			modules: {
				fs: async () => (await import('@native/fs/fs.node')).node_fs,
				ffmpeg: async () => fake_ffmpeg,
				zip: async () => ({ list_entries: async () => { throw new TypeError('boom'); } })
			}
		});
		Object.assign(globalThis, { [ELECTRON_NATIVE_BRIDGE_KEY]: create_electron_native_bridge(ipc_renderer) });
	});

	afterAll(async () => {
		unregister();
		delete (globalThis as Record<string, unknown>)[ELECTRON_NATIVE_BRIDGE_KEY];
		await rm(directory, { recursive: true, force: true });
	});

	it('detects the electron renderer', () => {
		expect(get_native_platform()).toBe('ELECTRON_RENDERER');
	});

	it('round trips fs calls, buffers and response errors', async () => {
		const fs = await create_electron_fs();
		const path = join(directory, 'hello.txt');
		expect(await fs.write_file_as_string(path, 'hello', {})).toBeUndefined();
		expect(await fs.read_as_string(path, {})).toBe('hello');
		expect(await (await fs.file_blob(path, 'text/plain')).text()).toBe('hello');
		const missing = await fs.read_as_buffer(join(directory, 'missing.txt'));
		expect(missing).toHaveProperty('error');
		expect((missing as { error: Error }).error).toBeInstanceOf(Error);
	});

	it('keeps sync methods sync and forwards callbacks', async () => {
		const fs = await load_electron_native<FileSystem>('fs', { sync: ['download_resumable'] });
		const download = fs.download_resumable({ uri: 'https://example.com/a', to_path: join(directory, 'a') });
		expect(typeof download.start).toBe('function');
		expect(await download.pause()).toBeUndefined();
	});

	it('forwards callbacks, returned promises and returned functions', async () => {
		const ffmpeg = await load_electron_native<FFMPEG>('ffmpeg');
		const data: string[] = [];
		const stats: FFMPEGStatistics[] = [];
		const result = await ffmpeg.execute_args(['-i', 'x'], s => stats.push(s), d => data.push(d));
		expect(result.session_id).toBe(3);
		expect(await result.retcode).toBe(7);
		expect(await result.logs()).toBe('done');
		expect(data).toEqual(['-i x']);
		expect(stats[0].frame).toBe(42);
	});

	it('rejects with the original error for thrown failures', async () => {
		const zip = await load_electron_native<Zip>('zip');
		await expect(zip.list_entries('x')).rejects.toThrow(TypeError);
		await expect(load_electron_native('pdf_reader' as never)).rejects.toThrow(/not available/);
	});

	it('runs drizzle and raw sqlite through the main process', async () => {
		const sqlite = await create_electron_sqlite();
		const db = sqlite.open_database('test.sqlite3', directory);
		const raw = sqlite.wrap_client(db.$client);
		await raw.execute_statement('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
		const items = sqliteTable('items', { id: integer('id').primaryKey(), name: text('name').notNull() });
		await db.insert(items).values([{ name: 'a' }, { name: 'b' }]);
		expect(await db.select().from(items)).toEqual([{ id: 1, name: 'a' }, { id: 2, name: 'b' }]);
		expect(await db.select().from(items).where(sql`${items.name} = 'b'`).get()).toEqual({ id: 2, name: 'b' });
		await db.transaction(async tx => tx.insert(items).values({ name: 'c' }));
		expect(raw.execute_sync('SELECT COUNT(*) AS count FROM items')).toEqual([{ count: 3 }]);
		(db.$client as { close: () => void }).close();
	});
});
