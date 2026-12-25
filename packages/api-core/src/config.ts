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
  AUTH_COOKIE_SECURE: z.enum(["true", "false"]).optional()
});

const edgeEnvSchema = z.object({
  HOSPITAL_ID: z.string().uuid(),
  HOSPITAL_NAME: z.string().min(1),
  EDGE_NODE_ID: z.string().uuid()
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
  hospitalId?: string;
  hospitalName?: string;
  edgeNodeId?: string;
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
    ...(edge && {
      hospitalId: edge.HOSPITAL_ID,
      hospitalName: edge.HOSPITAL_NAME,
      edgeNodeId: edge.EDGE_NODE_ID
    })
  };
}
