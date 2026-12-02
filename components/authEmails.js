/**
 * Auth emails — verification code, welcome, password changed.
 *
 * Templates only: the send itself is the shared Brevo sender in
 * components/email.js (sendEmail), so there is exactly one place
 * that talks to Brevo. A failed send is logged there and never
 * thrown — callers decide what a failed send means for their flow
 * (register/forgot fail loudly when Brevo is missing; the welcome and
 * password-changed mails are best-effort confirmations).
 *
 * Every email here sends BOTH parts: the plain text (wording kept
 * exactly as it was) and the styled HTML from the shared template in
 * components/emailTemplate.js. The verification-code email is used
 * for signup, resends, and password resets — same code, same mail.
 */
const { sendEmail } = require("./email");
const {
  para,
  codeBlock,
  actionButton,
  accountUrl,
  wrapEmail,
} = require("./emailTemplate");

async function sendVerificationCodeEmail({ to, name, code }) {
  const text =
    `Hi ${name},\n\n` +
    `Your CentricLabs verification code is:\n\n${code}\n\n` +
    `Enter it on the store to verify your email. It expires in ` +
    `10 minutes — if it runs out, request a new one.\n\n` +
    `If you did not ask for this, you can ignore this email.\n\n` +
    `CentricLabs`;
  // The code is typed in on the store, never linked — no CTA here.
  const { html, text: fullText } = wrapEmail({
    heading: "Your verification code",
    bodyHtml:
      para(`Hi ${name},`) +
      para("Your CentricLabs verification code is:") +
      codeBlock(code) +
      para(
        "Enter it on the store to verify your email. It expires in " +
          "10 minutes — if it runs out, request a new one."
      ) +
      para("If you did not ask for this, you can ignore this email."),
    bodyText: text,
  });
  return sendEmail({
    to,
    subject: "Your CentricLabs verification code",
    text: fullText,
    html,
  });
}

async function sendWelcomeEmail({ to, name }) {
  const text =
    `Hi ${name},\n\n` +
    `Welcome to CentricLabs — your account is verified and ready.\n\n` +
    `With your account you can track your orders, see payment ` +
    `updates, and check out faster next time. You can still order ` +
    `as a guest whenever you like.\n\n` +
    `Happy shopping,\nCentricLabs`;
  const { html, text: fullText } = wrapEmail({
    heading: "Welcome to CentricLabs",
    bodyHtml:
      para(`Hi ${name},`) +
      para("Welcome to CentricLabs — your account is verified and ready.") +
      para(
        "With your account you can track your orders, see payment " +
          "updates, and check out faster next time. You can still order " +
          "as a guest whenever you like."
      ) +
      para("Happy shopping,") +
      actionButton("View my account", accountUrl()),
    bodyText: text,
  });
  return sendEmail({
    to,
    subject: "Welcome to CentricLabs",
    text: fullText,
    html,
  });
}

async function sendPasswordChangedEmail({ to, name }) {
  const text =
    `Hi ${name},\n\n` +
    `Your CentricLabs password was just changed.\n\n` +
    `If this was you, nothing more to do. If it was not you, ` +
    `reset your password again from the sign-in page and contact ` +
    `the store — someone else may have your account.\n\n` +
    `CentricLabs`;
  const { html, text: fullText } = wrapEmail({
    heading: "Your password was changed",
    bodyHtml:
      para(`Hi ${name},`) +
      para("Your CentricLabs password was just changed.") +
      para(
        "If this was you, nothing more to do. If it was not you, " +
          "reset your password again from the sign-in page and contact " +
          "the store — someone else may have your account."
      ),
    bodyText: text,
  });
  return sendEmail({
    to,
    subject: "Your CentricLabs password was changed",
    text: fullText,
    html,
  });
}

module.exports = {
  sendVerificationCodeEmail,
  sendWelcomeEmail,
  sendPasswordChangedEmail,
};
