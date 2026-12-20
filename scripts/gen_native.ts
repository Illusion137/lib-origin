import { fs,load_native_fs } from "@native/fs/fs";
import pathlib from "path";

const native_name = "zip";
const native_iname = "Zip";

const base_path = "./roze/native/";

const import_ts_contents = `import type { ${native_iname} } from "@native/${native_name}/${native_name}.base";
import { define_native_module } from "@native/native_module";

const ${native_name}_module = define_native_module<${native_iname}>("${native_name}/${native_iname}", {
	WEB: null,
	NODE: async () => (await import("./${native_name}.node.ts")).node_${native_name},
	REACT_NATIVE: async () => (await import("./${native_name}.mobile.ts")).mobile_${native_name},
	ELECTRON_RENDERER: async () => await (await import("../electron/electron_renderer.ts")).load_electron_native<${native_iname}>("${native_name}"),
	TAURI: null
});

export async function load_native_${native_name}(): Promise<${native_iname}> {
	return await ${native_name}_module.load();
}

export function ${native_name}(): ${native_iname} {
	return ${native_name}_module.get();
}
`;

const base_ts_contents = `export interface ${native_iname} {
    
}
`;

const mobile_ts_contents = `import type { ${native_iname} } from "@native/${native_name}/${native_name}.base";

export const mobile_${native_name}: ${native_iname} = {

};
`;

const node_ts_contents = `import type { ${native_iname} } from "@native/${native_name}/${native_name}.base";

export const node_${native_name}: ${native_iname} = {

};
`;

async function gen_native_main() {
	await load_native_fs();
	await fs().make_directory(pathlib.join(base_path, native_name));
	await fs().write_file_as_string(pathlib.join(base_path, native_name, native_name + ".ts"), import_ts_contents, {});
	await fs().write_file_as_string(pathlib.join(base_path, native_name, native_name + ".base.ts"), base_ts_contents, {});
	await fs().write_file_as_string(pathlib.join(base_path, native_name, native_name + ".mobile.ts"), mobile_ts_contents, {});
	await fs().write_file_as_string(pathlib.join(base_path, native_name, native_name + ".node.ts"), node_ts_contents, {});
}

gen_native_main().catch((e) => console.error(e));
//fire water wind earth
