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

const RESET_RESPONSE = 'If this email is registered, an OTP has been sent.';

module.exports = async function sendResetOtp(req, res) {
  if (req.method && req.method !== 'POST') {
    return sendMethodNotAllowed(res);
  }

  try {
    const db = getDb(req);
    const email = normalizeEmail(req.body && req.body.email);
    configureSendGrid();
    const user = await findAuthUserByEmail(email);

    if (user) {
      let otpStored = false;
      try {
        const otp = await storeOtp(db, {
          email,
          type: 'reset',
          prefix: 'reset',
        });
        otpStored = true;

        await sendOtpEmail(
          email,
          'FF Arena \u2013 Password Reset OTP',
          otp,
          'password reset'
        );
      } catch (error) {
        if (otpStored) {
          await deleteOtp(db, { email, prefix: 'reset' }).catch(() => {});
        }

        if (error.status !== 429) {
          throw error;
        }
      }
    }

    return res.json({ success: true, message: RESET_RESPONSE });
  } catch (error) {
    return sendError(res, error, 'Failed to send reset OTP.');
  }
};
