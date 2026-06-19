'use strict';

const express = require('express');
const admin = require('firebase-admin');
const crypto = require('crypto');

const router = express.Router();
const { FieldValue } = admin.firestore;

const MIN_WITHDRAWAL_COINS = 1000;
const DUPLICATE_REQUEST_WINDOW_MS = 2 * 60 * 1000;
const UPI_REGEX = /^[\w.-]{3,}@[\w-]{3,}$/;

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function timestampMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value._seconds) return value._seconds * 1000;
  return new Date(value).getTime() || 0;
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function isEmailVerified(userData, authUser) {
  return Boolean((userData && userData.emailVerified) || (authUser && authUser.emailVerified));
}

function normalizeUpiId(upiId) {
  return String(upiId || '').trim().toLowerCase();
}

function duplicateLockId(userId, amount, upiId) {
  return crypto
    .createHash('sha256')
    .update(`${userId}|${amount}|${normalizeUpiId(upiId)}`)
    .digest('hex');
}

function validateWithdrawalPayload(body) {
  const parsedAmount = Number(body.amount);
  const amount = Math.floor(parsedAmount);
  const upiId = String(body.upiId || '').trim();

  if (!Number.isFinite(parsedAmount) || !Number.isInteger(parsedAmount)) {
    throw httpError(400, 'Withdrawal amount must be a whole number of coins.');
  }

  if (amount < MIN_WITHDRAWAL_COINS) {
    throw httpError(400, `Minimum withdrawal is ${MIN_WITHDRAWAL_COINS} coins.`);
  }

  if (!upiId) {
    throw httpError(400, 'UPI ID is required.');
  }

  if (!UPI_REGEX.test(upiId)) {
    throw httpError(400, 'Enter a valid UPI ID, for example user@okhdfcbank.');
  }

  return { amount, upiId };
}

router.post('/request', async (req, res) => {
  try {
    const { amount, upiId } = validateWithdrawalPayload(req.body || {});
    let requestId = '';
    const authUser = await admin.auth().getUser(req.userId).catch(() => null);

    await req.db.runTransaction(async (transaction) => {
      const userRef = req.db.collection('users').doc(req.userId);
      const withdrawRef = req.db.collection('withdrawRequests').doc();
      const walletTxRef = req.db.collection('walletTransactions').doc();
      const duplicateRef = req.db
        .collection('withdrawRequestLocks')
        .doc(duplicateLockId(req.userId, amount, upiId));

      const [userDoc, duplicateDoc] = await Promise.all([
        transaction.get(userRef),
        transaction.get(duplicateRef),
      ]);

      if (!userDoc.exists) {
        throw httpError(404, 'User profile not found. Please complete registration first.');
      }

      const userData = userDoc.data() || {};
      if (userData.disabled === true) {
        throw httpError(403, 'Account deactivated');
      }

      if (!isEmailVerified(userData, authUser)) {
        const error = httpError(403, 'Email not verified');
        error.redirect = '/verify-email.html';
        throw error;
      }

      const walletBalance = toNumber(userData.walletBalance, 0);

      if (walletBalance < amount) {
        throw httpError(400, 'Insufficient wallet balance for this withdrawal.');
      }

      const now = Date.now();
      if (duplicateDoc.exists) {
        const duplicate = duplicateDoc.data() || {};
        if (timestampMillis(duplicate.expiresAt) > now) {
          throw httpError(409, 'A matching withdrawal request was just submitted. Please wait before retrying.');
        }
      }

      requestId = withdrawRef.id;
      const balanceAfter = walletBalance - amount;

      const userUpdates = {
        walletBalance: balanceAfter,
        updatedAt: FieldValue.serverTimestamp(),
      };

      if (authUser && authUser.emailVerified && !userData.emailVerified) {
        userUpdates.emailVerified = true;
      }

      transaction.update(userRef, userUpdates);

      transaction.set(withdrawRef, {
        userId: req.userId,
        userEmail: req.userEmail || userData.email || '',
        userName: userData.name || '',
        amount,
        upiId,
        normalizedUpiId: normalizeUpiId(upiId),
        status: 'pending',
        createdAt: FieldValue.serverTimestamp(),
        paidAt: null,
        adminNote: '',
        transactionId: walletTxRef.id,
        balanceBefore: walletBalance,
        balanceAfter,
      });

      transaction.set(walletTxRef, {
        userId: req.userId,
        amount: -amount,
        type: 'withdrawal_request',
        description: `Withdrawal requested to ${upiId}`,
        referenceId: requestId,
        withdrawalRequestId: requestId,
        status: 'pending',
        balanceBefore: walletBalance,
        balanceAfter,
        timestamp: FieldValue.serverTimestamp(),
      });

      transaction.set(duplicateRef, {
        userId: req.userId,
        amount,
        upiId: normalizeUpiId(upiId),
        requestId,
        createdAt: FieldValue.serverTimestamp(),
        expiresAt: new Date(now + DUPLICATE_REQUEST_WINDOW_MS),
      });
    });

    return res.status(201).json({
      success: true,
      message: 'Withdrawal request submitted. Admin payout is pending.',
      requestId,
    });
  } catch (error) {
    console.error('[withdrawals] request error:', error);
    return res.status(error.status || 400).json({
      success: false,
      error: error.message || 'Failed to submit withdrawal request.',
      redirect: error.redirect || '',
    });
  }
});

router.get('/history', async (req, res) => {
  try {
    const snapshot = await req.db
      .collection('withdrawRequests')
      .where('userId', '==', req.userId)
      .limit(50)
      .get();

    const requests = snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));

    return res.json({
      success: true,
      requests,
      data: requests,
      count: requests.length,
    });
  } catch (error) {
    console.error('[withdrawals] history error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch withdrawal history.',
    });
  }
});

module.exports = router;
