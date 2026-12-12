import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import morgan from "morgan";

import { env } from "./config/env.js";
import { isTrustedProxy, networkAccess } from "./security/network-policy.js";
import { backendModules, registerModules } from "./modules/index.js";

const app = express();

app.set("trust proxy", (address: string) => isTrustedProxy(address));
app.use(
  cors({
    origin: (origin, callback) =>
      callback(null, !origin || env.AUTH_ALLOWED_ORIGINS.includes(origin)),
    credentials: true,
    exposedHeaders: ["Content-Disposition"],
  }),
);
app.use(helmet());
app.use(
  express.json({
    verify: (request, _response, buffer) => {
      (request as Request).rawBody = Buffer.from(buffer);
    },
  }),
);
app.use(
  express.urlencoded({
    extended: true,
    verify: (request, _response, buffer) => {
      (request as Request).rawBody = Buffer.from(buffer);
    },
  }),
);
app.use(morgan("dev"));

registerModules(app);

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    check: "process_liveness",
    service: "alphinternet-backend",
    environment: process.env.NODE_ENV ?? "development",
    message: "The API process is running; downstream dependencies are not checked.",
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/v1", (_req: Request, res: Response) => {
  res.json({
    name: "ALPHINTERNET API",
    version: "v1",
    status: "live",
    modules: Object.keys(backendModules),
    message: "ALPHINTERNET API v1 is active.",
  });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({
    error: "internal_server_error",
    message: "An unexpected server error occurred.",
  });
});

export { app };
