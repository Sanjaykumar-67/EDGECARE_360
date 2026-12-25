import type { Request, Response, NextFunction } from "express";
import type { Pool } from "pg";
import type { ServiceConfig } from "../config.js";

export type HospitalRole = "hospital_admin" | "doctor" | "nurse" | "receptionist" | "patient";
export type CloudRole = "super_admin";
export type AuthRole = HospitalRole | CloudRole;

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: AuthRole;
  status: "active" | "inactive";
  hospitalId?: string;
  departmentId?: string | null;
  tokenVersion: number;
}

export interface AuthContext {
  user: AuthUser;
  sessionId: string;
}

export interface AuthServices {
  pool: Pool;
  config: ServiceConfig;
}

export type AuthHandler = (request: Request, response: Response, next: NextFunction) => void | Promise<void>;

export const hospitalRoles: HospitalRole[] = ["hospital_admin", "doctor", "nurse", "receptionist", "patient"];
