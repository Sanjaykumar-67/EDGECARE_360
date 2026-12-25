import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { AuthContext } from "./types.js";

export async function writeAudit(
  executor: Pool | PoolClient,
  context: AuthContext | undefined,
  action: string,
  resourceType: string,
  resourceId: string | null,
  outcome: "success" | "denied" | "failure",
  requestId?: unknown,
  metadata: Record<string, unknown> = {},
  authority?: "cloud" | "edge"
): Promise<void> {
  const isCloud = authority === "cloud" || context?.user.role === "super_admin";
  const table = isCloud ? "cloud_audit_logs" : "audit_logs";
  try {
    await executor.query(
      `INSERT INTO ${table} (id, actor_user_id, action, resource_type, resource_id, outcome, metadata, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [randomUUID(), context?.user.id ?? null, action, resourceType, resourceId, outcome, JSON.stringify(metadata), requestId == null ? null : String(requestId).slice(0, 80)]
    );
  } catch (error) {
    if (outcome === "success") throw error;
  }
}
