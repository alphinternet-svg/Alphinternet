import type { AuthenticatedEmployee } from "../modules/auth.types.js";
import type { AuthenticatedCustomer } from "../modules/customer-auth-session.js";

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedEmployee;
      customerAuth?: AuthenticatedCustomer;
      rawBody?: Buffer;
    }
  }
}

export {};
