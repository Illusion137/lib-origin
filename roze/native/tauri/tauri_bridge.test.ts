import { afterEach, describe, expect, it, vi } from 'vitest';
import { TAURI_INTERNALS_KEY } from '@native/tauri/tauri_protocol';
import { illrusti, illrusti_result, TauriChannel } from '@native/tauri/tauri_bridge';
import { tauri_proxyfetch } from '@native/proxyfetch/proxyfetch.tauri';
import { spawn_tool } from '@native/tauri/tauri_process';
import { get_native_platform } from '@native/native_mode';

type Callback = (message: unknown) => void;
type Handler = (args: any, headers?: Record<string, string>) => unknown;

function rust_error(message: string): never {
	// eslint-disable-next-line @typescript-eslint/only-throw-error
	throw message;
}

function fake_tauri(handlers: Record<string, Handler>) {
	const callbacks = new Map<number, Callback>();
	let next_id = 0;
	const internals = {
		transformCallback: (callback: Callback) => {
			callbacks.set(++next_id, callback);
			return next_id;
		},
		unregisterCallback: (id: number) => void callbacks.delete(id),
		invoke: vi.fn(async (cmd: string, args: any, options?: { headers?: Record<string, string> }) => {
			const handler = handlers[cmd.replace('plugin:illrusti|', '')];
			if (!handler) rust_error(`unknown command ${cmd}`);
			return await handler(args, options?.headers);
		})
	};
	Object.assign(globalThis, { [TAURI_INTERNALS_KEY]: internals });
	/** Sends `message` with `index` on a channel the way Rust does. */
	const emit = (channel: { id: number }, index: number, message?: unknown) =>
		callbacks.get(channel.id)?.(message === undefined ? { index, end: true } : { index, message });
	return { internals, callbacks, emit };
}

describe('tauri bridge', () => {
	afterEach(() => {
		delete (globalThis as Record<string, unknown>)[TAURI_INTERNALS_KEY];
	});

	it('detects the tauri platform', () => {
		fake_tauri({});
		expect(get_native_platform()).toBe('TAURI');
	});

	it('invokes plugin commands and turns string rejections into errors', async () => {
		fake_tauri({ ok: args => args.value * 2, fail: () => rust_error('boom') });
		expect(await illrusti<number>('ok', { value: 21 })).toBe(42);
		await expect(illrusti('fail')).rejects.toThrow('boom');
		const result = await illrusti_result('fail', {}, 'it failed', 'NONE');
		expect(result).toHaveProperty('error');
	});

	it('channels deliver in order and unregister after the end marker', () => {
		const { callbacks, emit } = fake_tauri({});
		const received: number[] = [];
		const channel = new TauriChannel<number>(message => received.push(message));
		expect(JSON.stringify({ channel })).toBe(`{"channel":"__CHANNEL__:${channel.id}"}`);
		emit(channel, 1, 20);
		emit(channel, 3);
		expect(received).toEqual([]);
		emit(channel, 0, 10);
		expect(received).toEqual([10, 20]);
		expect(callbacks.has(channel.id)).toBe(true);
		emit(channel, 2, 30);
		expect(received).toEqual([10, 20, 30]);
		expect(callbacks.has(channel.id)).toBe(false);
	});

	it('proxyfetch hands the proxy to the app fetch in tauri-plugin-http form', async () => {
		const fetch_spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('hi'));
		try {
			const response = await tauri_proxyfetch('https://example.com/x', { method: 'POST', headers: { Cookie: 'a=b' }, proxy: { ip: '1.2.3.4', port: 8080 } });
			expect(fetch_spy).toHaveBeenCalledWith('https://example.com/x', { method: 'POST', headers: { Cookie: 'a=b' }, proxy: { all: 'http://1.2.3.4:8080' } });
			expect(await response.text()).toBe('hi');
		} finally {
			fetch_spy.mockRestore();
		}
	});

	it('spawn_tool streams stderr into logs and resolves the exit code after output', async () => {
		const { emit } = fake_tauri({
			process_spawn: (args) => {
				queueMicrotask(() => {
					emit(args.on_event, 0, { kind: 'stderr', data: 'size=  10KiB time=00:00:01.00 ' });
					emit(args.on_event, 1, { kind: 'stdout', data: 'ignored' });
					emit(args.on_event, 2, { kind: 'exit', code: 0 });
				});
				return 1234;
			}
		});
		const chunks: string[] = [];
		const process = await spawn_tool('ffmpeg', ['-version'], data => chunks.push(data));
		expect(process.session_id).toBe(1234);
		expect(await process.retcode).toBe(0);
		expect(chunks).toEqual(['size=  10KiB time=00:00:01.00 ']);
		expect(await process.logs()).toContain('time=00:00:01.00');
	});

	it('spawn_tool reports a failed start as retcode 1 with the reason in the logs', async () => {
		fake_tauri({ process_spawn: () => rust_error('could not start ffmpeg: not found') });
		const process = await spawn_tool('ffmpeg', []);
		expect(await process.retcode).toBe(1);
		expect(await process.logs()).toContain('not found');
	});

	it('mmkv typed getters drop values of another type', async () => {
		const store: Record<string, unknown> = { s: 'str', n: 5 };
		fake_tauri({ kv_get: ({ key }) => store[key] ?? null });
		const { tauri_mmkv } = await import('@native/mmkv/mmkv.tauri');
		expect(await tauri_mmkv.get_string('s')).toBe('str');
		expect(await tauri_mmkv.get_number('s')).toBeUndefined();
		expect(await tauri_mmkv.get_number('n')).toBe(5);
		expect(await tauri_mmkv.get_boolean('missing')).toBeUndefined();
	});

	it('raw_to_png sends raw bytes with dimensions and parses decoded frames', async () => {
		let sent: { body: Uint8Array; headers?: Record<string, string> } | undefined;
		fake_tauri({
			image_raw_to_png: (body: Uint8Array, headers) => {
				sent = { body, headers };
				return new Uint8Array([137, 80]).buffer;
			},
			image_decode_to_raw: () => {
				const framed = new Uint8Array(12 + 3);
				const view = new DataView(framed.buffer);
				[1, 1, 3].forEach((value, i) => view.setUint32(i * 4, value, true));
				framed.set([9, 8, 7], 12);
				return framed.buffer;
			}
		});
		const { tauri_raw_to_png } = await import('@native/raw_to_png/raw_to_png.tauri');
		const backing = new Uint8Array([0, 1, 2, 3, 4]);
		const png = await tauri_raw_to_png.raw_to_png(backing.subarray(1, 4), 1, 1, 3);
		expect([...sent!.body]).toEqual([1, 2, 3]);
		expect(sent!.headers).toEqual({ 'x-width': '1', 'x-height': '1', 'x-channels': '3' });
		expect([...png]).toEqual([137, 80]);
		const decoded = await tauri_raw_to_png.decode_to_raw(new Uint8Array([1]));
		expect(decoded).toMatchObject({ width: 1, height: 1, channels: 3 });
		expect([...decoded.data]).toEqual([9, 8, 7]);
	});
});
