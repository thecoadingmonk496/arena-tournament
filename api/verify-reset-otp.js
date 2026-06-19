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

module.exports = async function verifyResetOtp(req, res) {
  if (req.method && req.method !== 'POST') {
    return sendMethodNotAllowed(res);
  }

  try {
    const db = getDb(req);
    const email = normalizeEmail(req.body && req.body.email);
    const newPassword = String((req.body && req.body.newPassword) || '');

    if (newPassword.length < 8) {
      return res.status(400).json({
        success: false,
        error: 'New password must be at least 8 characters.',
      });
    }

    const { otpRef } = await validateOtp(db, {
      email,
      otp: req.body && req.body.otp,
      type: 'reset',
      prefix: 'reset',
    });

    const user = await findAuthUserByEmail(email);
    if (!user) {
      await otpRef.delete();
      return res.status(400).json({
        success: false,
        error: 'OTP expired or not found. Request a new OTP.',
      });
    }

    await admin.auth().updateUser(user.uid, { password: newPassword });
    await otpRef.delete();

    return res.json({ success: true });
  } catch (error) {
    return sendError(res, error, 'Failed to verify reset OTP.');
  }
};
