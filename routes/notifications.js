'use strict';

/**
 * routes/notifications.js
 * ─────────────────────────────────────────────────────────────────────────────
 * GET  /api/notifications           – list user's notifications (latest 50)
 * PUT  /api/notifications/:id/read  – mark a single notification as read
 * PUT  /api/notifications/read-all  – mark all as read
 *
 * Internal helper exported for use by other routes:
 *   createNotification(db, { userId, title, message, type })
 *   broadcastNotification(db, { title, message, type })   ← for announcements
 */

const express = require('express');
const admin = require('firebase-admin');

const router = express.Router();
const { FieldValue } = admin.firestore;

// ── Helpers ───────────────────────────────────────────────────────────────────

function timestampMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value._seconds) return value._seconds * 1000;
  return new Date(value).getTime() || 0;
}

/**
 * Create a per-user notification document.
 * Called internally by admin routes when approving purchases, paying
 * withdrawals, or creating tournaments.
 *
 * @param {FirebaseFirestore.Firestore} db
 * @param {{ userId: string, title: string, message: string, type: string }} opts
 */
async function createNotification(db, { userId, title, message, type }) {
  if (!userId || !title || !message) {
    console.warn('[notifications] createNotification called with missing fields', { userId, title, message, type });
    return null;
  }

  const ref = await db.collection('notifications').add({
    userId,
    title: String(title),
    message: String(message),
    type: String(type || 'general'),
    read: false,
    createdAt: FieldValue.serverTimestamp(),
  });

  return ref.id;
}

/**
 * Create a global announcement visible to all users.
 * Stored as a single doc with userId = '__broadcast__'.
 * The frontend queries for userId == currentUser.uid OR userId == '__broadcast__'.
 *
 * @param {FirebaseFirestore.Firestore} db
 * @param {{ title: string, message: string, type: string }} opts
 */
async function broadcastNotification(db, { title, message, type }) {
  if (!title || !message) {
    console.warn('[notifications] broadcastNotification called with missing fields', { title, message });
    return null;
  }

  const ref = await db.collection('notifications').add({
    userId: '__broadcast__',
    title: String(title),
    message: String(message),
    type: String(type || 'announcement'),
    read: false,
    createdAt: FieldValue.serverTimestamp(),
  });

  return ref.id;
}

// ── Routes ────────────────────────────────────────────────────────────────────

/**
 * GET /api/notifications
 * Returns up to 50 notifications for the authenticated user,
 * including global broadcast announcements, newest first.
 */
router.get('/', async (req, res) => {
  try {
    const userId = req.userId;

    // Query user-specific notifications
    const [userSnap, broadcastSnap] = await Promise.all([
      req.db
        .collection('notifications')
        .where('userId', '==', userId)
        .orderBy('createdAt', 'desc')
        .limit(50)
        .get(),
      req.db
        .collection('notifications')
        .where('userId', '==', '__broadcast__')
        .orderBy('createdAt', 'desc')
        .limit(20)
        .get(),
    ]);

    const toItem = (doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        ...data,
        createdAt: timestampMillis(data.createdAt),
      };
    };

    const notifications = [
      ...userSnap.docs.map(toItem),
      ...broadcastSnap.docs.map(toItem),
    ].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50);

    const unreadCount = notifications.filter((n) => !n.read).length;

    return res.json({
      success: true,
      notifications,
      unreadCount,
    });
  } catch (error) {
    console.error('[notifications] list error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch notifications.' });
  }
});

/**
 * PUT /api/notifications/read-all
 * Marks all of the user's unread notifications as read.
 * Must be registered BEFORE /:id/read to avoid route collision.
 */
router.put('/read-all', async (req, res) => {
  try {
    const userId = req.userId;
    const snap = await req.db
      .collection('notifications')
      .where('userId', '==', userId)
      .where('read', '==', false)
      .get();

    if (snap.empty) {
      return res.json({ success: true, updated: 0 });
    }

    const batch = req.db.batch();
    snap.docs.forEach((doc) => {
      batch.update(doc.ref, { read: true, readAt: FieldValue.serverTimestamp() });
    });
    await batch.commit();

    return res.json({ success: true, updated: snap.size });
  } catch (error) {
    console.error('[notifications] read-all error:', error);
    return res.status(500).json({ success: false, error: 'Failed to mark notifications as read.' });
  }
});

/**
 * PUT /api/notifications/:id/read
 * Marks a single notification as read.
 * Only allows the owning user (or broadcast notifications) to be marked.
 */
router.put('/:id/read', async (req, res) => {
  try {
    const docRef = req.db.collection('notifications').doc(req.params.id);
    const doc = await docRef.get();

    if (!doc.exists) {
      return res.status(404).json({ success: false, error: 'Notification not found.' });
    }

    const data = doc.data();
    // Security: only owner (or broadcast) can mark read
    if (data.userId !== req.userId && data.userId !== '__broadcast__') {
      return res.status(403).json({ success: false, error: 'Forbidden.' });
    }

    await docRef.update({ read: true, readAt: FieldValue.serverTimestamp() });
    return res.json({ success: true });
  } catch (error) {
    console.error('[notifications] mark-read error:', error);
    return res.status(500).json({ success: false, error: 'Failed to mark notification as read.' });
  }
});

module.exports = router;
module.exports.createNotification = createNotification;
module.exports.broadcastNotification = broadcastNotification;
