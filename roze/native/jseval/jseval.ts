import { define_native_module } from '@native/native_module';

interface JSEval {
	eval_in_webview: (code: string, timeout_ms?: number) => any;
}

// eslint-disable-next-line @typescript-eslint/no-implied-eval
const function_jseval: JSEval = { eval_in_webview: (code: string) => { return new Function(code)(); } };

const jseval_module = define_native_module<JSEval>('jseval/JSEval', {
	WEB: async () => function_jseval,
	NODE: async () => function_jseval,
	REACT_NATIVE: async () => function_jseval,
	ELECTRON_RENDERER: async () => function_jseval,
	TAURI: async () => function_jseval
});

export async function load_native_jseval(): Promise<JSEval> {
	return await jseval_module.load();
}

export function jseval(): JSEval {
	return jseval_module.get();
}
