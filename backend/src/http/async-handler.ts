import type { Request, RequestHandler, Response } from "express";

type AsyncRouteHandler = (request: Request, response: Response) => Promise<unknown>;

export function asyncHandler(handler: AsyncRouteHandler): RequestHandler {
  return (request, response, next) => {
    void Promise.resolve()
      .then(() => handler(request, response))
      .catch(next);
  };
}
