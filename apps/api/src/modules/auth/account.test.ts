import { sql } from "drizzle-orm";
import { pino } from "pino";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { fakeMailer } from "../../../test/fake-mailer.js";
import { captureLogs, findCookie } from "../../../test/helpers.js";
import { createApp } from "../../app.js";
import { db, pool } from "../../db/client.js";
import { userTokens } from "../../db/schema.js";

const silent = pino({ level: "silent" });
const { mailer, sent } = fakeMailer();
const app = createApp(silent, { mailer });

const email = "nutri@example.com";
const password = "safe-password-123";
const newPassword = "brand-new-password-789";

async function registered(address = email) {
  const agent = request.agent(app);
  const res = await agent.post("/auth/register").send({ email: address, password });
  if (res.status !== 201) throw new Error(`register failed with ${res.status}`);
  return agent;
}

function lastToken(path: string): string {
  const mail = [...sent].reverse().find((m) => m.text.includes(`${path}#token=`));
  const match = mail ? new RegExp(`${path}#token=([A-Za-z0-9_-]+)`).exec(mail.text) : null;
  if (!match?.[1]) throw new Error(`No ${path} link in the sent emails`);
  return match[1];
}

const confirm = (token: string) => request(app).post("/auth/verify-email/confirm").send({ token });
const forgot = (address: string) =>
  request(app).post("/auth/password/forgot").send({ email: address });
const reset = (token: string, pwd = newPassword) =>
  request(app).post("/auth/password/reset").send({ token, password: pwd });
const login = (pwd: string) => request(app).post("/auth/login").send({ email, password: pwd });

beforeEach(async () => {
  sent.length = 0;
  await db.execute(sql`truncate table users cascade`);
});

afterAll(async () => {
  await pool.end();
});

describe("email verification", () => {
  it("register sends a verification link and /me reports the email as unverified", async () => {
    const agent = await registered();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(email);
    expect(sent[0]?.text).toContain("/verify-email#token=");
    expect((await agent.get("/me")).body.user.emailVerified).toBe(false);
  });

  it("confirming verifies the email, and the link works only once", async () => {
    const agent = await registered();
    const token = lastToken("/verify-email");

    expect((await confirm(token)).status).toBe(204);
    expect((await agent.get("/me")).body.user.emailVerified).toBe(true);

    const again = await confirm(token);
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe("invalid_token");
  });

  it("requesting a new link revokes the previous one", async () => {
    const agent = await registered();
    const first = lastToken("/verify-email");

    expect((await agent.post("/auth/verify-email/request")).status).toBe(202);
    const second = lastToken("/verify-email");

    expect((await confirm(first)).status).toBe(400);
    expect((await confirm(second)).status).toBe(204);
  });

  it("answers 409 when the email is already verified", async () => {
    const agent = await registered();
    await confirm(lastToken("/verify-email"));

    const res = await agent.post("/auth/verify-email/request");

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("email_already_verified");
  });

  it("a verification token cannot reset a password", async () => {
    await registered();

    expect((await reset(lastToken("/verify-email"))).status).toBe(400);
  });

  it("inviting patients requires a verified email", async () => {
    const agent = await registered();
    const { id } = (
      await agent
        .post("/patients")
        .send({ firstName: "Ana", lastName: "Lopez", email: "ana@example.com" })
    ).body.patient;

    const blocked = await agent.post(`/patients/${id}/invitations`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("email_not_verified");

    await confirm(lastToken("/verify-email"));
    expect((await agent.post(`/patients/${id}/invitations`)).status).toBe(201);
  });
});

describe("password reset", () => {
  it("answers the same for known and unknown emails, and only emails the known one", async () => {
    await registered();
    const before = sent.length;

    const known = await forgot(email);
    const afterKnown = sent.length;
    const unknown = await forgot("nobody@example.com");

    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual(known.body);
    expect(afterKnown - before).toBe(1);
    expect(sent.length).toBe(afterKnown);
  });

  it("changes the password and ends every session", async () => {
    const agent = await registered();
    await forgot(email);

    const res = await reset(lastToken("/reset-password"));

    expect(res.status).toBe(204);
    expect(findCookie(res, "refresh_token")).toMatch(/^refresh_token=;/);
    expect((await agent.post("/auth/refresh")).status).toBe(401); // the old session is dead
    expect((await login(password)).status).toBe(401);
    expect((await login(newPassword)).status).toBe(200);
  });

  it("the link works only once and expires", async () => {
    await registered();
    await forgot(email);
    const token = lastToken("/reset-password");

    expect((await reset(token)).status).toBe(204);
    expect((await reset(token, "another-password-000")).status).toBe(400);

    await forgot(email);
    await db.update(userTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await reset(lastToken("/reset-password"))).status).toBe(400);
  });

  it("rejects a weak password without consuming the link", async () => {
    await registered();
    await forgot(email);
    const token = lastToken("/reset-password");

    expect((await reset(token, "short")).status).toBe(400);
    expect((await reset(token)).status).toBe(204);
  });

  it("verifies the email, since using the link proves the mailbox", async () => {
    await registered();
    await forgot(email);
    await reset(lastToken("/reset-password"));

    const session = request.agent(app);
    await session.post("/auth/login").send({ email, password: newPassword });
    expect((await session.get("/me")).body.user.emailVerified).toBe(true);
  });

  it("logs why a link failed, without the token", async () => {
    const { lines, log } = captureLogs();
    const logged = createApp(log, { mailer });
    const fake = "z".repeat(43);

    await request(logged).post("/auth/password/reset").send({ token: fake, password: newPassword });

    const line = lines.find((l) => l.includes('"event":"account_token_invalid"'));
    expect(line).toContain('"reason":"not_found"');
    expect(lines.join("")).not.toContain(fake);
  });
});
