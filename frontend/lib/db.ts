
import { Pool } from "pg";

let poolInstance: Pool | null = null;

export function getPool(): Pool {
  if (!poolInstance) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is not defined");
    }

    poolInstance = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      allowExitOnIdle: true,
    });

    poolInstance.on("error", (err) => {
      console.error("Unexpected PostgreSQL pool error:", err);
    });
  }

  return poolInstance;
}

async function migrate(): Promise<void> {
  const client = await getPool().connect();

  try {
    await client.query("BEGIN");

    await client.query(`
      CREATE TABLE IF NOT EXISTS ndr_events (
        ndr_id TEXT PRIMARY KEY,
        awb TEXT NOT NULL,
        brand TEXT,
        reason_code TEXT,
        attempt_no INTEGER NOT NULL DEFAULT 0,
        attempted_at TIMESTAMPTZ,
        raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        status TEXT NOT NULL DEFAULT 'received',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS shipments (
        awb TEXT PRIMARY KEY,
        brand TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        payment_mode TEXT,
        cod_amount NUMERIC(12, 2) DEFAULT 0,
        recipient_name TEXT,
        phone TEXT,
        address_line1 TEXT,
        address_line2 TEXT,
        landmark TEXT,
        city TEXT,
        state TEXT,
        pincode TEXT,
        country TEXT DEFAULT 'India',
        next_attempt_date DATE,
        next_attempt_slot TEXT,
        opted_out BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        awb TEXT NOT NULL REFERENCES shipments(awb),
        tms_api_key TEXT,
        reason_code TEXT,
        language TEXT DEFAULT 'en',
        state TEXT NOT NULL DEFAULT 'active',
        context JSONB NOT NULL DEFAULT '{}'::jsonb,
        outcome TEXT,
        resolved_at TIMESTAMPTZ,
        mode TEXT NOT NULL DEFAULT 'bot'
          CHECK (mode IN ('bot', 'human')),
        needs_human BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS messages (
        id BIGSERIAL PRIMARY KEY,
        conversation_id UUID NOT NULL
          REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL
          CHECK (role IN ('customer', 'agent', 'human')),
        text TEXT NOT NULL,
        masked_text TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS events (
        id BIGSERIAL PRIMARY KEY,
        awb TEXT NOT NULL,
        conversation_id UUID REFERENCES conversations(id),
        type TEXT NOT NULL,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS write_ops (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        idempotency_key TEXT NOT NULL UNIQUE,
        awb TEXT NOT NULL,
        action TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'done', 'failed')),
        response JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS optouts (
        reference TEXT PRIMARY KEY,
        reference_type TEXT NOT NULL
          CHECK (reference_type IN ('awb', 'customer')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS jobs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        type TEXT NOT NULL
          CHECK (type IN ('reminder', 'retry')),
        conversation_id UUID NOT NULL
          REFERENCES conversations(id) ON DELETE CASCADE,
        run_at TIMESTAMPTZ NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_ndr_events_awb
        ON ndr_events(awb);

      CREATE INDEX IF NOT EXISTS idx_conversations_awb
        ON conversations(awb);

      CREATE INDEX IF NOT EXISTS idx_messages_conversation
        ON messages(conversation_id, created_at);

      CREATE INDEX IF NOT EXISTS idx_events_awb
        ON events(awb, created_at);

      CREATE INDEX IF NOT EXISTS idx_events_conversation
        ON events(conversation_id, created_at);

      CREATE INDEX IF NOT EXISTS idx_write_ops_awb
        ON write_ops(awb);

      CREATE INDEX IF NOT EXISTS idx_jobs_pending
        ON jobs(run_at) WHERE status = 'pending';
    `);

    await client.query("COMMIT");
    console.log("Database schema initialized successfully.");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// One migration promise per module instance.
let migrationPromise: Promise<void> | null = null;

export function initDb(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = migrate().catch((error) => {
      migrationPromise = null;
      throw error;
    });
  }

  return migrationPromise;
}

export async function query<T extends Record<string, any> = any>(
  text: string,
  params?: unknown[]
) {
  await initDb();
  return getPool().query<T>(text, params);
}