import { ELECTRON_NATIVE_BRIDGE_KEY, ElectronNativeChannel, type ElectronNativeBridge, type ElectronNativeEvent, type ElectronNativeResponse } from '@native/electron/electron_protocol';

export interface ElectronIpcRenderer {
	invoke: (channel: string, ...args: any[]) => Promise<any>;
	sendSync: (channel: string, ...args: any[]) => any;
	send: (channel: string, ...args: any[]) => void;
	on: (channel: string, listener: (event: unknown, ...args: any[]) => void) => unknown;
}

export interface ElectronContextBridge {
	exposeInMainWorld: (api_key: string, api: any) => void;
}

export function create_electron_native_bridge(ipc_renderer: ElectronIpcRenderer): ElectronNativeBridge {
	return {
		invoke: async request => await ipc_renderer.invoke(ElectronNativeChannel.INVOKE, request) as ElectronNativeResponse,
		invoke_sync: request => ipc_renderer.sendSync(ElectronNativeChannel.INVOKE_SYNC, request) as ElectronNativeResponse,
		send_callback_result: result => ipc_renderer.send(ElectronNativeChannel.CALLBACK_RESULT, result),
		release: handles => ipc_renderer.send(ElectronNativeChannel.RELEASE, handles),
		on_event: (listener) => {
			ipc_renderer.on(ElectronNativeChannel.EVENT, (_, event: ElectronNativeEvent) => listener(event));
		}
	};
}

export function expose_electron_native(context_bridge: ElectronContextBridge, ipc_renderer: ElectronIpcRenderer, context_isolated: boolean) {
	const bridge = create_electron_native_bridge(ipc_renderer);
	if (context_isolated) context_bridge.exposeInMainWorld(ELECTRON_NATIVE_BRIDGE_KEY, bridge);
	else Object.assign(globalThis, { [ELECTRON_NATIVE_BRIDGE_KEY]: bridge });
}
