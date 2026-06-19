'use strict';

const admin = require('firebase-admin');

// Ensure firebase admin is initialized
if (!admin.apps.length) {
  // If this function is run as a standalone serverless function, it might need init.
  // We assume api/index.js already initialized it, but just in case:
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccount) {
    let parsed;
    try {
      parsed = JSON.parse(serviceAccount);
      if (parsed.private_key) parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      admin.initializeApp({ credential: admin.credential.cert(parsed) });
    } catch (e) {
      console.error('Failed to parse service account', e);
    }
  }
}

function adminEmails() {
  return (process.env.ADMIN_EMAIL || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

function isAdminEmail(email) {
  return Boolean(email && adminEmails().includes(String(email).toLowerCase()));
}

module.exports = async function adminToggleUserStatus(req, res) {
  try {
    // We expect req.userEmail from authMiddleware
    if (!isAdminEmail(req.userEmail)) {
      return res.status(403).json({ success: false, error: 'Forbidden: admin access only.' });
    }

    const { userId, disabled } = req.body;
    if (!userId) {
      return res.status(400).json({ success: false, error: 'User ID is required.' });
    }

    const db = admin.firestore();
    const userRef = db.collection('users').doc(userId);
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      return res.status(404).json({ success: false, error: 'User not found in Firestore.' });
    }

    const updates = {
      disabled: Boolean(disabled),
    };

    if (disabled) {
      updates.disabledAt = admin.firestore.FieldValue.serverTimestamp();
    }

    await userRef.update(updates);

    // Note: We deliberately do NOT call admin.auth().deleteUser(userId)
    // The user's Auth record remains intact, but their Firestore doc is marked as disabled.

    return res.json({ success: true, message: `User ${disabled ? 'deactivated' : 'reactivated'} successfully.` });
  } catch (error) {
    console.error('[admin] toggle user status error:', error);
    return res.status(500).json({ success: false, error: 'Failed to toggle user status.' });
  }
};
