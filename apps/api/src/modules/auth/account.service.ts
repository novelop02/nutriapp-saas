import argon2 from "argon2";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import { refreshTokens, userTokens, users } from "../../db/schema.js";
import { AppError } from "../../errors.js";
import { generateSecureToken, hashSecureToken } from "../../lib/secure-token.js";

export const VERIFY_EMAIL_TTL_HOURS = 24;
export const RESET_PASSWORD_TTL_MINUTES = 60;

type UserTokenRow = typeof userTokens.$inferSelect;
type Purpose = UserTokenRow["purpose"];
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type TokenProblem = "not_found" | "used" | "revoked" | "expired";

// Same public answer for every problem; the reason only goes to the log
export class InvalidTokenError extends AppError {
  readonly reason: TokenProblem;

  constructor(reason: TokenProblem) {
    super(400, "invalid_token", "This link is invalid or has expired");
    this.reason = reason;
  }
}

function problemWith(row: UserTokenRow | undefined): TokenProblem | null {
  if (!row) return "not_found";
  if (row.usedAt) return "used";
  if (row.revokedAt) return "revoked";
  if (row.expiresAt <= new Date()) return "expired";
  return null;
}

// The purpose is part of the lookup: a verification token can never reset a password
const byTokenAndPurpose = (token: string, purpose: Purpose) =>
  and(eq(userTokens.tokenHash, hashSecureToken(token)), eq(userTokens.purpose, purpose));

// Keeps an existing verification date; sets it only if it was empty
const markVerified = { emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` };

async function issueUserToken(userId: string, purpose: Purpose, ttlMs: number): Promise<string> {
  const { token, hash } = generateSecureToken();
  await db.transaction(async (tx) => {
    // Only the newest link of each kind works
    await tx
      .update(userTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(userTokens.userId, userId),
          eq(userTokens.purpose, purpose),
          isNull(userTokens.usedAt),
          isNull(userTokens.revokedAt),
        ),
      );
    await tx.insert(userTokens).values({
      userId,
      purpose,
      tokenHash: hash,
      expiresAt: new Date(Date.now() + ttlMs),
    });
  });
  return token;
}

async function consumeUserToken(tx: Tx, token: string, purpose: Purpose): Promise<UserTokenRow> {
  const [row] = await tx
    .select()
    .from(userTokens)
    .where(byTokenAndPurpose(token, purpose))
    .for("update");
  const problem = problemWith(row);
  if (problem || !row) throw new InvalidTokenError(problem ?? "not_found"); // before any write
  await tx.update(userTokens).set({ usedAt: new Date() }).where(eq(userTokens.id, row.id));
  return row;
}

export async function startEmailVerification(userId: string) {
  const [user] = await db
    .select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) throw new AppError(401, "unauthenticated", "Authentication required");
  if (user.emailVerifiedAt) return null;

  const token = await issueUserToken(userId, "verify_email", VERIFY_EMAIL_TTL_HOURS * 3_600_000);
  return { email: user.email, token };
}

export async function confirmEmail(token: string): Promise<void> {
  await db.transaction(async (tx) => {
    const row = await consumeUserToken(tx, token, "verify_email");
    await tx.update(users).set(markVerified).where(eq(users.id, row.userId));
  });
}

// Returns null for unknown emails: the caller must answer the same either way
export async function startPasswordReset(email: string) {
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (!user) return null;

  const token = await issueUserToken(
    user.id,
    "reset_password",
    RESET_PASSWORD_TTL_MINUTES * 60_000,
  );
  return { email, token };
}

export async function resetPassword(token: string, password: string): Promise<{ userId: string }> {
  // Cheap check first: never spend an argon2 hash on a link that cannot work
  const [candidate] = await db
    .select()
    .from(userTokens)
    .where(byTokenAndPurpose(token, "reset_password"))
    .limit(1);
  const early = problemWith(candidate);
  if (early) throw new InvalidTokenError(early);

  const passwordHash = await argon2.hash(password);

  return db.transaction(async (tx) => {
    const row = await consumeUserToken(tx, token, "reset_password");

    await tx
      .update(users)
      .set({ passwordHash, updatedAt: new Date(), ...markVerified })
      .where(eq(users.id, row.userId));

    // A new password ends every session: a stolen one stops working too
    await tx
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.userId, row.userId), isNull(refreshTokens.revokedAt)));

    // Any other pending reset link for this user dies as well
    await tx
      .update(userTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(userTokens.userId, row.userId),
          eq(userTokens.purpose, "reset_password"),
          isNull(userTokens.usedAt),
          isNull(userTokens.revokedAt),
        ),
      );

    return { userId: row.userId };
  });
}
