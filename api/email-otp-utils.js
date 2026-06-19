'use strict';

const crypto = require('crypto');
const admin = require('firebase-admin');

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const BREVO_TRANSACTIONAL_EMAIL_URL = 'https://api.brevo.com/v3/smtp/email';

function parseServiceAccount() {
  const rawServiceAccount =
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    process.env.FIREBASE_SERVICE_ACCOUNT;

  if (!rawServiceAccount) {
    return null;
  }

  const serviceAccount = JSON.parse(rawServiceAccount);

  if (serviceAccount.private_key) {
    serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
  }

  return serviceAccount;
}

function getFirebaseCredential() {
  const serviceAccount = parseServiceAccount();

  if (serviceAccount) {
    return admin.credential.cert(serviceAccount);
  }

  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    throw new Error('Missing FIREBASE_SERVICE_ACCOUNT_JSON environment variable.');
  }

  return admin.credential.cert(require('../serviceAccountKey.json'));
}

function getDb(req) {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: getFirebaseCredential() });
  }

  return (req && req.db) || admin.firestore();
}

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();

  if (!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email)) {
    const error = new Error('Enter a valid email address.');
    error.status = 400;
    throw error;
  }

  return email;
}

function normalizeOtp(value) {
  const otp = String(value || '').trim();

  if (!/^\d{6}$/.test(otp)) {
    const error = new Error('Enter the 6-digit OTP.');
    error.status = 400;
    throw error;
  }

  return otp;
}

function timestampToMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value._seconds === 'number') return value._seconds * 1000;
  if (typeof value.seconds === 'number') return value.seconds * 1000;

  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function otpDocId(prefix, email) {
  return `${prefix}_${email}`;
}

function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

async function findAuthUserByEmail(email) {
  try {
    return await admin.auth().getUserByEmail(email);
  } catch (error) {
    if (error.code === 'auth/user-not-found') {
      return null;
    }

    throw error;
  }
}

async function storeOtp(db, options) {
  const email = normalizeEmail(options.email);
  const type = options.type;
  const prefix = options.prefix;
  const now = Date.now();
  const otpRef = db.collection('emailOtps').doc(otpDocId(prefix, email));
  const existing = await otpRef.get();

  if (existing.exists) {
    const existingData = existing.data() || {};
    const createdAt = timestampToMillis(existingData.createdAt);

    if (createdAt && now - createdAt < OTP_COOLDOWN_MS) {
      const error = new Error('Please wait 60 seconds before requesting another OTP.');
      error.status = 429;
      throw error;
    }
  }

  const otp = generateOtp();
  await otpRef.set({
    email,
    otp,
    expiresAt: admin.firestore.Timestamp.fromMillis(now + OTP_TTL_MS),
    attempts: 0,
    type,
    createdAt: admin.firestore.Timestamp.fromMillis(now),
  });

  return otp;
}

async function deleteOtp(db, options) {
  const email = normalizeEmail(options.email);
  const prefix = options.prefix;
  await db.collection('emailOtps').doc(otpDocId(prefix, email)).delete();
}

async function validateOtp(db, options) {
  const email = normalizeEmail(options.email);
  const otp = normalizeOtp(options.otp);
  const type = options.type;
  const prefix = options.prefix;
  const otpRef = db.collection('emailOtps').doc(otpDocId(prefix, email));
  const otpDoc = await otpRef.get();

  if (!otpDoc.exists) {
    const error = new Error('OTP expired or not found. Request a new OTP.');
    error.status = 400;
    throw error;
  }

  const data = otpDoc.data() || {};
  const attempts = Number(data.attempts || 0);

  if (data.type !== type || data.email !== email) {
    const error = new Error('OTP expired or not found. Request a new OTP.');
    error.status = 400;
    throw error;
  }

  if (timestampToMillis(data.expiresAt) <= Date.now()) {
    await otpRef.delete();
    const error = new Error('OTP expired. Request a new OTP.');
    error.status = 400;
    throw error;
  }

  if (attempts >= MAX_OTP_ATTEMPTS) {
    const error = new Error('Too many wrong attempts. Request a new OTP.');
    error.status = 429;
    throw error;
  }

  if (String(data.otp) !== otp) {
    await otpRef.update({
      attempts: admin.firestore.FieldValue.increment(1),
      lastAttemptAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    const error = new Error(
      attempts + 1 >= MAX_OTP_ATTEMPTS
        ? 'Invalid OTP. Maximum wrong attempts reached. Request a new OTP.'
        : 'Invalid OTP.'
    );
    error.status = 400;
    throw error;
  }

  return { otpRef, otpDoc, data };
}

function configureSendGrid() {
  if (!process.env.BREVO_API_KEY || !process.env.FROM_EMAIL) {
    const error = new Error('Email service is not configured.');
    error.status = 500;
    throw error;
  }

  return {
    apiKey: process.env.BREVO_API_KEY,
    fromEmail: normalizeEmail(process.env.FROM_EMAIL),
  };
}

async function sendOTPEmail(toEmail, otp) {
  const config = configureSendGrid();
  const email = normalizeEmail(toEmail);
  const otpValue = normalizeOtp(otp);
  const response = await fetch(BREVO_TRANSACTIONAL_EMAIL_URL, {
    method: 'POST',
    headers: {
      'api-key': config.apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: {
        name: 'FF Arena',
        email: config.fromEmail,
      },
      to: [{ email }],
      subject: 'FF Arena \u2013 Verification Code',
      textContent: `Your OTP is ${otpValue}. It expires in 10 minutes.`,
    }),
  });

  if (!response.ok) {
    let details = '';

    try {
      const body = await response.json();
      details = body && (body.message || body.code) ? ` ${body.message || body.code}` : '';
    } catch (error) {
      details = '';
    }

    const error = new Error(`Failed to send OTP email via Brevo.${details}`);
    error.status = 502;
    error.providerStatus = response.status;
    throw error;
  }
}

async function sendOtpEmail(email, _subject, otp, _purpose) {
  await sendOTPEmail(email, otp);
}

function stripHtml(value) {
  return String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatCoinsAndRupees(value) {
  const coins = Number(value || 0);
  const safeCoins = Number.isFinite(coins) ? coins : 0;
  const rupees = safeCoins * 0.01;
  return `${safeCoins.toLocaleString('en-IN')} coins / ₹${rupees.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function safeCoinAmount(value) {
  const coins = Number(value || 0);
  return Number.isFinite(coins) ? coins : 0;
}

function formatInrFromCoins(value) {
  return (safeCoinAmount(value) / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatTournamentTime(value) {
  const date = value && typeof value.toDate === 'function'
    ? value.toDate()
    : new Date(value || '');

  if (!date || Number.isNaN(date.getTime())) {
    return 'To be announced';
  }

  return date.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

async function sendEmail(toEmail, subject, htmlContent, textContent = '') {
  const config = configureSendGrid();
  const email = normalizeEmail(toEmail);
  const safeHtmlContent = String(htmlContent || '');
  const safeTextContent = String(textContent || '').trim() || stripHtml(safeHtmlContent);
  const response = await fetch(BREVO_TRANSACTIONAL_EMAIL_URL, {
    method: 'POST',
    headers: {
      'api-key': config.apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: {
        name: 'FF Arena',
        email: config.fromEmail,
      },
      to: [{ email }],
      subject: String(subject || 'FF Arena'),
      htmlContent: safeHtmlContent,
      textContent: safeTextContent,
    }),
  });

  if (!response.ok) {
    let details = '';

    try {
      const body = await response.json();
      details = body && (body.message || body.code) ? ` ${body.message || body.code}` : '';
    } catch (error) {
      details = '';
    }

    const error = new Error(`Failed to send email via Brevo.${details}`);
    error.status = 502;
    error.providerStatus = response.status;
    throw error;
  }
}

function tournamentAnnouncementHtml(tournament) {
  const siteUrl = String(process.env.SITE_URL || process.env.PUBLIC_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const tournamentUrl = `${siteUrl}/tournament.html?id=${encodeURIComponent(tournament.id || '')}`;
  const name = escapeHtml(tournament.name || 'New Tournament');
  const entryFee = escapeHtml(formatCoinsAndRupees(tournament.entryFee));
  const prizePool = escapeHtml(formatCoinsAndRupees(tournament.prizePool));
  const matchTime = escapeHtml(formatTournamentTime(tournament.matchTime || tournament.startTime));

  return [
    '<div style="margin:0;padding:0;background:#060812;color:#f6fbff;font-family:Arial,Helvetica,sans-serif;">',
    '<div style="max-width:640px;margin:0 auto;padding:28px 18px;">',
    '<div style="border:1px solid rgba(255,255,255,0.12);border-radius:12px;background:linear-gradient(135deg,rgba(255,211,90,0.12),rgba(53,246,255,0.05)),#0b1020;box-shadow:0 18px 46px rgba(0,0,0,0.35);overflow:hidden;">',
    '<div style="padding:26px 22px 18px;border-bottom:1px solid rgba(255,255,255,0.08);">',
    '<div style="color:#35f6ff;font-size:12px;font-weight:800;letter-spacing:1px;text-transform:uppercase;">FF Arena Drop</div>',
    `<h1 style="margin:10px 0 8px;color:#ffffff;font-size:30px;line-height:1.1;text-transform:uppercase;">${name}</h1>`,
    '<p style="margin:0;color:#9aa8bd;font-size:14px;">A new Free Fire tournament is open. Lock in your slot before the room fills.</p>',
    '</div>',
    '<div style="padding:22px;">',
    '<div style="display:grid;gap:12px;">',
    `<div style="padding:14px;border:1px solid rgba(255,255,255,0.08);border-radius:8px;background:rgba(255,255,255,0.04);"><div style="color:#65748b;font-size:11px;font-weight:800;text-transform:uppercase;">Entry Fee</div><div style="margin-top:5px;color:#ffd35a;font-size:18px;font-weight:900;">${entryFee}</div></div>`,
    `<div style="padding:14px;border:1px solid rgba(255,255,255,0.08);border-radius:8px;background:rgba(255,255,255,0.04);"><div style="color:#65748b;font-size:11px;font-weight:800;text-transform:uppercase;">Prize Pool</div><div style="margin-top:5px;color:#35ff9f;font-size:18px;font-weight:900;">${prizePool}</div></div>`,
    `<div style="padding:14px;border:1px solid rgba(255,255,255,0.08);border-radius:8px;background:rgba(255,255,255,0.04);"><div style="color:#65748b;font-size:11px;font-weight:800;text-transform:uppercase;">Match Time</div><div style="margin-top:5px;color:#f6fbff;font-size:16px;font-weight:800;">${matchTime}</div></div>`,
    '</div>',
    `<a href="${escapeHtml(tournamentUrl)}" style="display:block;margin-top:22px;padding:14px 18px;border-radius:8px;background:linear-gradient(135deg,#ffd35a,#fff0a4 54%,#ffb935);color:#08101a;font-size:15px;font-weight:900;text-align:center;text-decoration:none;">View Tournament</a>`,
    '<p style="margin:18px 0 0;color:#65748b;font-size:12px;text-align:center;">Compete clean. Submit proof. Claim verified rewards.</p>',
    '</div>',
    '</div>',
    '</div>',
    '</div>',
  ].join('');
}

async function sendTournamentAnnouncement(tournament) {
  const db = getDb();
  const snapshot = await db.collection('users').where('emailVerified', '==', true).get();
  const safeTournament = tournament || {};
  const siteUrl = String(process.env.SITE_URL || process.env.PUBLIC_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const tournamentUrl = `${siteUrl}/tournament.html?id=${encodeURIComponent(safeTournament.id || '')}`;
  const htmlContent = tournamentAnnouncementHtml(safeTournament);
  const subject = `New Tournament: ${safeTournament.name || 'FF Arena'}`;
  const textContent = [
    'New Tournament on FF Arena!',
    '',
    `Name: ${safeTournament.name || 'New Tournament'}`,
    `Entry Fee: ${safeCoinAmount(safeTournament.entryFee).toLocaleString('en-IN')} coins (\u20b9${formatInrFromCoins(safeTournament.entryFee)})`,
    `Prize Pool: ${safeCoinAmount(safeTournament.prizePool).toLocaleString('en-IN')} coins (\u20b9${formatInrFromCoins(safeTournament.prizePool)})`,
    `Match Time: ${formatTournamentTime(safeTournament.matchTime || safeTournament.startTime)}`,
    `View here: ${tournamentUrl}`,
  ].join('\n');
  const sendPromises = snapshot.docs
    .map((doc) => doc.data() || {})
    .filter((user) => String(user.email || '').trim())
    .map((user) => sendEmail(user.email, subject, htmlContent, textContent));
  const results = await Promise.allSettled(sendPromises);

  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      console.error('[email announcement] failed for recipient index', index, result.reason);
    }
  });
}

function sendMethodNotAllowed(res) {
  return res.status(405).json({ success: false, error: 'Method not allowed.' });
}

function sendError(res, error, fallback) {
  console.error('[email otp]', error);
  return res.status(error.status || 500).json({
    success: false,
    error: error.message || fallback || 'Request failed.',
  });
}

module.exports = {
  MAX_OTP_ATTEMPTS,
  OTP_COOLDOWN_MS,
  OTP_TTL_MS,
  admin,
  findAuthUserByEmail,
  configureSendGrid,
  deleteOtp,
  getDb,
  normalizeEmail,
  normalizeOtp,
  sendEmail,
  sendError,
  sendMethodNotAllowed,
  sendOTPEmail,
  sendOtpEmail,
  sendTournamentAnnouncement,
  storeOtp,
  validateOtp,
};
