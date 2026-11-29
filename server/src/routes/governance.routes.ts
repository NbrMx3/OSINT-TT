import { Router } from "express";
import { authorizePermissions, requireAuth } from "../middleware/auth";
import { PERMISSIONS } from "../config/permissions";
import { deleteTenant, holds, placeHold, policy, releaseHold, updatePolicy } from "../controllers/governanceController";

const router = Router();
router.use(requireAuth);
router.get("/policy", authorizePermissions(PERMISSIONS.MANAGE_SYSTEM), policy);
router.patch("/policy", authorizePermissions(PERMISSIONS.MANAGE_SYSTEM), updatePolicy);
router.get("/legal-holds", authorizePermissions(PERMISSIONS.MANAGE_SYSTEM), holds);
router.post("/legal-holds", authorizePermissions(PERMISSIONS.MANAGE_SYSTEM), placeHold);
router.delete("/legal-holds/:id", authorizePermissions(PERMISSIONS.MANAGE_SYSTEM), releaseHold);
router.delete("/tenant", authorizePermissions(PERMISSIONS.MANAGE_SYSTEM), deleteTenant);
export default router;
