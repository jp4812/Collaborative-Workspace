const nodemailer = require('nodemailer');
const { buildOtpEmail } = require('../emails/otpEmail');

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;

  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!host) {
    return null;
  }

  transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: user && pass ? { user, pass } : undefined
  });

  return transporter;
}

async function sendWithResend(apiKey, message) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(8000)
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Resend rejected the OTP email (HTTP ${response.status}).`);
  }

  const { id } = await response.json();
  if (typeof id !== 'string' || !id) {
    throw new Error('Resend did not return an email ID.');
  }
  return { success: true, messageId: id };
}

/**
 * Send branded OTP email or print to console in dev mode
 * @param {Object} params
 * @param {string} params.to
 * @param {string} params.code
 * @param {('register'|'reset'|'login')} params.purpose
 */
async function sendOtpEmail({ to, code, purpose }) {
  const isProduction = process.env.NODE_ENV === 'production';
  const resendApiKey = process.env.RESEND_API_KEY?.trim();
  const sender = process.env.MAIL_FROM?.trim();
  if (resendApiKey && !sender) {
    throw new Error('MAIL_FROM must use a verified sender when RESEND_API_KEY is configured.');
  }
  const ttlMinutes = parseInt(process.env.OTP_TTL_MINUTES || '10', 10);

  const { subject, html, text } = buildOtpEmail({
    to,
    code,
    purpose,
    ttlMinutes
  });

  const message = { from: sender || 'Nexus <no-reply@yourdomain.com>', to, subject, text, html };
  if (resendApiKey) {
    return sendWithResend(resendApiKey, message);
  }

  const mailClient = getTransporter();

  // DEV MODE fallback: if not production and SMTP_HOST is not configured
  if (!isProduction && (!mailClient || !process.env.SMTP_HOST)) {
    console.log('[DEV OTP]', to, code);
    return { success: true, devMode: true };
  }

  if (!mailClient) {
    throw new Error('Configure RESEND_API_KEY and MAIL_FROM, or SMTP, before sending production OTP email.');
  }

  const info = await mailClient.sendMail(message);

  return { success: true, messageId: info.messageId };
}

module.exports = {
  sendOtpEmail
};

