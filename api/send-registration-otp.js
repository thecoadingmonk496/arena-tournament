'use strict';

const {
  configureSendGrid,
  deleteOtp,
  findAuthUserByEmail,
  getDb,
  normalizeEmail,
  sendError,
  sendMethodNotAllowed,
  sendOtpEmail,
  storeOtp,
} = require('./email-otp-utils');

module.exports = async function sendRegistrationOtp(req, res) {
  if (req.method && req.method !== 'POST') {
    return sendMethodNotAllowed(res);
  }

  try {
    const db = getDb(req);
    const email = normalizeEmail(req.body && req.body.email);
    const existingUser = await findAuthUserByEmail(email);

    if (existingUser) {
      return res.status(400).json({ success: false, error: 'Email already registered.' });
    }

    configureSendGrid();

    const otp = await storeOtp(db, {
      email,
      type: 'registration',
      prefix: 'otp',
    });

    try {
      await sendOtpEmail(
        email,
        'FF Arena \u2013 Email Verification OTP',
        otp,
        'email verification'
      );
    } catch (error) {
      await deleteOtp(db, { email, prefix: 'otp' }).catch(() => {});
      throw error;
    }

    return res.json({ success: true });
  } catch (error) {
    return sendError(res, error, 'Failed to send registration OTP.');
  }
};
