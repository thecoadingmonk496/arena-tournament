'use strict';

const {
  admin,
  configureSendGrid,
  deleteOtp,
  getDb,
  normalizeEmail,
  sendError,
  sendMethodNotAllowed,
  sendOtpEmail,
  storeOtp,
} = require('./email-otp-utils');

module.exports = async function sendEmailVerificationOtp(req, res) {
  if (req.method && req.method !== 'POST') {
    return sendMethodNotAllowed(res);
  }

  try {
    if (!req.userId) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const db = getDb(req);
    const authUser = await admin.auth().getUser(req.userId);
    const email = normalizeEmail(authUser.email || req.userEmail);

    if (authUser.emailVerified) {
      await db.collection('users').doc(req.userId).set({
        email,
        emailVerified: true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });

      return res.json({ success: true, message: 'Email is already verified.' });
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
    return sendError(res, error, 'Failed to send email verification OTP.');
  }
};
