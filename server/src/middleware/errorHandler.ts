import type { ErrorRequestHandler, RequestHandler } from "express";
import { AppError } from "../utils/appError";
import { captureException, logger } from "../services/observabilityService";

export const notFound: RequestHandler = (_request, response) => {
  response.status(404).json({ status: "error", message: "Route not found" });
};

export const errorHandler: ErrorRequestHandler = (error, request, response, _next) => {
  if (error instanceof AppError) {
    const fields = { err: error, statusCode: error.statusCode, code: error.code };
    if (error.statusCode >= 500) {
      logger.error(fields, "Request failed");
      captureException(error, request);
    } else {
      logger.warn(fields, "Request failed");
    }
    response.status(error.statusCode).json({ status: "error", code: error.code, message: error.message });
    return;
  }
  if (error instanceof SyntaxError && "body" in error) {
    logger.warn({ err: error, statusCode: 400, code: "INVALID_JSON" }, "Request body was invalid JSON");
    response.status(400).json({ status: "error", code: "INVALID_JSON", message: "Request body must contain valid JSON" });
    return;
  }
  logger.error({ err: error, statusCode: 500 }, "Unhandled request error");
  captureException(error, request);
  response.status(500).json({ status: "error", code: "INTERNAL_ERROR", message: "Internal server error" });
};
