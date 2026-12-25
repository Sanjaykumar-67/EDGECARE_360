import { z } from "zod";
import type { ApiHealthResponse } from "@edgecare/shared-types";

export const apiHealthResponseSchema: z.ZodType<ApiHealthResponse> = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.string().min(1),
  role: z.enum(["cloud", "edge"]),
  hospitalId: z.string().optional(),
  hospitalName: z.string().optional(),
  checkedAt: z.string().datetime(),
  dependencies: z.object({
    database: z.object({
      status: z.enum(["connected", "disconnected", "not_applicable"]),
      checkedAt: z.string().datetime()
    })
  })
});
