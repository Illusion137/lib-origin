import type { EnvReads } from './botguard_solver.base';

const WRAP_OBJECTS = ['navigator', 'screen', 'document', 'performance', 'location', 'history'] as const;
const WINDOW_PROPS = ['innerWidth', 'innerHeight', 'outerWidth', 'outerHeight', 'devicePixelRatio', 'screenX', 'screenY', 'name', 'crossOriginIsolated'] as const;

function record(reads: EnvReads, category: string, key: string, value: unknown): void {
	(reads[category] = reads[category] ?? {});
	if (reads[category][key] !== undefined) return;
	try { reads[category][key] = typeof value === 'function' ? '[fn]' : value && typeof value === 'object' ? JSON.stringify(value).slice(0, 200) : value; } catch { reads[category][key] = '[unserializable]'; }
}

function wrap(target: object, category: string, reads: EnvReads): object {
	const bound_fns = new WeakMap<(...a: unknown[]) => unknown, (...a: unknown[]) => unknown>();
	return new Proxy(target, {
		get(object, prop) {
			const value = Reflect.get(object, prop, object);
			if (typeof prop === 'string') record(reads, category, prop, value);
			if (typeof value !== 'function') return value;
			const fn = value as (...a: unknown[]) => unknown;
			let bound = bound_fns.get(fn);
			if (!bound) {
				bound = new Proxy(fn, { apply(f, _thisArg, args) { return Reflect.apply(f, object, args); } });
				bound_fns.set(fn, bound);
			}
			return bound;
		}
	});
}

// Installs the capture against a jsdom window + the current realm. Returns the collected reads (filled as the snapshot runs) and a restore() to undo the one global override. Call before the interpreter runs.
export function install_env_capture(win: typeof globalThis): { reads: EnvReads; restore: () => void } {
	const reads: EnvReads = {};
	const window = win as unknown as Record<string, unknown>;
	// Remember every property descriptor we overwrite so restore() can put the originals back exactly, otherwise the getter-only overrides leak onto globalThis and break the next VM's Object.assign.
	const originals: { target: object; key: string; descriptor: PropertyDescriptor | undefined }[] = [];
	const override = (target: object, key: string, descriptor: PropertyDescriptor): void => {
		try { originals.push({ target, key, descriptor: Object.getOwnPropertyDescriptor(target, key) }); Object.defineProperty(target, key, descriptor); } catch { /* read-only */ }
	};

	for (const name of WRAP_OBJECTS) {
		const object = window[name];
		if (!object || typeof object !== 'object') continue;
		const wrapped = wrap(object, name, reads);
		override(win, name, { get: () => wrapped, configurable: true });
		const dom_win = window.window as object | undefined;
		if (dom_win && dom_win !== win) override(dom_win, name, { get: () => wrapped, configurable: true });
	}

	for (const prop of WINDOW_PROPS) {
		const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(win), prop) ?? Object.getOwnPropertyDescriptor(win, prop);
		const dom_win = window.window as Record<string, unknown> | undefined;
		override(win, prop, {
			get() {
				const value = descriptor?.get ? descriptor.get.call(win) : descriptor && 'value' in descriptor ? descriptor.value : dom_win !== window ? dom_win?.[prop] : undefined;
				record(reads, 'window', prop, value);
				return value;
			},
			configurable: true
		});
	}

	const resolved = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'resolvedOptions')!.value as (this: Intl.DateTimeFormat) => Intl.ResolvedDateTimeFormatOptions;
	Intl.DateTimeFormat.prototype.resolvedOptions = new Proxy(resolved, {
		apply(fn, thisArg, args) {
			const options = Reflect.apply(fn, thisArg, args) as Intl.ResolvedDateTimeFormatOptions;
			record(reads, 'intl', 'timeZone', options.timeZone);
			record(reads, 'intl', 'locale', options.locale);
			return options;
		}
	});
	const timezone_offset = Object.getOwnPropertyDescriptor(Date.prototype, 'getTimezoneOffset')!.value as (this: Date) => number;
	Date.prototype.getTimezoneOffset = new Proxy(timezone_offset, {
		apply(fn, thisArg, args) {
			const value = Reflect.apply(fn, thisArg, args) as number;
			record(reads, 'date', 'getTimezoneOffset', value);
			return value;
		}
	});

	return {
		reads,
		restore: () => {
			Intl.DateTimeFormat.prototype.resolvedOptions = resolved;
			Date.prototype.getTimezoneOffset = timezone_offset;
			for (const { target, key, descriptor } of originals.reverse()) {
				try { if (descriptor) Object.defineProperty(target, key, descriptor); else delete (target as Record<string, unknown>)[key]; } catch { /* leave as-is */ }
			}
		}
	};
}
