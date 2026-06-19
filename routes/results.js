'use strict';

const express = require('express');
const multer = require('multer');
const admin = require('firebase-admin');

const router = express.Router();
const { FieldValue } = admin.firestore;
const BASE64_LIMIT_BYTES = 750 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('Only image files are allowed.'), false);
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

function uploadToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    let cloudinary;
    try {
      cloudinary = require('cloudinary').v2;
    } catch (error) {
      return reject(new Error('Cloudinary is not installed.'));
    }

    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'ff-tournaments/results',
        resource_type: 'image',
        quality: 'auto:good',
      },
      (error, result) => {
        if (error) return reject(error);
        return resolve(result.secure_url);
      }
    );

    stream.end(buffer);
    return null;
  });
}

async function storeScreenshot(file) {
  if (hasCloudinaryConfig()) {
    return uploadToCloudinary(file.buffer);
  }

  if (file.buffer.length > BASE64_LIMIT_BYTES) {
    throw new Error('Cloudinary is not configured. Please upload an image under 750 KB.');
  }

  return `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
}

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function timestampMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value._seconds === 'number') return value._seconds * 1000;
  if (typeof value.seconds === 'number') return value.seconds * 1000;

  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeSubmission(doc, tournamentNameById) {
  const data = doc.data() || {};
  const tournamentName = data.tournamentName ||
    tournamentNameById.get(data.tournamentId) ||
    'Tournament';
  const prizeAmount = toNumber(data.prizeAmount ?? data.reward, 0);

  return {
    id: doc.id,
    tournamentId: data.tournamentId || '',
    tournamentName,
    screenshotUrl: data.screenshotUrl || '',
    rank: data.rank ?? null,
    prizeAmount,
    reward: prizeAmount,
    verified: Boolean(data.verified || data.status === 'verified'),
    winner: Boolean(data.winner),
    status: data.status || 'pending',
    kills: toNumber(data.kills, 0),
    placement: toNumber(data.placement, 0),
    submittedAt: data.submittedAt || null,
  };
}

async function getTournamentNames(db, submissions) {
  const tournamentIds = Array.from(new Set(
    submissions
      .map((doc) => (doc.data() || {}).tournamentId)
      .filter(Boolean)
  ));

  if (!tournamentIds.length) {
    return new Map();
  }

  const refs = tournamentIds.map((id) => db.collection('tournaments').doc(id));
  const docs = await db.getAll(...refs);
  return new Map(docs.map((doc) => {
    const data = doc.exists ? doc.data() || {} : {};
    return [doc.id, data.name || 'Tournament'];
  }));
}

async function hasJoinedTournament(db, tournamentId, userId) {
  const registrationId = `${tournamentId}_${userId}`;
  const [directDoc, legacySnap, participantDoc] = await Promise.all([
    db.collection('tournamentRegistrations').doc(registrationId).get(),
    db.collection('tournamentRegistrations')
      .where('tournamentId', '==', tournamentId)
      .where('userId', '==', userId)
      .limit(1)
      .get(),
    db.collection('tournaments').doc(tournamentId).collection('participants').doc(userId).get(),
  ]);

  return directDoc.exists || !legacySnap.empty || participantDoc.exists;
}

async function submitResult(req, res) {
  try {
    const db = req.db;
    const tournamentId = String(req.body.tournamentId || '').trim();
    const kills = Math.max(0, Math.floor(toNumber(req.body.kills, 0)));
    const placement = Math.max(0, Math.floor(toNumber(req.body.placement, 0)));

    if (!tournamentId) {
      return res.status(400).json({ success: false, error: 'Tournament is required.' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Result screenshot is required.' });
    }

    const tournamentDoc = await db.collection('tournaments').doc(tournamentId).get();
    if (!tournamentDoc.exists) {
      return res.status(404).json({ success: false, error: 'Tournament not found.' });
    }

    const joined = await hasJoinedTournament(db, tournamentId, req.userId);
    if (!joined) {
      return res.status(403).json({ success: false, error: 'You have not joined this tournament.' });
    }

    const duplicateSnap = await db
      .collection('submissions')
      .where('tournamentId', '==', tournamentId)
      .where('userId', '==', req.userId)
      .limit(1)
      .get();

    if (!duplicateSnap.empty) {
      return res.status(409).json({ success: false, error: 'You have already submitted a result for this tournament.' });
    }

    const [screenshotUrl, userDoc] = await Promise.all([
      storeScreenshot(req.file),
      db.collection('users').doc(req.userId).get(),
    ]);

    const tournament = tournamentDoc.data();
    const user = userDoc.exists ? userDoc.data() : {};
    const submission = {
      tournamentId,
      tournamentName: tournament.name || 'Tournament',
      userId: req.userId,
      userEmail: req.userEmail || user.email || '',
      userName: user.name || '',
      userGameId: user.gameId || '',
      kills,
      placement,
      screenshotUrl,
      status: 'pending',
      rank: null,
      winner: false,
      paymentSent: false,
      reward: 0,
      adminNote: '',
      submittedAt: FieldValue.serverTimestamp(),
      verifiedAt: null,
      verifiedBy: null,
    };

    const docRef = await db.collection('submissions').add(submission);

    return res.status(201).json({
      success: true,
      message: 'Result submitted. Admin verification is pending.',
      submissionId: docRef.id,
    });
  } catch (error) {
    console.error('[results] submit error:', error);
    return res.status(400).json({ success: false, error: error.message || 'Failed to submit result.' });
  }
}

router.post('/submit', upload.single('screenshot'), submitResult);
router.post('/', upload.single('screenshot'), submitResult);

router.get('/my', async (req, res) => {
  try {
    if (!req.userId) {
      return res.status(401).json({
        success: false,
        error: 'Login required.',
        submissions: [],
        data: [],
      });
    }

    const db = req.db || admin.firestore();
    const snapshot = await db
      .collection('submissions')
      .where('userId', '==', req.userId)
      .get();

    if (snapshot.empty) {
      return res.json({ success: true, submissions: [], data: [] });
    }

    const sortedDocs = snapshot.docs
      .slice()
      .sort((a, b) => timestampMillis((b.data() || {}).submittedAt) - timestampMillis((a.data() || {}).submittedAt))
      .slice(0, 50);
    const tournamentNameById = await getTournamentNames(db, sortedDocs);
    const submissions = sortedDocs.map((doc) => normalizeSubmission(doc, tournamentNameById));

    return res.json({ success: true, submissions, data: submissions });
  } catch (error) {
    console.error('[results] my submissions error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch submissions.',
      submissions: [],
      data: [],
    });
  }
});

router.use((error, _req, res, _next) => {
  if (error.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ success: false, error: 'File too large. Max size is 10 MB.' });
  }

  return res.status(400).json({ success: false, error: error.message || 'Result upload failed.' });
});

module.exports = router;
