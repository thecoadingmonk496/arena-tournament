'use strict';

/**
 * routes/payment.js
 * Razorpay endpoints are DISABLED – manual UPI flow is used instead.
 * Active endpoints:
 *   POST /api/payment/upi-request   – submit a new coin purchase request
 *   GET  /api/payment/my-requests   – list the current user's purchase requests
 */

const express = require('express');
const admin = require('firebase-admin');

const router = express.Router();
const { FieldValue } = admin.firestore;

const ALLOWED_PACKAGES = Object.freeze({
  1000: { inr: 10, amountPaise: 1000 },
  2500: { inr: 25, amountPaise: 2500 },
  5000: { inr: 50, amountPaise: 5000 },
  10000: { inr: 100, amountPaise: 10000 },
});

function toCoinAmount(value) {
  const amount = Number(value);
  return Number.isInteger(amount) ? amount : 0;
}

function getPackage(coinAmount) {
  return ALLOWED_PACKAGES[toCoinAmount(coinAmount)] || null;
}

function getDb(req) {
  return req.db || admin.firestore();
}

function hasRazorpayConfig() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

function buildReceipt(userId, coinAmount) {
  return `${userId}_${coinAmount}`.slice(0, 40);
}

function safeCompare(expected, actual) {
  const expectedBuffer = Buffer.from(String(expected || ''), 'utf8');
  const actualBuffer = Buffer.from(String(actual || ''), 'utf8');

  if (expectedBuffer.length !== actualBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, actualBuffer);
}

function verifyPaymentSignature(orderId, paymentId, signature) {
  const expected = crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || '')
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  return safeCompare(expected, signature);
}

function verifyWebhookSignature(rawBody, signature) {
  const expected = crypto
    .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET || '')
    .update(rawBody)
    .digest('hex');

  return safeCompare(expected, signature);
}

function walletTransactionIdForOrder(orderId) {
  return `razorpay_${String(orderId).replace(/\//g, '_')}`;
}

function buildPurchaseTransactionDescription(coinAmount, orderId) {
  return `Purchased ${Number(coinAmount)} coins via Razorpay (Order: ${orderId})`;
}

function buildPurchaseTransactionData({
  userId,
  coinAmount,
  orderId,
  paymentId,
  source,
  inrAmount,
  amountPaise,
  balanceBefore,
  balanceAfter,
  timestamp,
}) {
  const data = {
    userId,
    amount: Number(coinAmount),
    type: 'purchase',
    description: buildPurchaseTransactionDescription(coinAmount, orderId),
    orderId,
    paymentId,
    timestamp,
    referenceId: paymentId,
    razorpayOrderId: orderId,
    razorpayPaymentId: paymentId,
    paymentProvider: 'razorpay',
    source: source || 'checkout',
    inrAmount: Number(inrAmount || 0),
    amountPaise: Number(amountPaise || 0),
  };

  if (balanceBefore !== undefined) {
    data.balanceBefore = Number(balanceBefore);
  }

  if (balanceAfter !== undefined) {
    data.balanceAfter = Number(balanceAfter);
  }

  return data;
}

function assertMatchingWalletTransaction(snapshot, { userId, orderId, paymentId, coinAmount }) {
  if (!snapshot || !snapshot.exists) return;

  const data = snapshot.data() || {};
  if (data.userId && data.userId !== userId) {
    throw new Error('Payment order already has a wallet transaction for a different user.');
  }
  if (data.orderId && data.orderId !== orderId) {
    throw new Error('Payment order already has a mismatched wallet transaction.');
  }
  if (data.paymentId && data.paymentId !== paymentId) {
    throw new Error('Payment order already has a wallet transaction for a different payment.');
  }
  if (data.amount !== undefined && Number(data.amount) !== Number(coinAmount)) {
    throw new Error('Payment order already has a wallet transaction with a different coin amount.');
  }
}

async function createRazorpayOrder({ amountPaise, coinAmount, inrAmount, userId, userEmail }) {
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt: buildReceipt(userId, coinAmount),
      payment_capture: 1,
      notes: {
        userId,
        userEmail: userEmail || '',
        coinAmount: String(coinAmount),
        inrAmount: String(inrAmount),
      },
    }),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message = data.error && data.error.description
      ? data.error.description
      : 'Could not create Razorpay order.';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  return data;
}

async function creditCoinsForPayment({
  db,
  userId,
  userEmail,
  coinAmount,
  inrAmount,
  amountPaise,
  orderId,
  paymentId,
  source,
}) {
  if (!userId || !orderId || !paymentId || !getPackage(coinAmount)) {
    throw new Error('Invalid payment credit request.');
  }

  const userRef = db.collection('users').doc(userId);
  const paymentRef = db.collection('razorpayPayments').doc(paymentId);
  const orderRef = db.collection('razorpayOrders').doc(orderId);
  const walletTransactionRef = db.collection('walletTransactions').doc(walletTransactionIdForOrder(orderId));
  const existingWalletTransactionQuery = db
    .collection('walletTransactions')
    .where('orderId', '==', orderId)
    .limit(1);

  return db.runTransaction(async (transaction) => {
    const [
      userSnapshot,
      paymentSnapshot,
      orderSnapshot,
      walletTransactionSnapshot,
      existingWalletTransactionSnapshot,
    ] = await Promise.all([
      transaction.get(userRef),
      transaction.get(paymentRef),
      transaction.get(orderRef),
      transaction.get(walletTransactionRef),
      transaction.get(existingWalletTransactionQuery),
    ]);

    if (!orderSnapshot.exists) {
      throw new Error('Razorpay order was not found.');
    }

    const order = orderSnapshot.data() || {};
    if (order.userId !== userId) {
      throw new Error('Payment order does not belong to this user.');
    }
    if (Number(order.coinAmount) !== Number(coinAmount)) {
      throw new Error('Payment coin amount does not match the order.');
    }
    if (amountPaise && Number(order.amountPaise) !== Number(amountPaise)) {
      throw new Error('Payment amount does not match the order.');
    }

    const existingWalletTransaction = walletTransactionSnapshot.exists
      ? walletTransactionSnapshot
      : existingWalletTransactionSnapshot.docs[0];
    assertMatchingWalletTransaction(existingWalletTransaction, {
      userId,
      orderId,
      paymentId,
      coinAmount,
    });

    if (paymentSnapshot.exists) {
      const payment = paymentSnapshot.data() || {};
      if (payment.userId !== userId || payment.orderId !== orderId || Number(payment.coinAmount) !== Number(coinAmount)) {
        throw new Error('Payment was already processed for a different order.');
      }

      if (!existingWalletTransaction) {
        transaction.set(walletTransactionRef, buildPurchaseTransactionData({
          userId,
          coinAmount,
          orderId,
          paymentId,
          source: source || payment.source,
          inrAmount: inrAmount || payment.inrAmount || order.inrAmount,
          amountPaise: amountPaise || payment.amountPaise || order.amountPaise,
          timestamp: FieldValue.serverTimestamp(),
        }));

        transaction.set(paymentRef, {
          creditedTransactionId: walletTransactionRef.id,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });

        return {
          alreadyProcessed: true,
          repairedTransaction: true,
          transactionId: walletTransactionRef.id,
        };
      }

      return {
        alreadyProcessed: true,
        transactionId: existingWalletTransaction.id,
      };
    }

    if (existingWalletTransaction) {
      const timestamp = FieldValue.serverTimestamp();
      transaction.set(paymentRef, {
        userId,
        userEmail: userEmail || order.userEmail || '',
        coinAmount: Number(coinAmount),
        inrAmount: Number(inrAmount || order.inrAmount || 0),
        amountPaise: Number(amountPaise || order.amountPaise || 0),
        orderId,
        paymentId,
        source: source || 'checkout',
        status: 'captured',
        creditedTransactionId: existingWalletTransaction.id,
        createdAt: timestamp,
      });

      transaction.set(orderRef, {
        status: 'paid',
        paymentId,
        paidAt: timestamp,
        updatedAt: timestamp,
      }, { merge: true });

      return {
        alreadyProcessed: true,
        transactionId: existingWalletTransaction.id,
      };
    }

    const userData = userSnapshot.exists ? userSnapshot.data() || {} : {};
    const currentBalance = Number(userData.walletBalance || 0);
    const nextBalance = currentBalance + Number(coinAmount);
    const timestamp = FieldValue.serverTimestamp();

    transaction.set(userRef, {
      uid: userId,
      email: userData.email || userEmail || order.userEmail || '',
      walletBalance: nextBalance,
      updatedAt: timestamp,
      createdAt: userData.createdAt || timestamp,
    }, { merge: true });

    transaction.set(walletTransactionRef, buildPurchaseTransactionData({
      userId,
      coinAmount,
      orderId,
      paymentId,
      source: source || 'checkout',
      inrAmount: Number(inrAmount || order.inrAmount || 0),
      amountPaise: Number(amountPaise || order.amountPaise || 0),
      balanceBefore: currentBalance,
      balanceAfter: nextBalance,
      timestamp,
    }));

    transaction.set(paymentRef, {
      userId,
      userEmail: userEmail || order.userEmail || '',
      coinAmount: Number(coinAmount),
      inrAmount: Number(inrAmount || order.inrAmount || 0),
      amountPaise: Number(amountPaise || order.amountPaise || 0),
      orderId,
      paymentId,
      source: source || 'checkout',
      status: 'captured',
      creditedTransactionId: walletTransactionRef.id,
      createdAt: timestamp,
    });

    transaction.set(orderRef, {
      status: 'paid',
      paymentId,
      paidAt: timestamp,
      updatedAt: timestamp,
    }, { merge: true });

    return {
      alreadyProcessed: false,
      transactionId: walletTransactionRef.id,
    };
  });
}

router.post('/create-order', (_req, res) => {
  res.status(501).json({ success: false, error: 'Razorpay is disabled. Use manual UPI payment.' });
});

router.post('/verify-payment', (_req, res) => {
  res.status(501).json({ success: false, error: 'Razorpay is disabled. Use manual UPI payment.' });
});

router.post('/webhook', (_req, res) => {
  res.status(501).json({ success: false, error: 'Razorpay webhook is disabled.' });
});

// ── getDb helper (already declared above, kept for reference) ─────────────
// The ALLOWED_PACKAGES and getDb are declared at the top of this file.

/**
 * POST /api/payment/upi-request
 * Body: { coinAmount, inrAmount, transactionId?, senderUpiId, screenshotBase64, screenshotMime }
 * Creates a coinPurchaseRequests document with status 'pending'.
 * Screenshot is stored as a base64 data-URI (Cloudinary upload attempted if configured).
 */
router.post('/upi-request', async (req, res) => {
  const { FieldValue } = admin.firestore;

  const coinAmount   = Number(req.body.coinAmount) || 0;
  const inrAmount    = Number(req.body.inrAmount)  || 0;
  const transactionId = String(req.body.transactionId || '').trim().slice(0, 50);
  const senderUpiId  = String(req.body.senderUpiId  || '').trim().slice(0, 100);
  const b64          = req.body.screenshotBase64 || '';
  const mime         = req.body.screenshotMime   || 'image/jpeg';

  if (!ALLOWED_PACKAGES[coinAmount]) {
    return res.status(400).json({ success: false, error: 'Invalid coin package. Allowed: 1000, 2500, 5000, 10000.' });
  }
  if (!senderUpiId) {
    return res.status(400).json({ success: false, error: 'Your UPI ID is required.' });
  }
  if (!b64) {
    return res.status(400).json({ success: false, error: 'Payment screenshot is required.' });
  }

  // Basic size check (~5 MB in base64)
  if (b64.length > 7 * 1024 * 1024) {
    return res.status(400).json({ success: false, error: 'Screenshot is too large (max 5 MB).' });
  }

  const db = getDb(req);

  const userDoc = await db.collection('users').doc(req.userId).get();
  if (userDoc.exists && userDoc.data().disabled === true) {
    return res.status(403).json({ success: false, error: 'Account deactivated' });
  }

  // Check for a duplicate pending request for the same user + package (rate-limit)
  const existing = await db.collection('coinPurchaseRequests')
    .where('userId', '==', req.userId)
    .where('status', '==', 'pending')
    .where('coinAmount', '==', coinAmount)
    .limit(1).get().catch(() => null);

  if (existing && !existing.empty) {
    return res.status(409).json({
      success: false,
      error: 'You already have a pending request for this package. Please wait for admin approval.',
    });
  }

  // Attempt Cloudinary upload; fall back to base64 data URI
  let screenshotUrl = `data:${mime};base64,${b64}`;
  try {
    const { v2: cloudinary } = require('cloudinary');
    if (process.env.CLOUDINARY_CLOUD_NAME) {
      const result = await cloudinary.uploader.upload(`data:${mime};base64,${b64}`, {
        folder: 'ff-arena/payment-screenshots',
        resource_type: 'image',
        public_id: `${req.userId}_${coinAmount}_${Date.now()}`,
      });
      screenshotUrl = result.secure_url;
    }
  } catch (uploadErr) {
    console.warn('[payment] Cloudinary upload failed, using base64 fallback:', uploadErr.message);
  }

  try {
    const docRef = await db.collection('coinPurchaseRequests').add({
      userId:        req.userId,
      userEmail:     req.userEmail || '',
      coinAmount,
      coinsRequested: coinAmount,
      inrAmount,
      paymentMethod: 'UPI',
      transactionId: transactionId || null,
      senderUpiId,
      screenshotUrl,
      paymentScreenshotUrl: screenshotUrl,
      status:    'pending',
      createdAt: FieldValue.serverTimestamp(),
    });

    return res.status(201).json({
      success: true,
      message: 'Payment proof submitted. Coins will be added within 6 hours after admin approval.',
      requestId: docRef.id,
    });
  } catch (err) {
    console.error('[payment] upi-request error:', err);
    return res.status(500).json({ success: false, error: 'Failed to submit payment request.' });
  }
});

/**
 * GET /api/payment/my-requests
 * Returns the current user's coin purchase requests, newest first.
 */
router.get('/my-requests', async (req, res) => {
  try {
    const snap = await getDb(req)
      .collection('coinPurchaseRequests')
      .where('userId', '==', req.userId)
      .orderBy('createdAt', 'desc')
      .limit(20)
      .get();

    const requests = snap.docs.map((doc) => {
      const d = doc.data();
      return {
        id: doc.id,
        coinAmount:     d.coinAmount || d.coinsRequested || 0,
        coinsRequested: d.coinsRequested || d.coinAmount || 0,
        inrAmount:      d.inrAmount || 0,
        transactionId:  d.transactionId || '',
        senderUpiId:    d.senderUpiId || '',
        status:         d.status || 'pending',
        createdAt:      d.createdAt && typeof d.createdAt.toMillis === 'function'
          ? d.createdAt.toMillis() : (d.createdAt || 0),
      };
    });

    return res.json({ success: true, requests, data: requests });
  } catch (err) {
    console.error('[payment] my-requests error:', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch your purchase requests.' });
  }
});

module.exports = router;
module.exports.webhookHandler = (_req, res) => {
  res.status(501).json({ success: false, error: 'Razorpay webhook is disabled.' });
};
module.exports.ALLOWED_PACKAGES = ALLOWED_PACKAGES;

