export { createAuthRouter } from "./routes.js";
export { getAuth, requireAuth, requireRoles } from "./middleware.js";
export { hashPassword, verifyPassword } from "./service.js";
export { writeAudit } from "./audit.js";
export type { AuthContext, AuthRole, AuthUser, HospitalRole } from "./types.js";
