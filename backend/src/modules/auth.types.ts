export type AuthenticatedEmployee = {
  employeeId: string;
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
  terminatedAt: Date | null;
  sessionId: string;
  sessionExpiresAt: Date;
  roles: string[];
  permissions: string[];
  permissionSources: Array<{ permission: string; sources: string[] }>;
};
