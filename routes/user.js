'use strict';

const express = require('express');
const admin = require('firebase-admin');

const router = express.Router();
const { FieldValue } = admin.firestore;

const GAMING_UID_REGEX = /^[a-zA-Z0-9]{8,20}$/;
const GMAIL_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9.]*@gmail\.com$/;
const MOBILE_REGEX = /^(?:\+91)?([6-9]\d{9})$/;

function normalizeMobile(value) {
  const raw = String(value || '').trim().replace(/[\s-]/g, '');
  const match = raw.match(MOBILE_REGEX);
  return match ? match[1] : '';
}

function validateProfileFields(body) {
  const gamingUid = String(body.gamingUid || '').trim();
  const gmail = String(body.gmail || '').trim().toLowerCase();
  const mobile = normalizeMobile(body.mobile);
  const errors = {};

  if (!GAMING_UID_REGEX.test(gamingUid)) {
    errors.gamingUid = 'Gaming UID must be alphanumeric and 8-20 characters.';
  }

  if (!GMAIL_REGEX.test(gmail)) {
    errors.gmail = 'Enter a valid Gmail address ending with @gmail.com.';
  }

  if (!mobile) {
    errors.mobile = 'Enter a valid 10-digit Indian mobile number.';
  }

  if (Object.keys(errors).length) {
    const error = new Error('Please fix the highlighted profile fields.');
    error.status = 400;
    error.errors = errors;
    throw error;
  }

  return { gamingUid, gmail, mobile };
}

function missingProfileFields(user) {
  const data = user || {};
  return ['gamingUid', 'gmail', 'mobile'].filter((field) => {
    return !String(data[field] || '').trim();
  });
}

function hasRequiredProfileFields(user) {
  return missingProfileFields(user).length === 0;
}

function serializeProfile(doc, fallbackEmail, authEmailVerified) {
  const data = doc && doc.exists ? doc.data() : {};
  const missingFields = missingProfileFields(data);

  return {
    uid: data.uid || '',
    email: data.email || fallbackEmail || '',
    name: data.name || '',
    gameId: data.gameId || '',
    gamingUid: data.gamingUid || '',
    gmail: data.gmail || '',
    mobile: data.mobile || '',
    walletBalance: Number(data.walletBalance || 0),
    emailVerified: Boolean(data.emailVerified || authEmailVerified),
    bonusCredited: Boolean(data.bonusCredited),
    profileComplete: missingFields.length === 0,
    missingFields,
  };
}

router.get('/profile', async (req, res) => {
  try {
    const userDoc = await req.db.collection('users').doc(req.userId).get();

    if (!userDoc.exists) {
      return res.status(404).json({
        success: false,
        error: 'User profile not found. Please register again.',
      });
    }

    const authUser = await admin.auth().getUser(req.userId).catch(() => null);

    return res.json({
      success: true,
      profile: serializeProfile(userDoc, req.userEmail, authUser && authUser.emailVerified),
    });
  } catch (error) {
    console.error('[user] profile fetch error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch profile.',
    });
  }
});

router.put('/profile', async (req, res) => {
  try {
    const profileFields = validateProfileFields(req.body || {});
    const userRef = req.db.collection('users').doc(req.userId);
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      return res.status(404).json({
        success: false,
        error: 'User profile not found. Please register again.',
      });
    }

    await userRef.update({
      ...profileFields,
      updatedAt: FieldValue.serverTimestamp(),
    });

    const updatedDoc = await userRef.get();

    const authUser = await admin.auth().getUser(req.userId).catch(() => null);

    return res.json({
      success: true,
      message: 'Profile updated.',
      profile: serializeProfile(updatedDoc, req.userEmail, authUser && authUser.emailVerified),
    });
  } catch (error) {
    console.error('[user] profile update error:', error);
    return res.status(error.status || 400).json({
      success: false,
      error: error.message || 'Failed to update profile.',
      errors: error.errors || {},
    });
  }
});

module.exports = router;
module.exports.validateProfileFields = validateProfileFields;
module.exports.hasRequiredProfileFields = hasRequiredProfileFields;
module.exports.missingProfileFields = missingProfileFields;
