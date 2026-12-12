import assert from "node:assert/strict";
import test from "node:test";

import type { NextFunction, Request, Response } from "express";

import { asyncHandler } from "../src/http/async-handler.js";

test("async route rejections are forwarded to Express error middleware", async () => {
  const failure = new Error("synthetic database failure");
  let forwarded: unknown;
  const next: NextFunction = (error) => {
    forwarded = error;
  };
  const handler = asyncHandler(async (_request: Request, _response: Response) => {
    throw failure;
  });

  handler({} as Request, {} as Response, next);
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(forwarded, failure);
});
