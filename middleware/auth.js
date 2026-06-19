'use strict';

const admin = require('firebase-admin');

async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization || '';

  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized',
      message: 'Missing Authorization header. Use: Bearer <token>.',
    });
  }

  try {
    const decoded = await admin.auth().verifyIdToken(authHeader.slice('Bearer '.length));

    req.user = {
      uid: decoded.uid,
      email: decoded.email || '',
      name: decoded.name || '',
    };
    req.userId = decoded.uid;
    req.userEmail = decoded.email || '';

    return next();
  } catch (error) {
    console.error('Auth error:', error.message);
    return res.status(401).json({
      success: false,
      error: 'Unauthorized',
      message: 'Invalid or expired token. Please login again.',
    });
  }
}

module.exports = authMiddleware;
