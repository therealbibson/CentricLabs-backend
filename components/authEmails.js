/**
 * Auth emails — verification code, welcome, password changed.
 *
 * Templates only: the send itself is the shared Brevo sender in
 * components/email.js (sendEmail), so there is exactly one place
 * that talks to Brevo. A failed send is logged there and never
 * thrown — callers decide what a failed send means for their flow
 * (register/forgot fail loudly when Brevo is missing; the welcome and
 * password-changed mails are best-effort confirmations).
 */
const { sendEmail } = require("./email");

async function sendVerificationCodeEmail({ to, name, code }) {
  return sendEmail({
    to,
    subject: "Your CentricLabs verification code",
    text:
      `Hi ${name},\n\n` +
      `Your CentricLabs verification code is:\n\n${code}\n\n` +
      `Enter it on the store to verify your email. It expires in ` +
      `10 minutes — if it runs out, request a new one.\n\n` +
      `If you did not ask for this, you can ignore this email.\n\n` +
      `CentricLabs`,
  });
}

async function sendWelcomeEmail({ to, name }) {
  return sendEmail({
    to,
    subject: "Welcome to CentricLabs",
    text:
      `Hi ${name},\n\n` +
      `Welcome to CentricLabs — your account is verified and ready.\n\n` +
      `With your account you can track your orders, see payment ` +
      `updates, and check out faster next time. You can still order ` +
      `as a guest whenever you like.\n\n` +
      `Happy shopping,\nCentricLabs`,
  });
}

async function sendPasswordChangedEmail({ to, name }) {
  return sendEmail({
    to,
    subject: "Your CentricLabs password was changed",
    text:
      `Hi ${name},\n\n` +
      `Your CentricLabs password was just changed.\n\n` +
      `If this was you, nothing more to do. If it was not you, ` +
      `reset your password again from the sign-in page and contact ` +
      `the store — someone else may have your account.\n\n` +
      `CentricLabs`,
  });
}

module.exports = {
  sendVerificationCodeEmail,
  sendWelcomeEmail,
  sendPasswordChangedEmail,
};
