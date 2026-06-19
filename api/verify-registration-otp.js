'use strict';

const {
  admin,
  findAuthUserByEmail,
  getDb,
  normalizeEmail,
  sendError,
  sendMethodNotAllowed,
  validateOtp,
} = require('./email-otp-utils');

const WELCOME_BONUS = 100;
const MOBILE_REGEX = /^(?:\+91)?([6-9]\d{9})$/;
const GMAIL_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9.]*@gmail\.com$/;
const GAMING_UID_REGEX = /^[a-zA-Z0-9]{8,20}$/;

function cleanString(value) {
  return String(value || '').trim();
}

function normalizeMobile(value) {
  const raw = cleanString(value).replace(/[\s-]/g, '');
  const match = raw.match(MOBILE_REGEX);
  return match ? match[1] : '';
}

function validateRegistrationPayload(body) {
  const email = normalizeEmail(body.email || body.gmail);
  const gmail = normalizeEmail(body.gmail || email);
  const name = cleanString(body.name);
  const gameId = cleanString(body.gameId);
  const gamingUid = cleanString(body.gamingUid);
  const mobile = normalizeMobile(body.mobile);
  const password = String(body.password || '');

  if (!name) {
    const error = new Error('Name is required.');
    error.status = 400;
    throw error;
  }

  if (gmail !== email || !GMAIL_REGEX.test(gmail)) {
    const error = new Error('Use the same valid Gmail address for registration.');
    error.status = 400;
    throw error;
  }

  if (!GAMING_UID_REGEX.test(gamingUid)) {
    const error = new Error('Gaming UID must be alphanumeric and 8-20 characters.');
    error.status = 400;
    throw error;
  }

  if (!mobile) {
    const error = new Error('Enter a valid 10-digit Indian mobile number.');
    error.status = 400;
    throw error;
  }

  if (password.length < 8) {
    const error = new Error('Password must be at least 8 characters.');
    error.status = 400;
    throw error;
  }

  return { email, gmail, name, gameId, gamingUid, mobile, password };
}

module.exports = async function verifyRegistrationOtp(req, res) {
  if (req.method && req.method !== 'POST') {
    return sendMethodNotAllowed(res);
  }

  const db = getDb(req);
  let createdUid = '';

  try {
    const payload = validateRegistrationPayload(req.body || {});
    const existingUser = await findAuthUserByEmail(payload.email);

    if (existingUser) {
      return res.status(400).json({ success: false, error: 'Email already registered.' });
    }

    const { otpRef } = await validateOtp(db, {
      email: payload.email,
      otp: req.body.otp,
      type: 'registration',
      prefix: 'otp',
    });

    const userRecord = await admin.auth().createUser({
      email: payload.email,
      password: payload.password,
      displayName: payload.name,
      emailVerified: true,
    });
    createdUid = userRecord.uid;

    try {
      await db.runTransaction(async (transaction) => {
        const userRef = db.collection('users').doc(userRecord.uid);
        const txRef = db.collection('walletTransactions').doc();
        const userDoc = await transaction.get(userRef);

        if (userDoc.exists) {
          throw new Error('User profile already exists.');
        }

        transaction.set(userRef, {
          uid: userRecord.uid,
          email: payload.email,
          name: payload.name,
          gameId: payload.gameId,
          gamingUid: payload.gamingUid,
          gmail: payload.gmail,
          mobile: payload.mobile,
          walletBalance: WELCOME_BONUS,
          bonusCredited: true,
          emailVerified: true,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        transaction.set(txRef, {
          userId: userRecord.uid,
          amount: WELCOME_BONUS,
          type: 'credit',
          description: 'Welcome bonus (email verified)',
          referenceId: 'email_verification',
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });

        transaction.delete(otpRef);
      });
    } catch (error) {
      await admin.auth().deleteUser(userRecord.uid).catch((cleanupError) => {
        console.error('[registration cleanup] auth user delete failed:', cleanupError);
      });
      throw error;
    }

    return res.json({ success: true });
  } catch (error) {
    if (createdUid && error.code === 'auth/email-already-exists') {
      await admin.auth().deleteUser(createdUid).catch(() => {});
    }

    if (error.code === 'auth/email-already-exists') {
      error.status = 400;
      error.message = 'Email already registered.';
    }

    return sendError(res, error, 'Failed to verify registration OTP.');
  }
};
