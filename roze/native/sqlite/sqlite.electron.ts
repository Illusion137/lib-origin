import type { SQLiteModule, RawSQLiteConnection, DrizzleDB, SQLiteRow } from '@native/sqlite/sqlite.base';
import type { ElectronMainSQLite } from '@native/sqlite/sqlite.electron_main';
import { invoke, invoke_sync } from '@native/electron/electron_renderer';
import { drizzle } from 'drizzle-orm/sqlite-proxy';

type MainMethod = keyof ElectronMainSQLite;

const electron_sqlite_client = Symbol('electron_sqlite_client');

interface ElectronSQLiteClient {
	[electron_sqlite_client]: RawSQLiteConnection;
	close: () => void;
}

async function call<M extends MainMethod>(method: M, ...args: Parameters<ElectronMainSQLite[M]>): Promise<ReturnType<ElectronMainSQLite[M]>> {
	return await invoke({ kind: 'call', module: 'sqlite', method, args }) as ReturnType<ElectronMainSQLite[M]>;
}

function call_sync<M extends MainMethod>(method: M, ...args: Parameters<ElectronMainSQLite[M]>): ReturnType<ElectronMainSQLite[M]> {
	return invoke_sync({ kind: 'call', module: 'sqlite', method, args }) as ReturnType<ElectronMainSQLite[M]>;
}

function raw_connection(name: string, location: string): RawSQLiteConnection {
	return {
		execute_sync: (sql, params = []) => call_sync('execute', name, location, sql, params),
		execute_async: async (sql, params = []): Promise<SQLiteRow[]> => await call('execute', name, location, sql, params),
		execute_statement: async (sql, params = []) => {
			await call('execute', name, location, sql, params);
		},
		execute_transaction: async (fn) => {
			await fn();
		}
	};
}

function is_electron_sqlite_client(client: unknown): client is ElectronSQLiteClient {
	return typeof client === 'object' && client !== null && electron_sqlite_client in client;
}

export async function create_electron_sqlite(): Promise<SQLiteModule> {
	await invoke({ kind: 'describe', module: 'sqlite' });
	return {
		open_database: (name, location) => {
			const db = drizzle(
				async (sql, params, method) => await call('query', name, location, { sql, params, method }),
				async queries => await call('batch', name, location, queries)
			);
			const client: ElectronSQLiteClient = {
				[electron_sqlite_client]: raw_connection(name, location),
				close: () => call_sync('close', name, location)
			};
			return Object.assign(db, { $client: client }) as unknown as DrizzleDB;
		},
		open_raw_connection: (name, location) => raw_connection(name, location),
		wrap_client: (client) => {
			if (!is_electron_sqlite_client(client)) throw new Error('wrap_client on electron only accepts clients from open_database');
			return client[electron_sqlite_client];
		}
	};
}
