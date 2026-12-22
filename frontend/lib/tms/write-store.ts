import { query } from "../db";
import type { WriteOpRecord, WriteOpStore } from "./types";

const FIELDS =
  "idempotency_key, awb, action, payload_hash, status, response";

export function createPgWriteOpStore(): WriteOpStore {
  return {
    async claim(input) {
      const inserted = await query<WriteOpRecord>(
        `INSERT INTO write_ops (idempotency_key, awb, action, payload_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING ${FIELDS}`,
        [input.idempotency_key, input.awb, input.action, input.payload_hash],
      );

      if (inserted.rows[0]) {
        return { record: inserted.rows[0], created: true };
      }

      const existing = await query<WriteOpRecord>(
        `SELECT ${FIELDS} FROM write_ops WHERE idempotency_key = $1`,
        [input.idempotency_key],
      );

      if (!existing.rows[0]) {
        throw new Error(`write_ops row missing for ${input.idempotency_key}`);
      }

      return { record: existing.rows[0], created: false };
    },

    async markDone(idempotency_key, response) {
      await query(
        `UPDATE write_ops
         SET status = 'done', response = $2, updated_at = NOW()
         WHERE idempotency_key = $1`,
        [idempotency_key, response === undefined ? null : response],
      );
    },

    async markFailed(idempotency_key, error) {
      await query(
        `UPDATE write_ops
         SET status = 'failed', response = $2, updated_at = NOW()
         WHERE idempotency_key = $1`,
        [idempotency_key, error === undefined ? null : error],
      );
    },
  };
}
