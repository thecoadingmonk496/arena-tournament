'use strict';

require('dotenv').config();

const path = require('path');
const express = require('express');
const cors = require('cors');
const admin = require('firebase-admin');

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

try {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: getFirebaseCredential() });
  }

  console.log('Firebase Admin initialized');
} catch (error) {
  console.error('Firebase Admin init failed:', error.message);

  if (process.env.VERCEL) {
    throw error;
  }

  process.exit(1);
}

try {
  const { v2: cloudinary } = require('cloudinary');
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });

  if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET) {
    console.log('Cloudinary configured');
  } else {
    console.warn('Cloudinary env vars not set; image uploads will use base64 fallback.');
  }
} catch (error) {
  console.warn('Cloudinary package unavailable; image uploads will use base64 fallback.');
}

const paymentRoutes = require('../routes/payment');

const app = express();
const db = admin.firestore();

const allowedOrigins = (process.env.CORS_ORIGIN || process.env.PUBLIC_BASE_URL || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error(`CORS blocked for origin: ${origin}`));
  },
  credentials: true,
}));

app.use((req, _res, next) => {
  req.db = db;
  next();
});

app.post('/api/payment/webhook', express.raw({ type: 'application/json' }), paymentRoutes.webhookHandler);

app.use(express.json({ limit: '12mb' }));
app.use(express.urlencoded({ extended: true, limit: '12mb' }));
app.use(express.static(path.join(__dirname, '../public')));

function attachDecodedUser(req, decoded) {
  req.user = {
    uid: decoded.uid,
    email: decoded.email || '',
    name: decoded.name || '',
  };
  req.userId = decoded.uid;
  req.userEmail = decoded.email || '';
}

async function optionalAuth(req, _res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return next();
  }

  try {
    const decoded = await admin.auth().verifyIdToken(authHeader.slice('Bearer '.length));
    attachDecodedUser(req, decoded);
  } catch (error) {
    console.warn('Ignoring invalid optional auth token:', error.message);
  }

  return next();
}

const authMiddleware = require('../middleware/auth');
const tournamentRoutes = require('../routes/tournaments');
const walletRoutes = require('../routes/wallet');
const withdrawalRoutes = require('../routes/withdrawals');
const userRoutes = require('../routes/user');
const resultsRoutes = require('../routes/results');
const adminRoutes = require('../routes/admin');
const notificationRoutes = require('../routes/notifications');
const sendRegistrationOtp = require('./send-registration-otp');
const verifyRegistrationOtp = require('./verify-registration-otp');
const sendResetOtp = require('./send-reset-otp');
const verifyResetOtp = require('./verify-reset-otp');
const sendEmailVerificationOtp = require('./send-email-verification-otp');
const verifyEmailOtp = require('./verify-email-otp');
const adminToggleUserStatus = require('./admin-toggle-user-status');

app.get('/api/health', (_req, res) => {
  res.json({
    success: true,
    message: 'Server is running',
    timestamp: new Date().toISOString(),
  });
});

app.post('/api/send-registration-otp', sendRegistrationOtp);
app.post('/api/verify-registration-otp', verifyRegistrationOtp);
app.post('/api/send-reset-otp', sendResetOtp);
app.post('/api/verify-reset-otp', verifyResetOtp);
app.post('/api/send-email-verification-otp', authMiddleware, sendEmailVerificationOtp);
app.post('/api/verify-email-otp', authMiddleware, verifyEmailOtp);
app.post('/api/admin-toggle-user-status', authMiddleware, adminToggleUserStatus);

app.use('/api/tournaments', (req, res, next) => {
  const isPublicTournamentGet =
    req.method === 'GET' &&
    (req.path === '/' || req.path === '' || /^\/[^/]+$/.test(req.path));

  if (isPublicTournamentGet) {
    return optionalAuth(req, res, next);
  }

  return authMiddleware(req, res, next);
}, tournamentRoutes);

app.use('/api/wallet', authMiddleware, walletRoutes);
app.use('/api/withdraw', authMiddleware, withdrawalRoutes);
app.use('/api/user', authMiddleware, userRoutes);
app.use('/api/results', authMiddleware, resultsRoutes);
app.use('/api/admin', authMiddleware, adminRoutes);
app.use('/api/notifications', authMiddleware, notificationRoutes);
// Payment route: Razorpay is disabled; serves manual UPI endpoints only.
app.use('/api/payment', authMiddleware, paymentRoutes);


app.use('/api/*', (req, res) => {
  res.status(404).json({
    success: false,
    error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
  });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error('[global error handler]', err);
  res.status(err.status || 500).json({
    success: false,
    error: err.message || 'Internal Server Error',
  });
});

const PORT = process.env.PORT || 3000;

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`Admin email: ${process.env.ADMIN_EMAIL || '(not set)'}`);
  });
}

module.exports = app;
