import type { Request, Response } from "express";
import {
  authUserSchema,
  type ConfirmEmailInput,
  type ForgotPasswordInput,
  type RegisterInput,
  type ResetPasswordInput,
} from "@nutriapp/shared";
import { AppError } from "../../errors.js";
import { clearAuthCookies } from "../../lib/cookies.js";
import { frontendLink } from "../../lib/links.js";
import type { MailMessage, Mailer } from "../../lib/mailer.js";
import { SecurityEvent } from "../../lib/security-events.js";
import { resetPasswordEmail, verifyEmailEmail } from "../../mail/templates.js";
import { actorFrom } from "../../policies/actor.js";
import {
  confirmEmail,
  InvalidTokenError,
  RESET_PASSWORD_TTL_MINUTES,
  resetPassword,
  startEmailVerification,
  startPasswordReset,
  VERIFY_EMAIL_TTL_HOURS,
} from "./account.service.js";
import { startSession } from "./auth.controller.js";
import { registerNutritionist } from "./auth.service.js";

export function createAccountHandlers(deps: { mailer: Mailer }) {
  // The response must not wait for (or reveal anything about) the delivery
  function deliverInBackground(req: Request, message: MailMessage, event: string) {
    void deps.mailer.send(message).catch((err: unknown) => {
      req.log.error({ err, event }, "Email could not be sent");
    });
  }

  function sendVerification(req: Request, pending: { email: string; token: string }) {
    deliverInBackground(
      req,
      verifyEmailEmail({
        to: pending.email,
        link: frontendLink("/verify-email", pending.token),
        expiresInHours: VERIFY_EMAIL_TTL_HOURS,
      }),
      "verification_mail_failed",
    );
  }

  function logInvalidToken(req: Request, err: unknown) {
    if (err instanceof InvalidTokenError) {
      req.log.warn(
        { event: SecurityEvent.AccountTokenInvalid, reason: err.reason },
        "Invalid account link used",
      );
    }
  }

  return {
    async register(req: Request, res: Response) {
      const input: RegisterInput = req.body;
      const user = await registerNutritionist(input);
      await startSession(req, res, user);

      const pending = await startEmailVerification(user.id);
      if (pending) sendVerification(req, pending);

      res.status(201).json({ user: authUserSchema.parse(user) });
    },

    async requestVerification(req: Request, res: Response) {
      const actor = actorFrom(req);
      const pending = await startEmailVerification(actor.userId);
      if (!pending)
        throw new AppError(409, "email_already_verified", "Your email is already verified");

      sendVerification(req, pending);
      res.status(202).json({ status: "sent" });
    },

    async confirmEmail(req: Request, res: Response) {
      const { token }: ConfirmEmailInput = req.body;
      try {
        await confirmEmail(token);
        res.status(204).end();
      } catch (err) {
        logInvalidToken(req, err);
        throw err;
      }
    },

    async forgotPassword(req: Request, res: Response) {
      const { email }: ForgotPasswordInput = req.body;
      const pending = await startPasswordReset(email);
      if (pending) {
        deliverInBackground(
          req,
          resetPasswordEmail({
            to: pending.email,
            link: frontendLink("/reset-password", pending.token),
            expiresInMinutes: RESET_PASSWORD_TTL_MINUTES,
          }),
          "reset_mail_failed",
        );
      }
      // Identical answer whether or not the email has an account
      res.status(202).json({ status: "If that email has an account, we sent instructions" });
    },

    async resetPassword(req: Request, res: Response) {
      const { token, password }: ResetPasswordInput = req.body;
      try {
        const { userId } = await resetPassword(token, password);
        req.log.info({ event: SecurityEvent.PasswordReset, userId }, "Password reset");
        clearAuthCookies(res); // sessions were revoked: the browser must log in again
        res.status(204).end();
      } catch (err) {
        logInvalidToken(req, err);
        throw err;
      }
    },
  };
}

export type AccountHandlers = ReturnType<typeof createAccountHandlers>;
