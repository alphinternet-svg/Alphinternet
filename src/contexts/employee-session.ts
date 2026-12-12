import { createContext, useContext } from "react";
import type { EmployeeIdentity } from "@/services/employee-auth-api";

export const EmployeeSessionContext = createContext<EmployeeIdentity | null>(null);

export function useEmployeeSession(): EmployeeIdentity {
  const employee = useContext(EmployeeSessionContext);
  if (!employee) {
    throw new Error("Employee session is unavailable outside the authenticated admin shell.");
  }
  return employee;
}
