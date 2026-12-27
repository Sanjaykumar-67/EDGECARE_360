import { z } from "zod";
import type { ServiceRole } from "@edgecare/shared-types";

const commonEnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(9000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PGHOST: z.string().min(1),
  PGPORT: z.coerce.number().int().min(1).max(65535).default(5432),
  PGDATABASE: z.string().min(1),
  PGUSER: z.string().min(1),
  PGPASSWORD: z.string().min(1),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  AUTH_JWT_SECRET: z.string().min(32),
  AUTH_COOKIE_SECURE: z.enum(["true", "false"]).optional(),
  EDGE_SYNC_KEY: z.string().min(16).optional(),
  EDGE_ENDPOINTS_JSON: z.string().optional()
});

const edgeEnvSchema = z.object({
  HOSPITAL_ID: z.string().uuid(),
  HOSPITAL_NAME: z.string().min(1),
  HOSPITAL_TIMEZONE: z.string().min(1).default("UTC"),
  EDGE_NODE_ID: z.string().uuid(),
  CLOUD_API_URL: z.string().url().optional(),
  EDGE_SYNC_INTERVAL_MS: z.coerce.number().int().min(1000).max(300_000).default(10_000)
});

export interface ServiceConfig {
  role: ServiceRole;
  serviceName: string;
  port: number;
  nodeEnv: "development" | "test" | "production";
  database: {
    host: string;
    port: number;
    name: string;
    user: string;
    password: string;
  };
  corsOrigins: string[];
  authJwtSecret: string;
  secureCookies: boolean;
  edgeSyncKey?: string;
  edgeEndpoints?: Record<string, string>;
  hospitalId?: string;
  hospitalName?: string;
  hospitalTimezone?: string;
  edgeNodeId?: string;
  cloudApiUrl?: string;
  edgeSyncIntervalMs?: number;
}

export function parseServiceConfig(
  role: ServiceRole,
  serviceName: string,
  env: NodeJS.ProcessEnv = process.env
): ServiceConfig {
  const common = commonEnvSchema.parse(env);
  const edge = role === "edge" ? edgeEnvSchema.parse(env) : undefined;

  return {
    role,
    serviceName,
    port: common.PORT,
    nodeEnv: common.NODE_ENV,
    database: {
      host: common.PGHOST,
      port: common.PGPORT,
      name: common.PGDATABASE,
      user: common.PGUSER,
      password: common.PGPASSWORD
    },
    corsOrigins: common.CORS_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean),
    authJwtSecret: common.AUTH_JWT_SECRET,
    secureCookies: common.AUTH_COOKIE_SECURE === "true" || common.NODE_ENV === "production",
    ...(common.EDGE_SYNC_KEY && { edgeSyncKey: common.EDGE_SYNC_KEY }),
    ...(common.EDGE_ENDPOINTS_JSON && { edgeEndpoints: JSON.parse(common.EDGE_ENDPOINTS_JSON) as Record<string, string> }),
    ...(edge && {
      hospitalId: edge.HOSPITAL_ID,
      hospitalName: edge.HOSPITAL_NAME,
      hospitalTimezone: edge.HOSPITAL_TIMEZONE,
      edgeNodeId: edge.EDGE_NODE_ID,
      ...(edge.CLOUD_API_URL && { cloudApiUrl: edge.CLOUD_API_URL.replace(/\/+$/, "") }),
      edgeSyncIntervalMs: edge.EDGE_SYNC_INTERVAL_MS
    })
  };
}
