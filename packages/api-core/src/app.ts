import { randomUUID } from "node:crypto";
import cors from "cors";
import cookieParser from "cookie-parser";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import pino from "pino";
import { pinoHttp } from "pino-http";
import { Pool } from "pg";
import { apiHealthResponseSchema } from "@edgecare/validation";
import type { ApiHealthResponse } from "@edgecare/shared-types";
import type { ServiceConfig } from "./config.js";
import { createAuthRouter } from "./auth/index.js";
import { createCloudAdminRouter, createEdgeAdminRouter } from "./admin/index.js";
import { createPatientRouter } from "./patients/routes.js";
import { createAppointmentRouter } from "./appointments/routes.js";
import { EdgeSyncWorker } from "./sync/worker.js";
import { createCloudSyncRouter, createEdgeSyncRouter } from "./sync/routes.js";
import { createHospitalFlowRouter } from "./hospitalflow/routes.js";
import { createCloudAnalyticsRouter, createCloudNotificationsRouter } from "./analytics/routes.js";

export interface ApiInstance {
  app: express.Express;
  pool: Pool;
  syncWorker?: EdgeSyncWorker;
}

export function createApi(config: ServiceConfig): ApiInstance {
  const logger = pino({ level: config.nodeEnv === "production" ? "info" : "debug" });
  const pool = new Pool({
    host: config.database.host,
    port: config.database.port,
    database: config.database.name,
    user: config.database.user,
    password: config.database.password,
    max: 10,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 30000
  });
  const app = express();
  app.set("trust proxy", "loopback");
  const allowedOrigins = new Set(config.corsOrigins);

  app.disable("x-powered-by");
  app.use(pinoHttp({
    logger,
    genReqId: () => randomUUID(),
    serializers: {
      req(request) {
        return {
          method: request.method,
          url: request.url?.split("?")[0]
        };
      },
      res(response) {
        return { statusCode: response.statusCode };
      }
    }
  }));
  app.use(helmet());
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error("Origin is not allowed by CORS"));
    },
    credentials: true
  }));
  app.use(cookieParser());
  app.use(express.json({ limit: "8mb" }));

  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok", service: config.serviceName });
  });

  app.get("/api/v1/health", async (_request, response) => {
    let databaseStatus: ApiHealthResponse["dependencies"]["database"]["status"] = "connected";
    try {
      await pool.query("SELECT 1");
    } catch {
      databaseStatus = "disconnected";
    }

    const result: ApiHealthResponse = {
      status: databaseStatus === "connected" ? "ok" : "degraded",
      service: config.serviceName,
      role: config.role,
      ...(config.hospitalId && { hospitalId: config.hospitalId }),
      ...(config.hospitalName && { hospitalName: config.hospitalName }),
      checkedAt: new Date().toISOString(),
      dependencies: {
        database: {
          status: databaseStatus,
          checkedAt: new Date().toISOString()
        }
      }
    };

    const validated = apiHealthResponseSchema.parse(result);
    response.status(validated.status === "ok" ? 200 : 503).json(validated);
  });

  const syncWorker = config.role === "edge" ? new EdgeSyncWorker(pool, config, logger) : undefined;
  app.use("/api/v1/auth", createAuthRouter({ pool, config }));
  app.use(config.role === "cloud" ? "/api/v1" : "/api/v1/admin", config.role === "cloud" ? createCloudAdminRouter(pool, config) : createEdgeAdminRouter(pool, config));
  app.use(config.role === "edge" ? "/api/v1/patients" : "/__disabled_patient_routes", config.role === "edge" ? createPatientRouter(pool, config) : (_request, _response, next) => next());
  app.use(config.role === "edge" ? "/api/v1" : "/__disabled_appointment_routes", config.role === "edge" ? createAppointmentRouter(pool, config) : (_request, _response, next) => next());
  if (config.role === "edge" && syncWorker) {
    app.use("/api/v1/edge", createEdgeSyncRouter(pool, config, syncWorker));
    app.use("/api/v1/hospitalflow", createHospitalFlowRouter(pool, config));
  } else {
    const syncLimiter = rateLimit({ windowMs: 60_000, max: 300, standardHeaders: true, legacyHeaders: false });
    const analyticsLimiter = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false });
    app.use("/api/v1/sync", syncLimiter, createCloudSyncRouter(pool, config));
    app.use("/api/v1/analytics", analyticsLimiter, createCloudAnalyticsRouter(pool, config));
    app.use("/api/v1/notifications", analyticsLimiter, createCloudNotificationsRouter(pool, config));
  }

  app.use((_request, response) => {
    response.status(404).json({
      error: {
        code: "NOT_FOUND",
        message: "Route not found"
      }
    });
  });

  const errorHandler: ErrorRequestHandler = (error, request, response, _next) => {
    request.log?.error({ err: error }, "Request failed");
    if (response.headersSent) return;
    const isCorsError = error instanceof Error && error.message === "Origin is not allowed by CORS";
    const isValidationError = error && typeof error === "object" && "issues" in error;
    const pgError = error as { code?: string };
    const isUniqueError = pgError?.code === "23505";
    const isInvalidInput = pgError?.code === "22P02";
    const isForeignKeyError = pgError?.code === "23503";
    const isCheckViolation = pgError?.code === "23514";
    const status = isCorsError
      ? 403
      : isValidationError || isInvalidInput || isForeignKeyError || isCheckViolation
        ? 400
        : isUniqueError
          ? 409
          : 500;
    const code = isCorsError
      ? "CORS_ORIGIN_DENIED"
      : isValidationError
        ? "VALIDATION_ERROR"
        : isInvalidInput
          ? "INVALID_INPUT"
          : isForeignKeyError
            ? "INVALID_REFERENCE"
            : isCheckViolation
              ? "CONSTRAINT_VIOLATION"
              : isUniqueError
                ? "DUPLICATE_RESOURCE"
                : "INTERNAL_ERROR";
    const message = isCorsError
      ? "Request origin is not allowed"
      : isValidationError
        ? "Request validation failed"
        : isInvalidInput
          ? "Invalid identifier or parameter format"
          : isForeignKeyError
            ? "Referenced record does not exist in this hospital"
            : isCheckViolation
              ? "Request violates a database constraint"
              : isUniqueError
                ? "A record with these unique fields already exists"
                : "An unexpected error occurred";
    response.status(status).json({
      error: {
        code,
        message,
        requestId: request.id
      }
    });
  };
  app.use(errorHandler);

  return { app, pool, ...(syncWorker && { syncWorker }) };
}

export async function startApi(config: ServiceConfig): Promise<void> {
  const { app, pool, syncWorker } = createApi(config);
  syncWorker?.start();
  const server = app.listen(config.port, "0.0.0.0", () => {
    console.info(`${config.serviceName} listening on port ${config.port}`);
  });
  let shuttingDown = false;

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`${config.serviceName} received ${signal}; shutting down`);
    syncWorker?.stop();
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}
