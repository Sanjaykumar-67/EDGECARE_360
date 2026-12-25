import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import type { AuthServices } from "./types.js";
import { getAuth, requireAuth } from "./middleware.js";
import { clearRefreshCookie, login, revokeRefreshSession, rotateRefreshSession } from "./service.js";
import { writeAudit } from "./audit.js";

const loginSchema = z.object({ email: z.string().email().max(320), password: z.string().min(1).max(256) }).strict();
const passwordSchema = z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(12).max(256) }).strict();

export function createAuthRouter(services: AuthServices): Router {
  const router = Router();
  const auth = requireAuth(services.pool, services.config);
  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

  router.post("/login", loginLimiter, async (request, response, next) => {
    try {
      const input = loginSchema.parse(request.body);
      const result = await login(services.pool, services.config, request, response, input.email, input.password);
      if (!result) {
        response.status(401).json({ error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect", requestId: request.id } });
        return;
      }
      response.status(200).json(result);
    } catch (error) { next(error); }
  });

  router.post("/refresh", loginLimiter, async (request, response, next) => {
    try {
      const result = await rotateRefreshSession(services.pool, services.config, request, response);
      if (!result) {
        clearRefreshCookie(response, services.config);
        response.status(401).json({ error: { code: "INVALID_REFRESH_TOKEN", message: "Session expired; sign in again", requestId: request.id } });
        return;
      }
      response.json(result);
    } catch (error) { next(error); }
  });

  router.post("/logout", auth, async (request, response, next) => {
    try {
      const context = getAuth(response);
      await revokeRefreshSession(services.pool, services.config, request, context.user.id);
      clearRefreshCookie(response, services.config);
      await writeAudit(services.pool, context, "auth.logout", "session", context.sessionId, "success", request.id);
      response.status(204).end();
    } catch (error) { next(error); }
  });

  router.get("/me", auth, (request, response) => {
    const context = getAuth(response);
    response.json({ user: { id: context.user.id, email: context.user.email, fullName: context.user.fullName, role: context.user.role, hospitalId: context.user.hospitalId, departmentId: context.user.departmentId } });
  });

  router.post("/change-password", auth, async (request, response, next) => {
    try {
      const input = passwordSchema.parse(request.body);
      const { verifyPassword, hashPassword } = await import("./service.js");
      const context = getAuth(response);
      const table = services.config.role === "cloud" ? "platform_users" : "users";
      const row = await services.pool.query(`SELECT password_hash FROM ${table} WHERE id=$1 AND status='active'`, [context.user.id]);
      if (!row.rows[0] || !(await verifyPassword(input.currentPassword, row.rows[0].password_hash))) {
        response.status(400).json({ error: { code: "CURRENT_PASSWORD_INVALID", message: "Current password is incorrect", requestId: request.id } });
        return;
      }
      const client = await services.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`UPDATE ${table} SET password_hash=$1, token_version=token_version+1, updated_at=now() WHERE id=$2`, [await hashPassword(input.newPassword), context.user.id]);
        await client.query("UPDATE refresh_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [context.user.id]);
        await writeAudit(client, context, "auth.password_changed", "user", context.user.id, "success", request.id);
        await client.query("COMMIT");
      } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
      clearRefreshCookie(response, services.config);
      response.status(204).end();
    } catch (error) { next(error); }
  });

  return router;
}
