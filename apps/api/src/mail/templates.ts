import type { MailMessage } from "../lib/mailer.js";

// User data goes into HTML: escape it, or a name like <script> becomes markup
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function assertWebLink(link: string): void {
  // Blocks javascript:, data: and anything that is not a plain web link
  if (!/^https?:\/\//i.test(link)) throw new Error("Email links must use http or https");
}

export function invitationEmail(input: {
  to: string;
  patientFirstName: string;
  link: string;
  expiresInHours: number;
}): MailMessage {
  assertWebLink(input.link);
  const name = escapeHtml(input.patientFirstName);
  const link = escapeHtml(input.link);

  return {
    to: input.to,
    subject: "Tu nutriólogo te invitó a NutriApp",
    text: [
      `Hola ${input.patientFirstName}:`,
      "",
      `Tu nutriólogo te invitó a NutriApp. Crea tu contraseña con este enlace (vale ${input.expiresInHours} horas):`,
      "",
      input.link,
      "",
      "Si no esperabas este correo, ignóralo.",
    ].join("\n"),
    html: [
      `<p>Hola ${name}:</p>`,
      `<p>Tu nutriólogo te invitó a NutriApp. Crea tu contraseña con este enlace (vale ${input.expiresInHours} horas):</p>`,
      `<p><a href="${link}">Aceptar invitación</a></p>`,
      "<p>Si no esperabas este correo, ignóralo.</p>",
    ].join("\n"),
  };
}

export function verifyEmailEmail(input: {
  to: string;
  link: string;
  expiresInHours: number;
}): MailMessage {
  assertWebLink(input.link);
  const link = escapeHtml(input.link);
  return {
    to: input.to,
    subject: "Confirma tu email en NutriApp",
    text: [
      "Confirma tu email con este enlace (vale " + input.expiresInHours + " horas):",
      "",
      input.link,
      "",
      "Si no creaste una cuenta en NutriApp, ignora este correo.",
    ].join("\n"),
    html: [
      `<p>Confirma tu email con este enlace (vale ${input.expiresInHours} horas):</p>`,
      `<p><a href="${link}">Confirmar email</a></p>`,
      "<p>Si no creaste una cuenta en NutriApp, ignora este correo.</p>",
    ].join("\n"),
  };
}

export function resetPasswordEmail(input: {
  to: string;
  link: string;
  expiresInMinutes: number;
}): MailMessage {
  assertWebLink(input.link);
  const link = escapeHtml(input.link);
  return {
    to: input.to,
    subject: "Restablece tu contraseña de NutriApp",
    text: [
      "Recibimos una solicitud para restablecer tu contraseña.",
      "Crea una nueva con este enlace (vale " + input.expiresInMinutes + " minutos):",
      "",
      input.link,
      "",
      "Si no lo pediste, ignora este correo: tu contraseña no ha cambiado.",
    ].join("\n"),
    html: [
      "<p>Recibimos una solicitud para restablecer tu contraseña.</p>",
      `<p>Crea una nueva con este enlace (vale ${input.expiresInMinutes} minutos):</p>`,
      `<p><a href="${link}">Restablecer contraseña</a></p>`,
      "<p>Si no lo pediste, ignora este correo: tu contraseña no ha cambiado.</p>",
    ].join("\n"),
  };
}
