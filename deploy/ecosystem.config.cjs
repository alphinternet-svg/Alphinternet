const path = require("node:path");

const root = path.resolve(__dirname, "..");
const productionEnv = {
  NODE_ENV: "production",
  REQUIRE_SHARED_REDIS_CACHE: "true",
};

module.exports = {
  apps: [
    {
      name: "alpha-api",
      script: "backend/dist/server.js",
      cwd: root,
      exec_mode: "cluster",
      instances: "max",
      kill_timeout: 10000,
      max_memory_restart: "750M",
      autorestart: true,
      merge_logs: true,
      time: true,
      env: {
        ...productionEnv,
        API_PORT: "4000",
        ENABLE_IN_PROCESS_SCHEDULER: "false",
      },
    },
    {
      name: "alpha-worker",
      script: "backend/dist/worker.js",
      cwd: root,
      exec_mode: "cluster",
      instances: 2,
      kill_timeout: 15000,
      max_memory_restart: "512M",
      autorestart: true,
      merge_logs: true,
      time: true,
      env: {
        ...productionEnv,
        ENABLE_IN_PROCESS_SCHEDULER: "false",
        BILLING_LIFECYCLE_INTERVAL_MS: process.env.BILLING_LIFECYCLE_INTERVAL_MS ?? "60000",
        PROVISIONING_WORKER_INTERVAL_MS: process.env.PROVISIONING_WORKER_INTERVAL_MS ?? "30000",
        OPTICAL_POLL_INTERVAL_MS: process.env.OPTICAL_POLL_INTERVAL_MS ?? "300000",
        TELEMETRY_MODE: process.env.TELEMETRY_MODE,
      },
    },
    {
      name: "alpha-web",
      script: ".output/server/index.mjs",
      cwd: root,
      exec_mode: "cluster",
      instances: 2,
      kill_timeout: 10000,
      max_memory_restart: "512M",
      autorestart: true,
      merge_logs: true,
      time: true,
      env: {
        NODE_ENV: "production",
        NITRO_PORT: "3000",
        NITRO_HOST: "127.0.0.1",
      },
    },
  ],
};
