import { Router } from "express";
import { timeline } from "../controllers/timelineController";
import { authorizePermissions, requireAuth } from "../middleware/auth";
import { PERMISSIONS } from "../config/permissions";

const router = Router();
router.get("/", requireAuth, authorizePermissions(PERMISSIONS.VIEW_WORKSPACE), timeline);
export default router;
