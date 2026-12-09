import { decode_wire, encode_wire, ElectronNativeChannel, type ElectronNativeCallbackResult, type ElectronNativeDescription, type ElectronNativeEvent, type ElectronNativeRequest, type ElectronNativeResponse, type WireCodec } from '@native/electron/electron_protocol';
import { load_native_fs } from '@native/fs/fs';
import { load_native_ffmpeg } from '@native/ffmpeg/ffmpeg';
import { load_native_ffprobe } from '@native/ffprobe/ffprobe';
import { load_native_mmkv } from '@native/mmkv/mmkv';
import { load_native_get_audio_duration } from '@native/get_audio_duration/get_audio_duration';
import { load_native_sabr_downloader } from '@native/sabr_downloader/sabr_downloader';
import { load_native_zip } from '@native/zip/zip';
import { load_native_docx_converter } from '@native/docx_converter/docx_converter';
import { load_native_image_webp } from '@native/image_webp/image_webp';
import { load_native_raw_to_png } from '@native/raw_to_png/raw_to_png';
import { load_native_voice_synth } from '@native/voice_synth/voice_synth';
import { load_native_document_picker } from '@native/document_picker/document_picker';
import { load_native_lyrics_sync } from '@native/lyrics_sync/lyrics_sync';

export interface ElectronIpcSender {
	id: number;
	send: (channel: string, ...args: any[]) => void;
	isDestroyed: () => boolean;
	once: (event: 'destroyed', listener: () => void) => unknown;
}

export interface ElectronIpcMainEvent {
	sender: ElectronIpcSender;
	returnValue: any;
}

export interface ElectronIpcMain {
	handle: (channel: string, listener: (event: { sender: ElectronIpcSender }, ...args: any[]) => unknown) => void;
	removeHandler: (channel: string) => void;
	on: (channel: string, listener: (event: ElectronIpcMainEvent, ...args: any[]) => void) => unknown;
	removeListener: (channel: string, listener: (...args: any[]) => void) => unknown;
}

export type ElectronNativeModuleLoader = () => Promise<object | undefined>;

export const electron_native_modules = {
	fs: load_native_fs,
	ffmpeg: load_native_ffmpeg,
	ffprobe: load_native_ffprobe,
	mmkv: load_native_mmkv,
	get_audio_duration: load_native_get_audio_duration,
	sabr_downloader: load_native_sabr_downloader,
	zip: load_native_zip,
	docx_converter: load_native_docx_converter,
	image_webp: load_native_image_webp,
	raw_to_png: load_native_raw_to_png,
	voice_synth: load_native_voice_synth,
	document_picker: load_native_document_picker,
	lyrics_sync: load_native_lyrics_sync,
	sqlite: async () => (await import('@native/sqlite/sqlite.electron_main.ts')).electron_main_sqlite,
	proxyfetch: async () => (await import('@native/proxyfetch/proxyfetch.electron_main.ts')).electron_main_proxyfetch
} satisfies Record<string, ElectronNativeModuleLoader>;

export type ElectronNativeModuleName = keyof typeof electron_native_modules;

export interface ElectronNativeMainOpts {
	modules?: Partial<Record<ElectronNativeModuleName, ElectronNativeModuleLoader>>;
}

type AnyFunction = (...args: unknown[]) => unknown;

interface PendingCallback {
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
}

interface SenderState {
	handles: Map<number, AnyFunction>;
	pending_callbacks: Map<number, PendingCallback>;
	codec: WireCodec;
}

export function register_electron_native(ipc_main: ElectronIpcMain, opts: ElectronNativeMainOpts = {}): () => void {
	const loaders: Record<string, ElectronNativeModuleLoader> = { ...electron_native_modules, ...opts.modules };
	const loading = new Map<string, Promise<object>>();
	const loaded = new Map<string, object>();
	const senders = new Map<number, SenderState>();
	let next_id = 0;

	const load_module = (name: string): Promise<object> => {
		const existing = loading.get(name);
		if (existing) return existing;
		const loader = loaders[name] as ElectronNativeModuleLoader | undefined;
		const promise = (async () => {
			const instance = await loader?.();
			if (instance === undefined) throw new Error(`Electron native module [${name}] is not available in the main process`);
			loaded.set(name, instance);
			return instance;
		})();
		loading.set(name, promise);
		promise.catch(() => loading.delete(name));
		return promise;
	};

	const emit = (sender: ElectronIpcSender, event: ElectronNativeEvent) => {
		if (!sender.isDestroyed()) sender.send(ElectronNativeChannel.EVENT, event);
	};

	const callback_registry = new FinalizationRegistry<{ sender: ElectronIpcSender; callback_id: number }>(({ sender, callback_id }) => emit(sender, { kind: 'release', callback_id }));

	const state_of = (sender: ElectronIpcSender): SenderState => {
		const existing = senders.get(sender.id);
		if (existing) return existing;
		const state: SenderState = {
			handles: new Map(),
			pending_callbacks: new Map(),
			codec: {
				encode_function: (fn) => {
					const id = ++next_id;
					state.handles.set(id, fn);
					return id;
				},
				encode_promise: (promise) => {
					const id = ++next_id;
					promise.then(
						value => emit(sender, { kind: 'settle', promise_id: id, response: { ok: true, value: encode_wire(value, state.codec) } }),
						(error: unknown) => emit(sender, { kind: 'settle', promise_id: id, response: { ok: false, error: encode_wire(error, state.codec) } })
					);
					return id;
				},
				decode_function: (callback_id) => {
					const stub = (...args: unknown[]) => {
						const promise = new Promise((resolve, reject) => {
							if (sender.isDestroyed()) return reject(new Error('Electron renderer for this callback is gone'));
							const call_id = ++next_id;
							state.pending_callbacks.set(call_id, { resolve, reject });
							emit(sender, { kind: 'callback', callback_id, call_id, args: encode_wire(args, state.codec) as unknown[] });
						});
						promise.catch(() => undefined);
						return promise;
					};
					callback_registry.register(stub, { sender, callback_id });
					return stub;
				},
				decode_promise: () => Promise.reject(new Error('Promises cannot be sent to the electron main process')),
				is_buffer: value => Buffer.isBuffer(value),
				to_buffer: bytes => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
			}
		};
		senders.set(sender.id, state);
		sender.once('destroyed', () => {
			for (const pending of state.pending_callbacks.values()) pending.reject(new Error('Electron renderer was destroyed'));
			senders.delete(sender.id);
		});
		return state;
	};

	const describe = (instance: object): ElectronNativeDescription => {
		const description: ElectronNativeDescription = { methods: [], values: {} };
		for (const [key, value] of Object.entries(instance)) {
			if (typeof value === 'function') description.methods.push(key);
			else description.values[key] = value;
		}
		return description;
	};

	const resolve_target = (request: ElectronNativeRequest, state: SenderState, instance?: object): AnyFunction => {
		if (request.kind === 'call_handle') {
			const handle = state.handles.get(request.handle);
			if (!handle) throw new Error(`Electron native handle [${request.handle}] was released`);
			return handle;
		}
		const method = (instance as Record<string, unknown> | undefined)?.[(request as { method: string }).method];
		if (typeof method !== 'function') throw new Error(`Electron native method [${request.module}.${(request as { method: string }).method}] does not exist`);
		return (method as AnyFunction).bind(instance);
	};

	const respond = (state: SenderState, run: () => unknown): ElectronNativeResponse => {
		try {
			return { ok: true, value: encode_wire(run(), state.codec) };
		} catch (error) {
			return { ok: false, error: encode_wire(error, state.codec) };
		}
	};

	const on_invoke = async (event: { sender: ElectronIpcSender }, request: ElectronNativeRequest): Promise<ElectronNativeResponse> => {
		const state = state_of(event.sender);
		try {
			const instance = request.kind === 'call_handle' ? undefined : await load_module(request.module);
			if (request.kind === 'describe') return respond(state, () => describe(instance!));
			const target = resolve_target(request, state, instance);
			const value = await target(...(decode_wire(request.args, state.codec) as unknown[]));
			return respond(state, () => value);
		} catch (error) {
			return { ok: false, error: encode_wire(error, state.codec) };
		}
	};

	const on_invoke_sync = (event: ElectronIpcMainEvent, request: ElectronNativeRequest) => {
		const state = state_of(event.sender);
		event.returnValue = respond(state, () => {
			if (request.kind === 'describe') throw new Error('describe must be invoked asynchronously');
			const instance = request.kind === 'call' ? loaded.get(request.module) : undefined;
			if (request.kind === 'call' && !instance) throw new Error(`Electron native module [${request.module}] is not loaded yet`);
			return resolve_target(request, state, instance)(...(decode_wire(request.args, state.codec) as unknown[]));
		});
	};

	const on_callback_result = (event: ElectronIpcMainEvent, result: ElectronNativeCallbackResult) => {
		const state = state_of(event.sender);
		const pending = state.pending_callbacks.get(result.call_id);
		if (!pending) return;
		state.pending_callbacks.delete(result.call_id);
		const value = decode_wire(result.response.ok ? result.response.value : result.response.error, state.codec);
		if (result.response.ok) pending.resolve(value);
		else pending.reject(value);
	};

	const on_release = (event: ElectronIpcMainEvent, handles: number[]) => {
		const state = state_of(event.sender);
		for (const handle of handles) state.handles.delete(handle);
	};

	ipc_main.handle(ElectronNativeChannel.INVOKE, on_invoke);
	ipc_main.on(ElectronNativeChannel.INVOKE_SYNC, on_invoke_sync);
	ipc_main.on(ElectronNativeChannel.CALLBACK_RESULT, on_callback_result);
	ipc_main.on(ElectronNativeChannel.RELEASE, on_release);

	return () => {
		ipc_main.removeHandler(ElectronNativeChannel.INVOKE);
		ipc_main.removeListener(ElectronNativeChannel.INVOKE_SYNC, on_invoke_sync);
		ipc_main.removeListener(ElectronNativeChannel.CALLBACK_RESULT, on_callback_result);
		ipc_main.removeListener(ElectronNativeChannel.RELEASE, on_release);
	};
}
