import { createHash, randomBytes, randomUUID } from "node:crypto";
import argon2 from "argon2";
import { SignJWT } from "jose";
import type { Pool, PoolClient } from "pg";
import type { Request, Response } from "express";
import type { ServiceConfig } from "../config.js";
import { writeAudit } from "./audit.js";
import type { AuthRole, AuthUser } from "./types.js";

const accessSeconds = 600;
const refreshDays = 7;

function refreshCookieName(config: ServiceConfig): string {
  return config.role === "cloud" ? "edgecare_refresh_cloud" : `edgecare_refresh_edge_${config.hospitalId}`;
}

function refreshHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function cookieOptions(config: ServiceConfig) {
  return {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "lax" as const,
    path: "/api/v1/auth",
    maxAge: refreshDays * 24 * 60 * 60 * 1000
  };
}

export function clearRefreshCookie(response: Response, config: ServiceConfig): void {
  response.clearCookie(refreshCookieName(config), { ...cookieOptions(config), maxAge: undefined });
}

export async function issueSession(
  pool: Pool,
  config: ServiceConfig,
  request: Request,
  response: Response,
  user: AuthUser
): Promise<{ accessToken: string; user: Omit<AuthUser, "tokenVersion" | "status"> }> {
  const sessionId = randomUUID();
  const refreshToken = randomBytes(48).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + refreshDays * 24 * 60 * 60 * 1000);
  const table = "refresh_sessions";
  await pool.query(
    `INSERT INTO ${table} (id, user_id, token_hash, expires_at, user_agent, ip_address) VALUES ($1,$2,$3,$4,$5,$6)`,
    [sessionId, user.id, refreshHash(refreshToken), expiresAt, request.get("user-agent") ?? null, request.ip ?? null]
  );
  const accessToken = await new SignJWT({ sid: sessionId, role: user.role, ver: user.tokenVersion })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer("edgecare-360")
    .setAudience(config.role)
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${accessSeconds}s`)
    .sign(new TextEncoder().encode(config.authJwtSecret));
  response.cookie(refreshCookieName(config), refreshToken, cookieOptions(config));
  return {
    accessToken,
    user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role, ...(user.hospitalId && { hospitalId: user.hospitalId }), ...(user.departmentId !== undefined && { departmentId: user.departmentId }) }
  };
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try { return await argon2.verify(hash, password); } catch { return false; }
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function login(
  pool: Pool,
  config: ServiceConfig,
  request: Request,
  response: Response,
  email: string,
  password: string
): Promise<{ accessToken: string; user: Omit<AuthUser, "tokenVersion" | "status"> } | undefined> {
  const table = config.role === "cloud" ? "platform_users" : "users";
  const roleColumn = config.role === "cloud" ? "role" : "role_key AS role";
  const result = await pool.query(
    `SELECT id, email, full_name, password_hash, ${roleColumn}, status, token_version${config.role === "edge" ? ", hospital_id, department_id" : ""}
     FROM ${table} WHERE email = $1 LIMIT 1`,
    [email.trim().toLowerCase()]
  );
  const row = result.rows[0];
  if (!row || row.status !== "active" || !(await verifyPassword(password, row.password_hash))) {
    await writeAudit(pool, undefined, "auth.login", "user", null, "denied", request.id, { identity: email.trim().toLowerCase() }, config.role).catch(() => undefined);
    return undefined;
  }
  if (config.role === "edge" && row.hospital_id !== config.hospitalId) {
    await writeAudit(pool, undefined, "auth.login", "user", null, "denied", request.id, { identity: email.trim().toLowerCase() }, config.role).catch(() => undefined);
    return undefined;
  }
  const user: AuthUser = {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role as AuthRole,
    status: row.status,
    tokenVersion: Number(row.token_version),
    ...(config.role === "edge" && { hospitalId: row.hospital_id, departmentId: row.department_id })
  };
  const issued = await issueSession(pool, config, request, response, user);
  await writeAudit(pool, { user, sessionId: "login" }, "auth.login", "user", user.id, "success", request.id);
  return issued;
}

export async function rotateRefreshSession(
  pool: Pool,
  config: ServiceConfig,
  request: Request,
  response: Response
): Promise<{ accessToken: string; user: Omit<AuthUser, "tokenVersion" | "status"> } | undefined> {
  const token = request.cookies?.[refreshCookieName(config)] as string | undefined;
  if (!token) {
    await writeAudit(pool, undefined, "auth.refresh", "session", null, "denied", request.id, {}, config.role).catch(() => undefined);
    return undefined;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const roleColumn = config.role === "cloud" ? "u.role" : "u.role_key AS role";
    const sessions = await client.query(
      `SELECT s.id AS session_id, s.user_id, u.email, u.full_name, ${roleColumn}, u.status, u.token_version${config.role === "edge" ? ", u.hospital_id, u.department_id" : ""}
       FROM refresh_sessions s JOIN ${config.role === "cloud" ? "platform_users" : "users"} u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > now() FOR UPDATE OF s`,
      [refreshHash(token)]
    );
    const row = sessions.rows[0];
    if (!row || row.status !== "active" || (config.role === "edge" && row.hospital_id !== config.hospitalId)) {
      await client.query("ROLLBACK");
      clearRefreshCookie(response, config);
      await writeAudit(pool, undefined, "auth.refresh", "session", null, "denied", request.id, {}, config.role).catch(() => undefined);
      return undefined;
    }
    await client.query("UPDATE refresh_sessions SET revoked_at=now() WHERE id=$1", [row.session_id]);
    const user: AuthUser = {
      id: row.user_id, email: row.email, fullName: row.full_name, role: row.role as AuthRole,
      status: row.status, tokenVersion: Number(row.token_version),
      ...(config.role === "edge" && { hospitalId: row.hospital_id, departmentId: row.department_id })
    };
    const newSessionId = randomUUID();
    const refreshToken = randomBytes(48).toString("base64url");
    const expiresAt = new Date(Date.now() + refreshDays * 24 * 60 * 60 * 1000);
    await client.query(
      `INSERT INTO refresh_sessions (id,user_id,token_hash,expires_at,user_agent,ip_address) VALUES ($1,$2,$3,$4,$5,$6)`,
      [newSessionId, user.id, refreshHash(refreshToken), expiresAt, request.get("user-agent") ?? null, request.ip ?? null]
    );
    const accessToken = await new SignJWT({ sid: newSessionId, role: user.role, ver: user.tokenVersion })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" }).setIssuer("edgecare-360").setAudience(config.role)
      .setSubject(user.id).setIssuedAt().setExpirationTime(`${accessSeconds}s`)
      .sign(new TextEncoder().encode(config.authJwtSecret));
    await client.query("COMMIT");
    response.cookie(refreshCookieName(config), refreshToken, cookieOptions(config));
    await writeAudit(pool, { user, sessionId: newSessionId }, "auth.refresh", "session", newSessionId, "success", request.id);
    return { accessToken, user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role, ...(user.hospitalId && { hospitalId: user.hospitalId }), ...(user.departmentId !== undefined && { departmentId: user.departmentId }) } };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeRefreshSession(pool: Pool, config: ServiceConfig, request: Request, userId?: string): Promise<void> {
  const token = request.cookies?.[refreshCookieName(config)] as string | undefined;
  if (!token) return;
  await pool.query(
    `UPDATE refresh_sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL${userId ? " AND user_id=$2" : ""}`,
    userId ? [refreshHash(token), userId] : [refreshHash(token)]
  );
}

export async function writeAuditInTransaction(client: PoolClient, context: Parameters<typeof writeAudit>[1], action: string, resourceType: string, resourceId: string | null, requestId: string | undefined, metadata: Record<string, unknown> = {}) {
  await writeAudit(client, context, action, resourceType, resourceId, "success", requestId, metadata);
}
