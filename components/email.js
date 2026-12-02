/**
 * The one email sender — Brevo's transactional API, plain fetch, no
 * SDK (same pattern as the payment providers). Every email in the
 * store goes through here, so there is exactly one place that talks
 * to Brevo.
 *
 * Kept in its own module so both components/notifications.js (order
 * mail) and components/authEmails.js (verification / welcome /
 * password-changed mail) can use it without a require cycle:
 * notifications.js needs the customer list, customers.js needs the
 * auth mail, and a direct notifications <-> customers import would
 * leave one of them half-loaded.
 *
 * Email must NEVER break a request: sendEmail never throws — a
 * missing BREVO_API_KEY skips the send, a failed send is logged.
 */
const BREVO_API = "https://api.brevo.com/v3/smtp/email";

function brevoKey() {
  return process.env.BREVO_API_KEY || "";
}

function senderEmail() {
  return process.env.BREVO_SENDER_EMAIL || "uabeeb3@gmail.com";
}

// The store's own inbox. Every admin-side notification is mailed here
// in addition to the admin accounts' emails, regardless of the admins
// — see notifyAdmin in components/notifications.js. This is a
// RECIPIENT only, not the sender: mail is still sent FROM senderEmail()
// above, so changing this never breaks delivery.
function storeEmail() {
  return process.env.STORE_EMAIL || "centurytech.it@gmail.com";
}

function isEmailConfigured() {
  return Boolean(brevoKey());
}

// One email via Brevo. Returns { sent: true } or { sent: false, reason }.
// Never throws — callers must not fail a checkout or an auth step over
// a failed email. Pass `html` as well as `text` and Brevo sends both
// parts (htmlContent + textContent); text-only callers still work.
async function sendEmail({ to, subject, text, html }) {
  if (!isEmailConfigured()) {
    return { sent: false, reason: "Brevo is not configured" };
  }
  try {
    const res = await fetch(BREVO_API, {
      method: "POST",
      headers: {
        "api-key": brevoKey(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sender: { email: senderEmail(), name: "CentricLabs" },
        to: [{ email: to }],
        subject,
        textContent: text,
        ...(html ? { htmlContent: html } : {}),
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      // eslint-disable-next-line no-console
      console.error(`Brevo email to ${to} failed (${res.status}): ${detail}`);
      return { sent: false, reason: `Brevo answered ${res.status}` };
    }
    return { sent: true };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`Brevo email to ${to} failed: ${err.message}`);
    return { sent: false, reason: err.message };
  }
}

module.exports = { isEmailConfigured, sendEmail, storeEmail };
