// D1Database is provided in the runtime types; keep the database untyped here to avoid dev-time type dependency

export class DatabaseCore {
  private static readonly STATE_TTL_MS = 60 * 60 * 1000;

  public readonly ready: Promise<void>;

  constructor(public readonly database: any) {
    this.ready = this.initialize();
  }

  private async initialize(): Promise<void> {
    await this.execute(`
      CREATE TABLE IF NOT EXISTS users (
        userId TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        passwordHash TEXT NOT NULL,
        createdAt TEXT NOT NULL
      )
    `);
  }

  public async execute(sql: string): Promise<void> {
    await this.database.prepare(sql).run();
  }

  public async firstRow<T>(sql: string, values: unknown[] = []): Promise<T | null> {
    await this.ready;
    const row = await (this.database.prepare(sql).bind(...values) as any).first();
    return (row as T) ?? null;
  }

  public async allRows<T>(sql: string, values: unknown[] = []): Promise<T[]> {
    await this.ready;
    const result = await (this.database.prepare(sql).bind(...values) as any).all();
    return (result.results ?? []) as T[];
  }

  public async run(sql: string, values: unknown[] = []): Promise<void> {
    await this.ready;
    await this.database.prepare(sql).bind(...values).run();
  }

  public oneHourFrom(isoTimestamp: string): string {
    return new Date(new Date(isoTimestamp).getTime() + DatabaseCore.STATE_TTL_MS).toISOString();
  }
}
