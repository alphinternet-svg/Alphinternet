import { EmployeeStatus } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { MockEmployeeRepository } from "./employee.mock-repository.js";
import { PrismaEmployeeRepository } from "./employee.prisma-repository.js";
import { EmployeeService, EmployeeServiceError } from "./employee.service.js";
import type {
  DelegationInput,
  EmployeeCreateInput,
  EmployeeListQuery,
  EmployeePermissionInput,
  EmployeeRoleInput,
  EmployeeUpdateInput,
  OrganizationItemInput,
  PermissionInput,
  PromotionInput,
  RoleInput,
  TransferInput,
} from "./employee.types.js";

const router = Router();
const repository =
  env.EMPLOYEE_DATA_SOURCE === "mock"
    ? new MockEmployeeRepository()
    : new PrismaEmployeeRepository();
const service = new EmployeeService(repository);
const statuses = Object.values(EmployeeStatus) as [EmployeeStatus, ...EmployeeStatus[]];
const text = z.string().trim().min(1);
const optionalId = z.string().trim().min(1).max(100).optional().nullable();

const idParams = z.object({ id: text.max(100) });
const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(200).optional(),
  departmentId: z.string().trim().max(100).optional(),
  teamId: z.string().trim().max(100).optional(),
  designationId: z.string().trim().max(100).optional(),
  levelId: z.string().trim().max(100).optional(),
  status: z.enum(statuses).optional(),
  roleId: z.string().trim().max(100).optional(),
  active: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),
  sortBy: z.enum(["createdAt", "updatedAt", "full_name", "business_id"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

const createEmployeeSchema = z.object({
  businessId: text.max(100),
  fullName: text.max(200),
  email: z.string().email().optional().nullable(),
  mobile: z.string().trim().min(7).max(40).optional().nullable(),
  departmentId: optionalId,
  teamId: optionalId,
  designationId: optionalId,
  levelId: optionalId,
  status: z.enum(statuses).default("NEW"),
  joinedAt: z.coerce.date().optional().nullable(),
  photoUrl: z.string().url().optional().nullable(),
  externalAccessAllowed: z.boolean().default(false),
  vpnRequired: z.boolean().default(true),
  roleIds: z.array(text.max(100)).max(50).default([]),
  actorId: optionalId,
  reason: z.string().trim().max(2000).optional().nullable(),
});

const updateEmployeeSchema = createEmployeeSchema
  .omit({
    businessId: true,
    roleIds: true,
    status: true,
    departmentId: true,
    teamId: true,
    designationId: true,
    levelId: true,
    externalAccessAllowed: true,
    vpnRequired: true,
  })
  .partial()
  .strict();

const actionSchema = z.object({
  actorId: optionalId,
  reason: z.string().trim().max(2000).optional().nullable(),
});

const organizationSchema = z.object({
  name: text.max(200),
  code: z.string().trim().max(100).optional().nullable(),
  description: z.string().trim().max(2000).optional().nullable(),
  active: z.boolean().optional(),
  departmentId: optionalId,
  managerId: optionalId,
  rank: z.number().int().min(0).optional(),
  level: z.string().trim().max(100).optional().nullable(),
  actorId: optionalId,
  reason: z.string().trim().max(2000).optional().nullable(),
});

const roleSchema = z.object({
  name: text.max(150),
  code: text.max(100).regex(/^[A-Za-z0-9_.-]+$/),
  scope: z.string().trim().max(150).optional().nullable(),
  description: z.string().trim().max(2000).optional().nullable(),
  active: z.boolean().optional(),
  actorId: optionalId,
  reason: z.string().trim().max(2000).optional().nullable(),
});

const permissionSchema = z.object({
  name: text.max(150).regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/),
  module: text.max(100),
  action: text.max(100),
  description: z.string().trim().max(2000).optional().nullable(),
  active: z.boolean().optional(),
  actorId: optionalId,
  reason: z.string().trim().max(2000).optional().nullable(),
});

const mappingSchema = z.object({
  roleIds: z.array(text.max(100)).min(1).max(50),
  actorId: optionalId,
  reason: z.string().trim().max(2000).optional().nullable(),
});
const permissionMappingSchema = z.object({
  permissionIds: z.array(text.max(100)).min(1).max(100),
  actorId: optionalId,
  reason: z.string().trim().max(2000).optional().nullable(),
});

const promotionSchema = z.object({
  designationId: optionalId,
  levelId: optionalId,
  teamId: optionalId,
  departmentId: optionalId,
  roleIds: z.array(text.max(100)).max(50).optional(),
  effectiveAt: z.coerce.date(),
  approvedById: optionalId,
  actorId: optionalId,
  reason: text.max(2000),
});
const transferSchema = z.object({
  departmentId: text.max(100),
  teamId: text.max(100),
  designationId: optionalId,
  effectiveAt: z.coerce.date(),
  approvedById: optionalId,
  actorId: optionalId,
  reason: text.max(2000),
});
const delegationSchema = z.object({
  employeeId: text.max(100),
  permissionId: text.max(100),
  departmentId: optionalId,
  teamId: optionalId,
  expiresAt: z.coerce.date().optional().nullable(),
  actorId: optionalId,
  reason: z.string().trim().max(2000).optional().nullable(),
});

function parse<TInput, TOutput>(
  schema: z.ZodType<TOutput, TInput>,
  value: unknown,
): TOutput {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new EmployeeServiceError(
      "invalid_request",
      result.error.issues.map((issue) => issue.message).join("; "),
      400,
    );
  }
  return result.data;
}

function identifier(request: Request) {
  return parse(idParams, request.params).id;
}

function route(handler: (request: Request) => Promise<unknown>, successStatus = 200) {
  return async (request: Request, response: Response, next: NextFunction) => {
    try {
      response.status(successStatus).json({ data: await handler(request) });
    } catch (error) {
      next(error);
    }
  };
}

router.get("/", async (request, response, next) => {
  try {
    const query: EmployeeListQuery = parse(listSchema, request.query);
    response.json(await service.list(query));
  } catch (error) {
    next(error);
  }
});

for (const kind of ["departments", "teams", "designations", "levels"] as const) {
  router.get(
    `/${kind}`,
    route((request) =>
      service.organization(kind, request.query.departmentId as string | undefined),
    ),
  );
  router.post(
    `/${kind}`,
    route(
      async (request) => service.saveOrganization(kind, parse(organizationSchema, request.body)),
      201,
    ),
  );
  router.patch(
    `/${kind}/:id`,
    route(async (request) =>
      service.saveOrganization(kind, parse(organizationSchema, request.body), identifier(request)),
    ),
  );
}

router.get(
  "/roles",
  route(() => service.roles()),
);
router.post(
  "/roles",
  route(async (request) => service.saveRole(parse(roleSchema, request.body)), 201),
);
router.get(
  "/roles/:id",
  route((request) => service.role(identifier(request))),
);
router.patch(
  "/roles/:id",
  route((request) => service.saveRole(parse(roleSchema, request.body), identifier(request))),
);
router.get(
  "/permissions",
  route(() => service.permissions()),
);
router.post(
  "/permissions",
  route(
    async (request) => service.savePermission(parse(permissionSchema, request.body), undefined),
    201,
  ),
);
router.patch(
  "/permissions/:id",
  route((request) =>
    service.savePermission(parse(permissionSchema, request.body), identifier(request)),
  ),
);
router.post(
  "/roles/:id/permissions",
  route((request) => {
    const input = parse(permissionMappingSchema, request.body);
    return service.changeRolePermissions(identifier(request), input.permissionIds, true, input);
  }),
);
router.delete(
  "/roles/:id/permissions",
  route((request) => {
    const input = parse(permissionMappingSchema, request.body);
    return service.changeRolePermissions(identifier(request), input.permissionIds, false, input);
  }),
);

router.post(
  "/delegations",
  route((request) => service.delegate(parse(delegationSchema, request.body)), 201),
);
router.delete(
  "/delegations/:id",
  route((request) =>
    service.revokeDelegation(identifier(request), parse(actionSchema, request.body)),
  ),
);

router.post(
  "/:id/roles",
  route((request) =>
    service.changeEmployeeRoles(
      identifier(request),
      parse(mappingSchema, request.body) as EmployeeRoleInput,
      true,
    ),
  ),
);
router.put(
  "/:id/roles",
  route((request) => {
    const input = parse(mappingSchema, request.body) as EmployeeRoleInput;
    return service.replaceEmployeeRoles(identifier(request), input);
  }),
);
router.delete(
  "/:id/roles/:roleId",
  route((request) => {
    const input = parse(actionSchema, request.body);
    const roleId = parse(z.object({ roleId: text.max(100) }), request.params).roleId;
    return service.changeEmployeeRoles(identifier(request), { ...input, roleIds: [roleId] }, false);
  }),
);
router.post(
  "/:id/permissions",
  route((request) =>
    service.changeEmployeePermissions(
      identifier(request),
      parse(permissionMappingSchema, request.body) as EmployeePermissionInput,
      true,
    ),
  ),
);
router.delete(
  "/:id/permissions/:permissionId",
  route((request) => {
    const input = parse(actionSchema, request.body);
    const permissionId = parse(
      z.object({ permissionId: text.max(100) }),
      request.params,
    ).permissionId;
    return service.changeEmployeePermissions(
      identifier(request),
      { ...input, permissionIds: [permissionId] },
      false,
    );
  }),
);
router.get(
  "/:id/permissions/effective",
  route((request) => service.effectivePermissions(identifier(request))),
);
router.post(
  "/:id/promotions",
  route(
    (request) =>
      service.promote(identifier(request), parse(promotionSchema, request.body) as PromotionInput),
    201,
  ),
);
router.post(
  "/:id/transfers",
  route(
    (request) =>
      service.transfer(identifier(request), parse(transferSchema, request.body) as TransferInput),
    201,
  ),
);
router.patch(
  "/:id/activate",
  route((request) =>
    service.setStatus(identifier(request), "ACTIVE", parse(actionSchema, request.body)),
  ),
);
router.patch(
  "/:id/deactivate",
  route((request) =>
    service.setStatus(identifier(request), "INACTIVE", parse(actionSchema, request.body)),
  ),
);
router.patch(
  "/:id/terminate",
  route((request) =>
    service.setStatus(identifier(request), "TERMINATED", parse(actionSchema, request.body)),
  ),
);
router.patch(
  "/:id/status",
  route((request) => {
    const body = parse(actionSchema.extend({ status: z.enum(statuses) }), request.body);
    return service.setStatus(identifier(request), body.status, body);
  }),
);
router.get(
  "/:id",
  route((request) => service.get(identifier(request))),
);
router.post(
  "/",
  route(
    (request) => service.create(parse(createEmployeeSchema, request.body) as EmployeeCreateInput),
    201,
  ),
);
router.patch(
  "/:id",
  route((request) =>
    service.update(
      identifier(request),
      parse(updateEmployeeSchema, request.body) as EmployeeUpdateInput,
    ),
  ),
);

router.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
  if (error instanceof EmployeeServiceError) {
    response.status(error.statusCode).json({ error: error.message, code: error.code });
    return;
  }
  console.error("Employee/RBAC request failed", error);
  response.status(500).json({ error: "Unable to process the employee/RBAC request." });
});

export const employeesRouter = router;
