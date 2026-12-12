import { EmployeeRepositoryError } from "./employee.types.js";

export type EmployeeManagerIdentity = {
  employeeId: string;
  departmentId: string | null;
  teamId: string | null;
};

export type ManagedEmployeeScope = {
  departmentId: string | null;
  departmentManagerId: string | null;
  teamId: string | null;
  teamManagerId: string | null;
  teamDepartmentId: string | null;
};

export function employeeScopeIsManagedBy(
  manager: EmployeeManagerIdentity,
  scope: ManagedEmployeeScope,
): boolean {
  const departmentScopeMatches =
    manager.departmentId !== null &&
    manager.departmentId === scope.departmentId &&
    scope.departmentManagerId === manager.employeeId &&
    (scope.teamId === null || scope.teamDepartmentId === scope.departmentId);
  const teamScopeMatches =
    manager.teamId !== null &&
    manager.teamId === scope.teamId &&
    scope.teamManagerId === manager.employeeId;

  return departmentScopeMatches || teamScopeMatches;
}

export function assertEmployeeDestinationManagedBy(
  manager: EmployeeManagerIdentity,
  scope: ManagedEmployeeScope,
): void {
  if (!employeeScopeIsManagedBy(manager, scope)) {
    throw new EmployeeRepositoryError(
      "employee_destination_scope_forbidden",
      403,
      "The destination department or team is outside the acting manager's scope.",
    );
  }
}
