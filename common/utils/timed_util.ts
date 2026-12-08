import type { PromiseResult, ResponseError } from '../types';

export async function wait(milliseconds: number) {
	return new Promise(function (resolve) {
		setTimeout(resolve, milliseconds, 'HASH_TIMED_OUT');
	});
}
export async function timeout_call(promise: () => Promise<any>, timeout_milliseconds: number) {
	await Promise.race([
		promise(),
		wait(timeout_milliseconds)
	]);
}
export function create_lock(): <T>(task: () => Promise<T>) => Promise<T> {
	let tail: Promise<void> = Promise.resolve();
	return <T>(task: () => Promise<T>): Promise<T> => {
		const run = tail.then(task);
		tail = run.then(() => undefined, () => undefined);
		return run;
	};
}

export function create_priority_scheduler() {
	let active_foreground = 0;
	let idle_waiters: (() => void)[] = [];
	let running_background: Promise<void> | undefined;

	async function foreground<T>(task: () => Promise<T>): Promise<T> {
		while (running_background !== undefined) await running_background;
		active_foreground += 1;
		try {
			return await task();
		} finally {
			active_foreground -= 1;
			if (active_foreground === 0) {
				const waiters = idle_waiters;
				idle_waiters = [];
				for (const waiter of waiters) waiter();
			}
		}
	}

	function background(task: () => Promise<void>): void {
		const start = async () => {
			while (active_foreground > 0 || running_background !== undefined) {
				if (running_background !== undefined) await running_background;
				else await new Promise<void>(resolve => idle_waiters.push(resolve));
			}
			const run: Promise<void> = task().finally(() => { if (running_background === run) running_background = undefined; });
			running_background = run;
			await run;
		};
		void start();
	}

	return { foreground, background };
}

export async function wait_for(condition_function: () => boolean, poll_rate_ms = 400) {
	const poll = (resolve: () => void) => {
		if (condition_function()) resolve();
		else setTimeout((_: never) => { poll(resolve); }, poll_rate_ms);
	};
	return new Promise(poll as never);
}
type BlockFetchResultSent<T> = ['sent', PromiseResult<T>];
type BlockFetchResultRecieved<T> = ['recieved', T | ResponseError];
const block_fetch_item_map: Record<string, BlockFetchResultSent<unknown> | BlockFetchResultRecieved<unknown>> = {};
export async function block_fetch_item<T>(key: string, callback: () => PromiseResult<T>): PromiseResult<T> {
	if (block_fetch_item_map[key]?.[0] === 'recieved') return block_fetch_item_map[key][1] as T | ResponseError;
	if (block_fetch_item_map[key]?.[0] === 'sent') {
		const recieved = await block_fetch_item_map[key][1] as T | ResponseError;
		block_fetch_item_map[key] = ['recieved', recieved];
		return recieved;
	}
	const sent_item = callback();
	block_fetch_item_map[key] = ['sent', sent_item];
	return await sent_item;
}
export function get_block_fetch_item(key: string): BlockFetchResultSent<unknown> | BlockFetchResultRecieved<unknown> | undefined {
	return block_fetch_item_map[key];
}
export function delete_block_fetch_item(key: string) {
	delete block_fetch_item_map[key];
}
