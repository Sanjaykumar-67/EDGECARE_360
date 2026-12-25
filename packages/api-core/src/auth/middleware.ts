import { createHash } from "node:crypto";
import { jwtVerify } from "jose";
import type { RequestHandler } from "express";
import type { Pool } from "pg";
import type { ServiceConfig } from "../config.js";
import type { AuthContext, AuthRole, AuthUser } from "./types.js";
import { writeAudit } from "./audit.js";

export interface AuthRequestHandler extends RequestHandler {
  (request: Parameters<RequestHandler>[0], response: Parameters<RequestHandler>[1], next: Parameters<RequestHandler>[2]): void;
}

function bearerToken(header: string | undefined): string | undefined {
  if (!header?.startsWith("Bearer ")) return undefined;
  return header.slice(7).trim();
}

export function requireAuth(pool: Pool, config: ServiceConfig): RequestHandler {
  return async (request, response, next) => {
    const token = bearerToken(request.header("authorization"));
    if (!token) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Authentication required", requestId: request.id } });
      return;
    }

    try {
      const verified = await jwtVerify(token, new TextEncoder().encode(config.authJwtSecret), { issuer: "edgecare-360", audience: config.role });
      const claims = verified.payload;
      if (typeof claims.sub !== "string" || typeof claims.sid !== "string" || typeof claims.ver !== "number") throw new Error("Invalid token claims");
      const table = config.role === "cloud" ? "platform_users" : "users";
      const result = await pool.query(
        `SELECT u.id, u.email, u.full_name, u.${config.role === "cloud" ? "role" : "role_key"} AS role, u.status, u.token_version${config.role === "edge" ? ", u.hospital_id, u.department_id" : ""}
         FROM ${table} u JOIN refresh_sessions s ON s.user_id=u.id
         WHERE u.id = $1 AND s.id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() LIMIT 1`,
        [claims.sub, claims.sid]
      );
      const row = result.rows[0];
      if (!row || row.status !== "active" || Number(row.token_version) !== claims.ver) throw new Error("Inactive account or stale token");
      if (config.role === "edge" && row.hospital_id !== config.hospitalId) throw new Error("Hospital scope mismatch");

      const user: AuthUser = {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        role: row.role as AuthRole,
        status: row.status,
        tokenVersion: Number(row.token_version),
        ...(config.role === "edge" && { hospitalId: row.hospital_id, departmentId: row.department_id })
      };
      const auth: AuthContext = { user, sessionId: claims.sid };
      response.locals.auth = auth;
      next();
    } catch {
      const tokenHash = createHash("sha256").update(token).digest("hex");
      await writeAudit(pool, undefined, "auth.token_rejected", "session", null, "denied", request.id, { tokenHashPrefix: tokenHash.slice(0, 12) }, config.role).catch(() => undefined);
      response.status(401).json({ error: { code: "INVALID_OR_EXPIRED_TOKEN", message: "Access token is invalid or expired", requestId: request.id } });
    }
  };
}

export function requireRoles(...roles: AuthRole[]): RequestHandler {
  return (request, response, next) => {
    const auth = response.locals.auth as AuthContext | undefined;
    if (!auth || !roles.includes(auth.user.role)) {
      response.status(403).json({ error: { code: "FORBIDDEN", message: "Insufficient permission", requestId: request.id } });
      return;
    }
    next();
  };
}

export function getAuth(response: import("express").Response): AuthContext {
  return response.locals.auth as AuthContext;
}
