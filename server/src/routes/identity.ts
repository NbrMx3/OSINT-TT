import { Router } from "express";
import express from "express";
import { z } from "zod";
import { AppError } from "../utils/appError";
import { authorizePermissions, requireAuth } from "../middleware/auth";
import { PERMISSIONS } from "../config/permissions";
import {
  beginSso,
  disableScim,
  listProviders,
  loginProviders,
  oidcCallback,
  removeProvider,
  rotateScimToken,
  samlCallback,
  samlMetadata,
  scimCreateUser,
  scimDeleteUser,
  scimGetUser,
  scimListUsers,
  scimPatchUser,
  scimStatus,
  upsertProvider,
} from "../controllers/identityController";

const router = Router();
const manageUsers = [requireAuth, authorizePermissions(PERMISSIONS.MANAGE_USERS)];

router.get("/sso/callback", oidcCallback);
router.get("/sso/:tenantSlug", loginProviders);
router.get("/sso/:tenantSlug/:providerKey/start", beginSso);
router.post("/sso/saml/:providerId/callback", express.urlencoded({ extended: false, limit: "100kb" }), samlCallback);
router.get("/saml/provider/:providerId/metadata", samlMetadata);

router.get("/providers", ...manageUsers, listProviders);
router.put("/providers", ...manageUsers, upsertProvider);
router.delete("/providers/:providerKey", ...manageUsers, removeProvider);
router.get("/scim", ...manageUsers, scimStatus);
router.post("/scim/rotate", ...manageUsers, rotateScimToken);
router.delete("/scim", ...manageUsers, disableScim);

router.get("/scim/v2/Users", scimListUsers);
router.post("/scim/v2/Users", scimCreateUser);
router.get("/scim/v2/Users/:userId", scimGetUser);
router.patch("/scim/v2/Users/:userId", scimPatchUser);
router.delete("/scim/v2/Users/:userId", scimDeleteUser);
router.use("/scim/v2", (error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
  if (error instanceof AppError) {
    response.type("application/scim+json").status(error.statusCode).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: error.message,
      status: String(error.statusCode),
      ...(error.code === "SCIM_FILTER_INVALID" ? { scimType: "invalidFilter" } : {}),
    });
    return;
  }
  if (error instanceof z.ZodError) {
    response.type("application/scim+json").status(400).json({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      detail: "SCIM request is invalid",
      status: "400",
      scimType: "invalidValue",
    });
    return;
  }
  next(error);
});

export default router;
