'use strict';

const express = require('express');
const multer = require('multer');
const path = require('path');
const { Readable } = require('stream');
const admin = require('firebase-admin');
const { validateProfileFields, missingProfileFields } = require('./user');

const router = express.Router();
const { FieldValue } = admin.firestore;
const WELCOME_BONUS = 100;
const BASE64_LIMIT_BYTES = 750 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    const allowedExtensions = ['.png', '.jpg', '.jpeg', '.webp'];
    const extension = path.extname(file.originalname || '').toLowerCase();

    if (!file.mimetype.startsWith('image/') || !allowedExtensions.includes(extension)) {
      return cb(new Error('Only PNG, JPG, JPEG, or WEBP images are allowed.'));
    }

    return cb(null, true);
  },
});

function hasCloudinaryConfig() {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
  );
}

function uploadToCloudinary(buffer, options) {
  return new Promise((resolve, reject) => {
    let cloudinary;
    try {
      cloudinary = require('cloudinary').v2;
    } catch (error) {
      return reject(new Error('Cloudinary is not installed.'));
    }

    const stream = cloudinary.uploader.upload_stream(options, (error, result) => {
      if (error) return reject(error);
      return resolve(result.secure_url);
    });

    const readable = new Readable();
    readable.push(buffer);
    readable.push(null);
    readable.pipe(stream);
    return null;
  });
}

async function storeImage(buffer, mimeType, folder, publicId) {
  if (hasCloudinaryConfig()) {
    return uploadToCloudinary(buffer, {
      folder,
      public_id: publicId,
      resource_type: 'image',
      quality: 'auto:good',
    });
  }

  if (buffer.length > BASE64_LIMIT_BYTES) {
    throw new Error('Cloudinary is not configured. Please upload an image under 750 KB.');
  }

  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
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

router.post('/register', async (req, res) => {
  const uid = req.userId;
  const email = req.userEmail;
  const name = String(req.body.name || '').trim();
  const gameId = String(req.body.gameId || '').trim();
  let profileFields;

  if (!name || !gameId) {
    return res.status(400).json({ success: false, error: 'Name and Game ID are required.' });
  }

  try {
    profileFields = validateProfileFields(req.body || {});
  } catch (error) {
    return res.status(error.status || 400).json({
      success: false,
      error: error.message,
      errors: error.errors || {},
    });
  }

  try {
    const authUser = await admin.auth().getUser(uid);

    if (!authUser.emailVerified) {
      return res.status(403).json({
        success: false,
        error: 'Email not verified',
        redirect: '/verify-email.html',
      });
    }

    const userRef = req.db.collection('users').doc(uid);
    let created = false;

    await req.db.runTransaction(async (transaction) => {
      const existing = await transaction.get(userRef);
      if (existing.exists) {
        transaction.set(userRef, {
          uid,
          email,
          name,
          gameId,
          ...profileFields,
          emailVerified: true,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return;
      }

      created = true;

      transaction.set(userRef, {
        uid,
        email,
        name,
        gameId,
        ...profileFields,
        walletBalance: WELCOME_BONUS,
        bonusCredited: true,
        emailVerified: true,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      transaction.set(req.db.collection('walletTransactions').doc(), {
        userId: uid,
        amount: WELCOME_BONUS,
        type: 'credit',
        description: 'Welcome bonus (email verified)',
        referenceId: 'email_verification',
        timestamp: FieldValue.serverTimestamp(),
      });
    });

    return res.json({
      success: true,
      message: created
        ? `Account ready. ${WELCOME_BONUS} free coins added.`
        : 'Account profile updated.',
    });
  } catch (error) {
    console.error('[wallet] register error:', error);
    return res.status(500).json({ success: false, error: 'Registration failed.' });
  }
});

router.get('/balance', async (req, res) => {
  try {
    const userDoc = await req.db.collection('users').doc(req.userId).get();

    if (!userDoc.exists) {
      return res.json({
        success: true,
        balance: 0,
        name: '',
        gameId: '',
        email: req.userEmail || '',
      });
    }

    const data = userDoc.data();
    return res.json({
      success: true,
      balance: toNumber(data.walletBalance, 0),
      name: data.name || '',
      gameId: data.gameId || '',
      gamingUid: data.gamingUid || '',
      gmail: data.gmail || '',
      mobile: data.mobile || '',
      email: data.email || req.userEmail || '',
      emailVerified: Boolean(data.emailVerified),
      bonusCredited: Boolean(data.bonusCredited),
      profileComplete: missingProfileFields(data).length === 0,
      missingFields: missingProfileFields(data),
    });
  } catch (error) {
    console.error('[wallet] balance error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch wallet balance.' });
  }
});

router.post('/topup-request', upload.single('paymentScreenshot'), async (req, res) => {
  try {
    const coinsRequested = Math.floor(toNumber(req.body.coinsRequested));
    const inrAmount = toNumber(req.body.inrAmount);
    const paymentMethod = String(req.body.paymentMethod || 'UPI').trim();
    const transactionId = String(req.body.transactionId || '').trim();

    if (!coinsRequested || !inrAmount || !req.file) {
      return res.status(400).json({
        success: false,
        error: 'Coins, INR amount, and payment screenshot are required.',
      });
    }

    if (!/^[0-9]{1,12}$/.test(transactionId)) {
      return res.status(400).json({
        success: false,
        error: 'Transaction ID is required and must contain only numbers, up to 12 digits.',
      });
    }
    if (coinsRequested <= 0 || inrAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Coin and INR amounts must be positive.' });
    }

    const screenshotUrl = await storeImage(
      req.file.buffer,
      req.file.mimetype,
      'ff-tournaments/payment-proofs',
      `${req.userId}_${Date.now()}`
    );

    const userDoc = await req.db.collection('users').doc(req.userId).get();
    const userData = userDoc.exists ? userDoc.data() : {};
    const docRef = await req.db.collection('coinPurchaseRequests').add({
      userId: req.userId,
      userEmail: req.userEmail || userData.email || '',
      userName: userData.name || '',
      coinsRequested,
      inrAmount,
      paymentMethod,
      transactionId,
      paymentScreenshotUrl: screenshotUrl,
      status: 'pending',
      createdAt: FieldValue.serverTimestamp(),
      requestedAt: FieldValue.serverTimestamp(),
      approvedAt: null,
      approvedBy: null,
      adminNote: '',
    });

    return res.status(201).json({
      success: true,
      message: 'Purchase request submitted. Admin verification is pending.',
      requestId: docRef.id,
    });
  } catch (error) {
    console.error('[wallet] topup request error:', error);
    return res.status(400).json({ success: false, error: error.message || 'Failed to submit request.' });
  }
});

router.get('/transactions', async (req, res) => {
  try {
    const snapshot = await req.db
      .collection('walletTransactions')
      .where('userId', '==', req.userId)
      .get();

    const transactions = snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => timestampToMillis(b.timestamp) - timestampToMillis(a.timestamp))
      .slice(0, 50);

    return res.json({ success: true, transactions, data: transactions });
  } catch (error) {
    console.error('[wallet] transactions error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch wallet transactions.',
      transactions: [],
      data: [],
    });
  }
});

router.get('/purchase-history', async (req, res) => {
  try {
    const snapshot = await req.db
      .collection('coinPurchaseRequests')
      .where('userId', '==', req.userId)
      .get();

    const requests = snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => timestampToMillis(b.requestedAt) - timestampToMillis(a.requestedAt))
      .slice(0, 50);

    return res.json({ success: true, requests, data: requests });
  } catch (error) {
    console.error('[wallet] purchase history error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to load purchase history.',
      requests: [],
      data: [],
    });
  }
});

router.use((error, _req, res, _next) => {
  if (error.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ success: false, error: 'File too large. Max size is 5 MB.' });
  }

  return res.status(400).json({ success: false, error: error.message || 'Wallet request failed.' });
});

module.exports = router;
