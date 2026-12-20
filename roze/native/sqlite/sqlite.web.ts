import type { SQLiteModule, RawSQLiteConnection, DrizzleDB, SQLiteRow } from '@native/sqlite/sqlite.base';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import { drizzle } from 'drizzle-orm/sql-js';
import { milliseconds_of } from '@common/utils/util';

const SQL_JS_VERSION = '1.17.0';
const IDB_NAME = 'roze_sqlite';
const IDB_STORE = 'databases';
const FLUSH_INTERVAL_MS = milliseconds_of({ seconds: 2 });

interface PersistedDatabase {
	key: string;
	db: Database;
	dirty: boolean;
	schema_version: number;
}

function idb_request<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
	});
}

function open_idb(): Promise<IDBDatabase> {
	const request = indexedDB.open(IDB_NAME, 1);
	request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
	return idb_request(request);
}

async function load_stored_databases(idb: IDBDatabase): Promise<Map<string, Uint8Array>> {
	const store = idb.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE);
	const [keys, values] = await Promise.all([idb_request(store.getAllKeys()), idb_request(store.getAll())]);
	return new Map(keys.map((key, i) => [key as string, values[i] as Uint8Array]));
}

function schema_version(db: Database): number {
	return Number(db.exec('PRAGMA schema_version')[0]?.values[0]?.[0] ?? 0);
}

function query_rows(db: Database, sql: string, params: any[] = []): SQLiteRow[] {
	const statement = db.prepare(sql);
	const rows: SQLiteRow[] = [];
	try {
		statement.bind(params);
		while (statement.step()) rows.push(statement.getAsObject());
	} finally {
		statement.free();
	}
	return rows;
}

function wrap_sql_js_client(client: Database): RawSQLiteConnection {
	return {
		execute_sync: (sql, params = []) => query_rows(client, sql, params),
		execute_async: async (sql, params = []) => query_rows(client, sql, params),
		execute_statement: async (sql, params = []) => {
			client.run(sql, params);
		},
		execute_transaction: async (fn) => {
			await fn();
		}
	};
}

let bundled_wasm: Uint8Array | undefined;

export function provide_sql_js_wasm(wasm: Uint8Array) {
	bundled_wasm = wasm;
}

export async function create_web_sqlite({ require_bundled_wasm = false } = {}): Promise<SQLiteModule> {
	if (require_bundled_wasm && bundled_wasm === undefined) throw new Error('sql.js wasm was not provided; call provide_sql_js_wasm before loading sqlite');
	const sql_js_config = bundled_wasm !== undefined
		? { wasmBinary: bundled_wasm as unknown as ArrayBuffer }
		: { locateFile: (file: string) => `https://cdn.jsdelivr.net/npm/sql.js@${SQL_JS_VERSION}/dist/${file}` };
	const [SQL, idb]: [SqlJsStatic, IDBDatabase] = await Promise.all([
		initSqlJs(sql_js_config),
		open_idb()
	]);
	const stored = await load_stored_databases(idb);
	const opened = new Map<string, PersistedDatabase>();

	const flush = async (entry: PersistedDatabase) => {
		const current_schema_version = schema_version(entry.db);
		if (!entry.dirty && current_schema_version === entry.schema_version) return;
		entry.dirty = false;
		entry.schema_version = current_schema_version;
		const bytes = entry.db.export();
		stored.set(entry.key, bytes);
		await idb_request(idb.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).put(bytes, entry.key));
	};
	const flush_all = () => Promise.all([...opened.values()].map(entry => flush(entry).catch(console.error)));

	setInterval(() => void flush_all(), FLUSH_INTERVAL_MS);
	if (typeof window !== 'undefined') window.addEventListener('pagehide', () => void flush_all());
	if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden') void flush_all();
	});

	const open = (name: string, location: string): Database => {
		const key = `${location}/${name}`;
		const existing = opened.get(key);
		if (existing) return existing.db;
		const db = new SQL.Database(stored.get(key));
		const entry: PersistedDatabase = { key, db, dirty: !stored.has(key), schema_version: schema_version(db) };
		db.updateHook(() => { entry.dirty = true; });
		const close = db.close.bind(db);
		db.close = () => {
			opened.delete(key);
			const saved = flush(entry);
			close();
			saved.catch(console.error);
		};
		opened.set(key, entry);
		return db;
	};

	return {
		open_database: (name, location) => {
			const client = open(name, location);
			return Object.assign(drizzle(client), { $client: client }) as unknown as DrizzleDB;
		},
		open_raw_connection: (name, location) => wrap_sql_js_client(open(name, location)),
		wrap_client: client => wrap_sql_js_client(client)
	};
}
