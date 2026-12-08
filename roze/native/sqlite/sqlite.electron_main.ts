import Database from 'better-sqlite3';
import { join } from 'node:path';
import type { SQLiteRow } from '@native/sqlite/sqlite.base';

export type ElectronSQLiteMethod = 'run' | 'all' | 'values' | 'get';

export interface ElectronSQLiteQuery {
	sql: string;
	params: any[];
	method: ElectronSQLiteMethod;
}

const connections = new Map<string, InstanceType<typeof Database>>();

function connection(name: string, location: string): InstanceType<typeof Database> {
	const path = join(location, name);
	const existing = connections.get(path);
	if (existing?.open) return existing;
	const created = new Database(path);
	connections.set(path, created);
	return created;
}

function run_query(client: InstanceType<typeof Database>, { sql, params, method }: ElectronSQLiteQuery): { rows: any } {
	const statement = client.prepare(sql);
	if (method === 'run' || !statement.reader) {
		statement.run(...params);
		return { rows: [] };
	}
	if (method === 'get') return { rows: statement.raw().get(...params) };
	return { rows: statement.raw().all(...params) };
}

function execute(client: InstanceType<typeof Database>, sql: string, params: any[]): SQLiteRow[] {
	const statement = client.prepare(sql);
	if (statement.reader) return statement.all(...params) as SQLiteRow[];
	statement.run(...params);
	return [];
}

export const electron_main_sqlite = {
	query: (name: string, location: string, query: ElectronSQLiteQuery) => run_query(connection(name, location), query),
	batch: (name: string, location: string, queries: ElectronSQLiteQuery[]) => {
		const client = connection(name, location);
		return client.transaction(() => queries.map(query => run_query(client, query)))();
	},
	execute: (name: string, location: string, sql: string, params: any[] = []) => execute(connection(name, location), sql, params),
	close: (name: string, location: string) => {
		const path = join(location, name);
		connections.get(path)?.close();
		connections.delete(path);
	}
};

export type ElectronMainSQLite = typeof electron_main_sqlite;
