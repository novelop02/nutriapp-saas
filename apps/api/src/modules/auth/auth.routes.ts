import { Router } from "express";
import {
  confirmEmailSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from "@nutriapp/shared";
import { requireAuth } from "../../middleware/require-auth.js";
import { validate } from "../../middleware/validate.js";
import type { AccountHandlers } from "./account.controller.js";
import type { AuthLimiters } from "./auth.limits.js";
import { login, logout, logoutAll, refresh } from "./auth.controller.js";

export function createAuthRouter(limiters: AuthLimiters, account: AccountHandlers): Router {
  const router = Router();

  router.post("/register", limiters.registerByIp, validate(registerSchema), account.register);
  router.post("/login", limiters.loginByIp, validate(loginSchema), limiters.loginByEmail, login);
  router.post("/refresh", limiters.refreshByIp, refresh);
  router.post("/logout", logout);
  router.post("/logout-all", requireAuth, logoutAll);

  router.post("/verify-email/request", requireAuth, account.requestVerification);
  router.post("/verify-email/confirm", validate(confirmEmailSchema), account.confirmEmail);
  router.post("/password/forgot", validate(forgotPasswordSchema), account.forgotPassword);
  router.post("/password/reset", validate(resetPasswordSchema), account.resetPassword);

  return router;
}
