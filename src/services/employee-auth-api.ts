import { BackendApiError, backendRequest } from "@/services/backend-api";

export type EmployeeIdentity = {
  id: string;
  businessId: string;
  fullName: string;
  email: string | null;
  departmentId: string | null;
  teamId: string | null;
  accessState: string | null;
  panelAccessRevoked: boolean;
  vpnAccessRevoked: boolean;
  externalAccessAllowed: boolean;
  vpnRequired: boolean;
  terminatedAt: string | null;
  roles: string[];
  permissions: string[];
  permissionSources: Array<{ permission: string; sources: string[] }>;
};

type EmployeeAuthResponse = {
  data: {
    employee: EmployeeIdentity;
    expiresAt: string;
  };
};

export class EmployeeAuthError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "EmployeeAuthError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await backendRequest<T>(`/auth${path}`, init);
  } catch (error) {
    if (error instanceof BackendApiError) {
      throw new EmployeeAuthError(error.message, error.status);
    }
    throw error;
  }
}

export const employeeAuthApi = {
  login: (identifier: string, password: string) =>
    request<EmployeeAuthResponse>("/login", {
      method: "POST",
      body: JSON.stringify({ identifier, password }),
    }),
  current: () => request<EmployeeAuthResponse>("/me"),
  logout: () => request<{ data: { loggedOut: boolean } }>("/logout", { method: "POST" }),
};
