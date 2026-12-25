export type ServiceRole = "cloud" | "edge";

export type DependencyStatus = "connected" | "disconnected" | "not_applicable";

export interface HealthDependency {
  status: DependencyStatus;
  checkedAt: string;
}

export interface ApiHealthResponse {
  status: "ok" | "degraded";
  service: string;
  role: ServiceRole;
  hospitalId?: string;
  hospitalName?: string;
  checkedAt: string;
  dependencies: {
    database: HealthDependency;
  };
}

export interface InfrastructureTarget {
  id: string;
  label: string;
  kind: "cloud" | "edge";
  hospitalName?: string;
  baseUrl: string;
}
