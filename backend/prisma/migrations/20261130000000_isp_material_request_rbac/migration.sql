INSERT INTO "Permission" (
  "id", "name", "module", "action", "description", "active", "created_at", "updated_at"
)
VALUES
  (gen_random_uuid(), 'inventory.create', 'inventory', 'create', 'API permission inventory.create.', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'employees.manage', 'employees', 'manage', 'API permission employees.manage.', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'hr.status.manage', 'hr', 'status', 'API permission hr.status.manage.', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO UPDATE SET
  "module" = EXCLUDED."module",
  "action" = EXCLUDED."action",
  "active" = true,
  "deleted_at" = NULL,
  "updated_at" = CURRENT_TIMESTAMP;

INSERT INTO "RolePermission" ("role_id", "permission_id", "created_at")
SELECT r."id", p."id", CURRENT_TIMESTAMP
FROM "Role" AS r
JOIN (VALUES
  ('SUPPORT_ENGINEER', 'inventory.create'),
  ('CORE_ENGINEER', 'inventory.create'),
  ('POP_MANAGER', 'inventory.create'),
  ('FIELD_TECHNICIAN', 'inventory.create'),
  ('NOC_ENGINEER', 'inventory.create'),
  ('INVENTORY_MANAGER', 'inventory.create'),
  ('ADMIN', 'inventory.create'),
  ('SYSTEM_ADMIN', 'inventory.create'),
  ('ADMIN', 'employees.manage'),
  ('ADMIN', 'hr.status.manage'),
  ('SYSTEM_ADMIN', 'employees.manage'),
  ('SYSTEM_ADMIN', 'hr.status.manage')
) AS expected(role_code, permission_name) ON expected.role_code = r."code"
JOIN "Permission" AS p ON p."name" = expected.permission_name
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
