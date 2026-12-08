import { Buffer } from 'buffer';
import { decode_wire, ELECTRON_NATIVE_BRIDGE_KEY, encode_wire, type ElectronNativeBridge, type ElectronNativeDescription, type ElectronNativeEvent, type ElectronNativeRequest, type ElectronNativeResponse, type WireCodec } from '@native/electron/electron_protocol';
import type { ElectronNativeModuleName } from '@native/electron/electron_main';

type AnyFunction = (...args: unknown[]) => unknown;

interface Deferred {
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
}

export interface ElectronNativeModuleOpts<T> {
	sync?: (keyof T & string)[];
	overrides?: (remote: T) => Partial<T>;
}

let connection: { bridge: ElectronNativeBridge; codec: WireCodec } | undefined;

function create_connection(bridge: ElectronNativeBridge) {
	const callbacks = new Map<number, AnyFunction>();
	const pending_promises = new Map<number, Deferred>();
	const early_settlements = new Map<number, ElectronNativeResponse>();
	const handle_registry = new FinalizationRegistry<number>(handle => bridge.release([handle]));
	let next_callback_id = 0;

	const settle = (deferred: Deferred, response: ElectronNativeResponse) => {
		if (response.ok) deferred.resolve(decode_wire(response.value, codec));
		else deferred.reject(decode_wire(response.error, codec));
	};

	const codec: WireCodec = {
		encode_function: (fn) => {
			const id = ++next_callback_id;
			callbacks.set(id, fn);
			return id;
		},
		encode_promise: () => {
			throw new Error('Promises cannot be sent to electron native modules');
		},
		decode_function: (handle) => {
			const stub = async (...args: unknown[]) => await invoke({ kind: 'call_handle', handle, args });
			handle_registry.register(stub, handle);
			return stub;
		},
		decode_promise: promise_id => new Promise((resolve, reject) => {
			const early = early_settlements.get(promise_id);
			if (!early) return void pending_promises.set(promise_id, { resolve, reject });
			early_settlements.delete(promise_id);
			settle({ resolve, reject }, early);
		}),
		is_buffer: value => Buffer.isBuffer(value),
		to_buffer: bytes => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	};

	const run_callback = async (event: Extract<ElectronNativeEvent, { kind: 'callback' }>) => {
		const callback = callbacks.get(event.callback_id);
		try {
			if (!callback) throw new Error(`Electron native callback [${event.callback_id}] was released`);
			const value = await callback(...(decode_wire(event.args, codec) as unknown[]));
			bridge.send_callback_result({ call_id: event.call_id, response: { ok: true, value: encode_wire(value, codec) } });
		} catch (error) {
			bridge.send_callback_result({ call_id: event.call_id, response: { ok: false, error: encode_wire(error, codec) } });
		}
	};

	bridge.on_event((event) => {
		switch (event.kind) {
			case 'callback':
				void run_callback(event);
				break;
			case 'release':
				callbacks.delete(event.callback_id);
				break;
			case 'settle': {
				const deferred = pending_promises.get(event.promise_id);
				if (!deferred) return void early_settlements.set(event.promise_id, event.response);
				pending_promises.delete(event.promise_id);
				settle(deferred, event.response);
				break;
			}
		}
	});

	return { bridge, codec };
}

function get_connection() {
	if (connection) return connection;
	const bridge = (globalThis as Record<string, unknown>)[ELECTRON_NATIVE_BRIDGE_KEY] as ElectronNativeBridge | undefined;
	if (!bridge) throw new Error('Electron native bridge is not exposed; call expose_electron_native in the preload script');
	connection = create_connection(bridge);
	return connection;
}

function unwrap(response: ElectronNativeResponse): unknown {
	const { codec } = get_connection();
	if (response.ok) return decode_wire(response.value, codec);
	throw decode_wire(response.error, codec);
}

function encode_request(request: ElectronNativeRequest): ElectronNativeRequest {
	if (request.kind === 'describe') return request;
	return { ...request, args: encode_wire(request.args, get_connection().codec) as unknown[] };
}

export async function invoke(request: ElectronNativeRequest): Promise<unknown> {
	return unwrap(await get_connection().bridge.invoke(encode_request(request)));
}

export function invoke_sync(request: ElectronNativeRequest): unknown {
	return unwrap(get_connection().bridge.invoke_sync(encode_request(request)));
}

export async function load_electron_native<T extends object>(module: ElectronNativeModuleName, opts: ElectronNativeModuleOpts<T> = {}): Promise<T> {
	const description = await invoke({ kind: 'describe', module }) as ElectronNativeDescription;
	const sync = new Set<string>(opts.sync);
	const remote: Record<string, unknown> = { ...description.values };
	for (const method of description.methods) {
		remote[method] = sync.has(method)
			? (...args: unknown[]) => invoke_sync({ kind: 'call', module, method, args })
			: async (...args: unknown[]) => await invoke({ kind: 'call', module, method, args });
	}
	return { ...remote, ...opts.overrides?.(remote as T) } as T;
}
