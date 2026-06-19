'use strict';

const {
  admin,
  getDb,
  normalizeEmail,
  sendError,
  sendMethodNotAllowed,
  validateOtp,
} = require('./email-otp-utils');

const WELCOME_BONUS = 100;

module.exports = async function verifyEmailOtp(req, res) {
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
    const { otpRef } = await validateOtp(db, {
      email,
      otp: req.body && req.body.otp,
      type: 'registration',
      prefix: 'otp',
    });

    await admin.auth().updateUser(req.userId, { emailVerified: true });

    await db.runTransaction(async (transaction) => {
      const userRef = db.collection('users').doc(req.userId);
      const userDoc = await transaction.get(userRef);
      const existingBonusQuery = db.collection('walletTransactions')
        .where('userId', '==', req.userId)
        .where('referenceId', '==', 'registration')
        .limit(1);
      const existingEmailBonusQuery = db.collection('walletTransactions')
        .where('userId', '==', req.userId)
        .where('referenceId', '==', 'email_verification')
        .limit(1);
      const [existingBonus, existingEmailBonus] = await Promise.all([
        transaction.get(existingBonusQuery),
        transaction.get(existingEmailBonusQuery),
      ]);

      const userData = userDoc.exists ? (userDoc.data() || {}) : {};
      const hasBonus = userData.bonusCredited === true ||
        !existingBonus.empty ||
        !existingEmailBonus.empty;

      const baseProfile = {
        uid: req.userId,
        email,
        emailVerified: true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      if (!userDoc.exists) {
        transaction.set(userRef, {
          ...baseProfile,
          name: authUser.displayName || '',
          gameId: '',
          gamingUid: '',
          gmail: email,
          mobile: '',
          walletBalance: hasBonus ? 0 : WELCOME_BONUS,
          bonusCredited: true,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } else {
        const updates = {
          ...baseProfile,
          bonusCredited: true,
        };

        if (!hasBonus) {
          updates.walletBalance = admin.firestore.FieldValue.increment(WELCOME_BONUS);
        }

        transaction.set(userRef, updates, { merge: true });
      }

      if (!hasBonus) {
        transaction.set(db.collection('walletTransactions').doc(), {
          userId: req.userId,
          amount: WELCOME_BONUS,
          type: 'credit',
          description: 'Welcome bonus (email verified)',
          referenceId: 'email_verification',
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });
      }

      transaction.delete(otpRef);
    });

    return res.json({ success: true });
  } catch (error) {
    return sendError(res, error, 'Failed to verify email OTP.');
  }
};
