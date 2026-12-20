import type { PromiseResult } from '@common/types';
import { generror_catch, type ErrorSeverity } from '@common/utils/error_util';
import { TAURI_INTERNALS_KEY } from '@native/tauri/tauri_protocol';

const SERIALIZE_TO_IPC_FN = '__TAURI_TO_IPC_KEY__';
const PLUGIN = 'illrusti';

export type TauriInvokeArgs = Record<string, unknown> | ArrayBuffer | Uint8Array;

interface TauriInternals {
	invoke: (cmd: string, args?: TauriInvokeArgs, options?: { headers?: Record<string, string> }) => Promise<unknown>;
	transformCallback: (callback: (message: any) => void, once?: boolean) => number;
	unregisterCallback: (id: number) => void;
}

function internals(): TauriInternals {
	const value = (globalThis as Record<string, unknown>)[TAURI_INTERNALS_KEY] as TauriInternals | undefined;
	if (!value) throw new Error('Not running inside a Tauri webview');
	return value;
}

export class TauriChannel<T> {
	readonly id: number;
	#next_index = 0;
	#pending: Record<number, T> = {};
	#end_index: number | undefined;

	constructor(private readonly on_message: (message: T) => void = () => undefined) {
		this.id = internals().transformCallback((raw: { index: number; message: T } | { index: number; end: true }) => {
			if ('end' in raw) {
				if (raw.index === this.#next_index) this.#cleanup();
				else this.#end_index = raw.index;
				return;
			}
			if (raw.index !== this.#next_index) return void (this.#pending[raw.index] = raw.message);
			this.#deliver(raw.message);
			while (this.#next_index in this.#pending) {
				const message = this.#pending[this.#next_index];
				delete this.#pending[this.#next_index];
				this.#deliver(message);
			}
			if (this.#next_index === this.#end_index) this.#cleanup();
		});
	}

	#deliver(message: T) {
		this.#next_index++;
		try {
			this.on_message(message);
		} catch (error) {
			queueMicrotask(() => { throw error; });
		}
	}

	#cleanup() {
		internals().unregisterCallback(this.id);
	}

	[SERIALIZE_TO_IPC_FN]() {
		return `__CHANNEL__:${this.id}`;
	}

	toJSON() {
		return this[SERIALIZE_TO_IPC_FN]();
	}
}

export function tauri_error(e: unknown): Error {
	if (e instanceof Error) return e;
	return new Error(typeof e === 'string' ? e : JSON.stringify(e));
}

export async function illrusti<T>(command: string, args: TauriInvokeArgs = {}, headers?: Record<string, string>): Promise<T> {
	try {
		return await internals().invoke(`plugin:${PLUGIN}|${command}`, args, headers ? { headers } : undefined) as T;
	} catch (e) {
		throw tauri_error(e);
	}
}

export async function illrusti_result<T>(command: string, args: TauriInvokeArgs, msg: string, severity: ErrorSeverity = 'MEDIUM', context: object = {}): PromiseResult<T> {
	try {
		return await illrusti<T>(command, args);
	} catch (e) {
		return generror_catch(e, msg, severity, context);
	}
}

export function raw_body(data: ArrayBufferView | ArrayBuffer): Uint8Array {
	const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
	return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
}
