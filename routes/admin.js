'use strict';

const express = require('express');
const admin = require('firebase-admin');
const { createNotification, broadcastNotification } = require('./notifications');
const { sendTournamentAnnouncement } = require('../api/email-otp-utils');

const router = express.Router();
const { FieldValue } = admin.firestore;

// ── Banner upload: multer (memory) + Cloudinary ─────────────────────────────
const multer = require('multer');
const { v2: cloudinary } = require('cloudinary');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB
  fileFilter(_req, file, cb) {
    if (/^image\/(jpeg|jpg|png|webp)$/.test(file.mimetype)) return cb(null, true);
    return cb(new Error('Only JPG, PNG, or WEBP images are allowed for banners.'));
  },
});

function uploadBannerToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'ff-arena/banners',
        transformation: [
          { width: 1200, height: 400, crop: 'fill', gravity: 'center' },
          { quality: 'auto', fetch_format: 'auto' },
        ],
      },
      (err, result) => {
        if (err) return reject(err);
        return resolve(result.secure_url);
      }
    );
    stream.end(buffer);
  });
}
const PRIZE_DISTRIBUTION = Object.freeze({
  1: 0.4,
  2: 0.2,
  3: 0.1,
  4: 0.05,
  5: 0.05,
  6: 0.05,
  7: 0.05,
  8: 0.05,
});
const REQUIRED_WINNER_RANKS = Object.keys(PRIZE_DISTRIBUTION).map((rank) => Number(rank));

function adminEmails() {
  return (process.env.ADMIN_EMAIL || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

function isAdminEmail(email) {
  return Boolean(email && adminEmails().includes(String(email).toLowerCase()));
}

function adminOnly(req, res, next) {
  if (!isAdminEmail(req.userEmail)) {
    return res.status(403).json({ success: false, error: 'Forbidden: admin access only.' });
  }

  return next();
}

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function timestampMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value._seconds) return value._seconds * 1000;
  if (value.seconds) return value.seconds * 1000;
  return new Date(value).getTime() || 0;
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function normalizeRank(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const rank = Number(value);
  if (!Number.isInteger(rank) || rank < 1 || rank > 8) {
    throw httpError(400, 'Rank must be empty or a number from 1 to 8.');
  }

  return rank;
}

function normalizeTournament(id, data) {
  const playerLimit = toNumber(data.playerLimit ?? data.maxPlayers, 0);
  const matchTime = data.matchTime || data.startTime || '';

  return {
    id,
    ...data,
    playerLimit,
    maxPlayers: data.maxPlayers ?? playerLimit,
    matchTime,
    startTime: data.startTime || matchTime,
    currentPlayers: toNumber(data.currentPlayers, 0),
    entryFee: toNumber(data.entryFee, 0),
    prizePool: toNumber(data.prizePool, 0),
    finalised: Boolean(data.finalised),
    prizeDistribution: data.prizeDistribution || PRIZE_DISTRIBUTION,
    status: data.status || 'upcoming',
  };
}

async function enrichSubmission(db, doc) {
  const data = doc.data();
  const [userDoc, tournamentDoc] = await Promise.all([
    db.collection('users').doc(data.userId || '_missing').get(),
    db.collection('tournaments').doc(data.tournamentId || '_missing').get(),
  ]);

  const user = userDoc.exists ? userDoc.data() : {};
  const tournament = tournamentDoc.exists ? tournamentDoc.data() : {};

  return {
    id: doc.id,
    ...data,
    userName: data.userName || user.name || '',
    userEmail: data.userEmail || user.email || '',
    userGameId: data.userGameId || user.gameId || '',
    tournamentName: data.tournamentName || tournament.name || '',
    prizeAmount: toNumber(data.reward || tournament.prizePool, 0),
  };
}

async function enrichWithdrawal(db, doc) {
  const data = doc.data();
  const userDoc = await db.collection('users').doc(data.userId || '_missing').get();
  const user = userDoc.exists ? userDoc.data() : {};

  return {
    id: doc.id,
    ...data,
    userEmail: data.userEmail || user.email || '',
    userName: data.userName || user.name || '',
    userGameId: user.gameId || '',
  };
}

router.get('/me', (req, res) => {
  res.json({
    success: true,
    isAdmin: isAdminEmail(req.userEmail),
    email: req.userEmail || '',
  });
});

router.use(adminOnly);

router.get('/stats', async (req, res) => {
  try {
    const [tournamentsSnap, submissionsSnap, usersSnap, purchasesSnap] = await Promise.all([
      req.db.collection('tournaments').get(),
      req.db.collection('submissions').get(),
      req.db.collection('users').get(),
      req.db.collection('coinPurchaseRequests').get(),
    ]);

    const tournaments = tournamentsSnap.docs.map((doc) => normalizeTournament(doc.id, doc.data()));
    const submissions = submissionsSnap.docs.map((doc) => doc.data());
    const users = usersSnap.docs.map((doc) => doc.data());
    const purchases = purchasesSnap.docs.map((doc) => doc.data());

    return res.json({
      success: true,
      data: {
        totalTournaments: tournaments.length,
        upcomingTournaments: tournaments.filter((t) => t.status === 'upcoming').length,
        fullTournaments: tournaments.filter((t) => t.status === 'full').length,
        ongoingTournaments: tournaments.filter((t) => t.status === 'ongoing').length,
        completedTournaments: tournaments.filter((t) => t.status === 'completed').length,
        totalSubmissions: submissions.length,
        pendingSubmissions: submissions.filter((s) => s.status === 'pending').length,
        verifiedSubmissions: submissions.filter((s) => s.status === 'verified').length,
        pendingPurchases: purchases.filter((p) => p.status === 'pending').length,
        totalUsers: users.length,
        totalCoinsInCirculation: users.reduce((sum, user) => sum + toNumber(user.walletBalance, 0), 0),
      },
    });
  } catch (error) {
    console.error('[admin] stats error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch admin stats.' });
  }
});

router.get('/withdrawals', async (req, res) => {
  try {
    const snapshot = await req.db
      .collection('withdrawRequests')
      .where('status', '==', 'pending')
      .get();

    const requests = await Promise.all(snapshot.docs.map((doc) => enrichWithdrawal(req.db, doc)));
    requests.sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));

    return res.json({
      success: true,
      requests,
      data: requests,
      count: requests.length,
    });
  } catch (error) {
    console.error('[admin] withdrawals list error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch withdrawal requests.' });
  }
});

router.put('/withdrawals/:id/pay', async (req, res) => {
  try {
    const adminNote = String(req.body.adminNote || '').trim();
    const requestRef = req.db.collection('withdrawRequests').doc(req.params.id);
    const requestDoc = await requestRef.get();

    if (!requestDoc.exists) {
      throw httpError(404, 'Withdrawal request not found.');
    }

    const requestData = requestDoc.data() || {};
    if (requestData.status !== 'pending') {
      throw httpError(400, `Withdrawal request already processed as ${requestData.status}.`);
    }

    let walletTxRef = requestData.transactionId
      ? req.db.collection('walletTransactions').doc(requestData.transactionId)
      : null;

    if (!walletTxRef) {
      const txSnapshot = await req.db
        .collection('walletTransactions')
        .where('referenceId', '==', requestDoc.id)
        .limit(5)
        .get();

      const matchingTx = txSnapshot.docs.find((doc) => doc.data().type === 'withdrawal_request');
      walletTxRef = matchingTx ? matchingTx.ref : null;
    }

    if (!walletTxRef) {
      throw httpError(409, 'Withdrawal wallet transaction was not found. Check the request before marking it paid.');
    }

    const batch = req.db.batch();
    batch.update(requestRef, {
      status: 'paid',
      paidAt: FieldValue.serverTimestamp(),
      paidBy: req.userId,
      adminNote,
    });
    batch.update(walletTxRef, {
      status: 'completed',
      completedAt: FieldValue.serverTimestamp(),
      processedBy: req.userId,
      adminNote,
    });
    await batch.commit();

    // ── Notify user about completed withdrawal ─────────────────────────────
    const inrAmt = (toNumber(requestData.amount, 0) / 100).toFixed(2);
    try {
      await createNotification(req.db, {
        userId: requestData.userId,
        title: 'Withdrawal Completed 💸',
        message: `Your withdrawal of ₹${inrAmt} has been processed and sent to your UPI ID.`,
        type: 'withdrawal',
      });
    } catch (notifError) {
      console.warn('[admin] withdrawal notification failed:', notifError.message);
    }

    return res.json({
      success: true,
      message: 'Withdrawal marked as paid.',
      request: { id: requestDoc.id, ...requestData, status: 'paid' },
    });
  } catch (error) {
    console.error('[admin] withdrawal pay error:', error);
    return res.status(error.status || 400).json({
      success: false,
      error: error.message || 'Failed to mark withdrawal as paid.',
    });
  }
});

// Future reject endpoint:
// Verify the request is pending in a transaction, set status to rejected,
// refund walletBalance by reading the current balance and writing the new
// balance explicitly, and mark the wallet transaction as rejected/refunded.

router.get('/tournaments', async (req, res) => {
  try {
    const snapshot = await req.db.collection('tournaments').orderBy('matchTime', 'asc').get();
    const tournaments = snapshot.docs.map((doc) => normalizeTournament(doc.id, doc.data()));
    return res.json({ success: true, tournaments, data: tournaments });
  } catch (error) {
    console.error('[admin] tournaments list error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch tournaments.' });
  }
});

router.post('/tournaments', upload.single('banner'), async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const description = String(req.body.description || '').trim();
    const tournamentType = String(req.body.type || 'solo').toLowerCase();
    const mode = String(req.body.mode || 'solo').toLowerCase();
    const mapName = String(req.body.mapName || '').trim();
    const matchTime = String(req.body.matchTime || req.body.startTime || '').trim();
    let playerLimit = Math.max(2, Math.floor(toNumber(req.body.playerLimit ?? req.body.maxPlayers, 48)));
    const entryFee = Math.max(0, Math.floor(toNumber(req.body.entryFee, 0)));
    const prizePool = Math.max(0, Math.floor(toNumber(req.body.prizePool, 0)));
    const teamSize = tournamentType === 'duo' ? 2 : (tournamentType === 'squad' ? 4 : null);
    const maxTeams = teamSize ? Math.max(1, Math.min(12, Math.floor(toNumber(req.body.maxTeams, 12)))) : null;

    if (teamSize) {
      playerLimit = teamSize * maxTeams;
    }

    if (!name) {
      return res.status(400).json({ success: false, error: 'Tournament name is required.' });
    }
    if (!matchTime) {
      return res.status(400).json({ success: false, error: 'Match time is required.' });
    }
    if (!['solo', 'duo', 'squad'].includes(tournamentType)) {
      return res.status(400).json({ success: false, error: 'Tournament type must be solo, duo, or squad.' });
    }
    if (!['solo', 'duo', 'squad'].includes(mode)) {
      return res.status(400).json({ success: false, error: 'Mode must be solo, duo, or squad.' });
    }

    // ── Upload banner to Cloudinary if provided ───────────────────────────
    let bannerUrl = '';
    if (req.file) {
      try {
        bannerUrl = await uploadBannerToCloudinary(req.file.buffer);
      } catch (uploadErr) {
        console.warn('[admin] banner upload failed:', uploadErr.message);
      }
    }

    const tournamentData = {
      name,
      description,
      entryFee,
      prizePool,
      playerLimit,
      maxPlayers: playerLimit,
      type: tournamentType,
      teamSize,
      maxTeams,
      currentPlayers: 0,
      matchTime,
      startTime: matchTime,
      mapName,
      mode,
      status: 'upcoming',
      roomId: '',
      roomPassword: '',
      bannerUrl,
      finalised: false,
      prizeDistribution: PRIZE_DISTRIBUTION,
      createdBy: req.userId,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };

    const docRef = await req.db.collection('tournaments').add(tournamentData);
    const newTournament = { id: docRef.id, ...tournamentData };

    // ── Broadcast announcement notification to all users ──────────────────
    try {
      await broadcastNotification(req.db, {
        title: '🏆 New Tournament: ' + name,
        message: (description || 'A new tournament is now open for registration!') +
          ' Entry: ' + entryFee + ' coins | Prize: ' + prizePool + ' coins | Mode: ' + mode.toUpperCase(),
        type: 'announcement',
      });
    } catch (notifError) {
      console.warn('[admin] tournament announcement notification failed:', notifError.message);
    }

    sendTournamentAnnouncement(newTournament).catch(err => console.error('Announcement error:', err));

    return res.status(201).json({
      success: true,
      message: 'Tournament created.',
      tournamentId: docRef.id,
      tournament: { id: docRef.id, ...tournamentData },
    });
  } catch (error) {
    console.error('[admin] create tournament error:', error);
    return res.status(500).json({ success: false, error: 'Failed to create tournament.' });
  }
});

router.put('/tournaments/:id', upload.single('banner'), async (req, res) => {
  try {
    const tournamentRef = req.db.collection('tournaments').doc(req.params.id);
    const tournamentDoc = await tournamentRef.get();

    if (!tournamentDoc.exists) {
      return res.status(404).json({ success: false, error: 'Tournament not found.' });
    }

    const allowedFields = [
      'name',
      'description',
      'entryFee',
      'prizePool',
      'playerLimit',
      'maxPlayers',
      'matchTime',
      'startTime',
      'mapName',
      'mode',
      'status',
      'roomId',
      'roomPassword',
      'bannerUrl',
    ];
    const updates = { updatedAt: FieldValue.serverTimestamp() };

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    }

    if (updates.playerLimit !== undefined || updates.maxPlayers !== undefined) {
      const value = Math.max(2, Math.floor(toNumber(updates.playerLimit ?? updates.maxPlayers, 48)));
      updates.playerLimit = value;
      updates.maxPlayers = value;
    }
    if (updates.matchTime !== undefined || updates.startTime !== undefined) {
      const value = String(updates.matchTime || updates.startTime || '').trim();
      updates.matchTime = value;
      updates.startTime = value;
    }
    if (updates.entryFee !== undefined) updates.entryFee = Math.max(0, Math.floor(toNumber(updates.entryFee, 0)));
    if (updates.prizePool !== undefined) updates.prizePool = Math.max(0, Math.floor(toNumber(updates.prizePool, 0)));
    if (updates.name !== undefined) updates.name = String(updates.name).trim();
    if (updates.description !== undefined) updates.description = String(updates.description).trim();
    if (updates.mapName !== undefined) updates.mapName = String(updates.mapName).trim();
    if (updates.roomId !== undefined) updates.roomId = String(updates.roomId).trim();
    if (updates.roomPassword !== undefined) updates.roomPassword = String(updates.roomPassword).trim();

    const validStatuses = ['upcoming', 'full', 'ongoing', 'completed', 'cancelled'];
    if (updates.status && !validStatuses.includes(updates.status)) {
      return res.status(400).json({ success: false, error: `Status must be one of: ${validStatuses.join(', ')}.` });
    }
    if (updates.mode && !['solo', 'duo', 'squad'].includes(String(updates.mode).toLowerCase())) {
      return res.status(400).json({ success: false, error: 'Mode must be solo, duo, or squad.' });
    }
    if (updates.mode) updates.mode = String(updates.mode).toLowerCase();

    // ── Upload new banner to Cloudinary if provided ───────────────────────
    if (req.file) {
      try {
        updates.bannerUrl = await uploadBannerToCloudinary(req.file.buffer);
      } catch (uploadErr) {
        console.warn('[admin] banner upload failed on update:', uploadErr.message);
      }
    }

    await tournamentRef.update(updates);

    return res.json({
      success: true,
      message: 'Tournament updated.',
      updates,
    });
  } catch (error) {
    console.error('[admin] update tournament error:', error);
    return res.status(500).json({ success: false, error: 'Failed to update tournament.' });
  }
});

router.delete('/tournaments/:id', async (req, res) => {
  try {
    const tournamentRef = req.db.collection('tournaments').doc(req.params.id);
    const tournamentDoc = await tournamentRef.get();

    if (!tournamentDoc.exists) {
      return res.status(404).json({ success: false, error: 'Tournament not found.' });
    }

    await tournamentRef.delete();
    return res.json({ success: true, message: 'Tournament deleted.' });
  } catch (error) {
    console.error('[admin] delete tournament error:', error);
    return res.status(500).json({ success: false, error: 'Failed to delete tournament.' });
  }
});

router.get('/tournaments/:id/submissions', async (req, res) => {
  try {
    const tournamentRef = req.db.collection('tournaments').doc(req.params.id);
    const [tournamentDoc, submissionsSnap] = await Promise.all([
      tournamentRef.get(),
      req.db.collection('submissions')
        .where('tournamentId', '==', req.params.id)
        .get(),
    ]);

    if (!tournamentDoc.exists) {
      return res.status(404).json({ success: false, error: 'Tournament not found.' });
    }

    const submissions = await Promise.all(submissionsSnap.docs.map((doc) => enrichSubmission(req.db, doc)));
    submissions.sort((a, b) => {
      const rankA = Number(a.rank || 99);
      const rankB = Number(b.rank || 99);
      if (rankA !== rankB) return rankA - rankB;
      return timestampMillis(b.submittedAt) - timestampMillis(a.submittedAt);
    });

    return res.json({
      success: true,
      tournament: normalizeTournament(tournamentDoc.id, tournamentDoc.data()),
      submissions,
      data: submissions,
      count: submissions.length,
    });
  } catch (error) {
    console.error('[admin] tournament submissions error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch tournament submissions.' });
  }
});

router.put('/submissions/:id/rank', async (req, res) => {
  try {
    const rank = normalizeRank(req.body.rank);
    let updatedSubmission = null;

    await req.db.runTransaction(async (transaction) => {
      const submissionRef = req.db.collection('submissions').doc(req.params.id);
      const submissionDoc = await transaction.get(submissionRef);

      if (!submissionDoc.exists) {
        throw httpError(404, 'Submission not found.');
      }

      const submission = submissionDoc.data();
      if (!submission.tournamentId) {
        throw httpError(400, 'Submission is missing a tournamentId.');
      }

      const tournamentRef = req.db.collection('tournaments').doc(submission.tournamentId);
      const tournamentDoc = await transaction.get(tournamentRef);

      if (!tournamentDoc.exists) {
        throw httpError(404, 'Tournament not found.');
      }

      const tournament = tournamentDoc.data();
      if (tournament.finalised) {
        throw httpError(400, 'Tournament is already finalised. Ranks cannot be changed.');
      }

      if (rank !== null) {
        const rankedSnap = await transaction.get(
          req.db.collection('submissions')
            .where('tournamentId', '==', submission.tournamentId)
        );

        const duplicate = rankedSnap.docs.find((doc) => {
          return doc.id !== req.params.id && Number(doc.data().rank || 0) === rank;
        });
        if (duplicate) {
          throw httpError(400, `Rank ${rank} is already assigned to another submission.`);
        }
      }

      transaction.update(submissionRef, {
        rank,
        rankUpdatedAt: FieldValue.serverTimestamp(),
        rankUpdatedBy: req.userId,
      });

      updatedSubmission = {
        id: req.params.id,
        ...submission,
        rank,
      };
    });

    return res.json({
      success: true,
      message: rank ? `Rank ${rank} assigned.` : 'Rank cleared.',
      submission: updatedSubmission,
    });
  } catch (error) {
    console.error('[admin] rank submission error:', error);
    return res.status(error.status || 400).json({
      success: false,
      error: error.message || 'Failed to update rank.',
    });
  }
});

router.post('/tournaments/:id/finalise', async (req, res) => {
  try {
    const tournamentId = req.params.id;
    const resultDescription = String(req.body.resultDescription || '').trim().substring(0, 500);
    let result = null;

    await req.db.runTransaction(async (transaction) => {
      const tournamentRef = req.db.collection('tournaments').doc(tournamentId);
      const tournamentDoc = await transaction.get(tournamentRef);

      if (!tournamentDoc.exists) {
        throw httpError(404, 'Tournament not found.');
      }

      const tournament = normalizeTournament(tournamentDoc.id, tournamentDoc.data());
      if (tournament.finalised) {
        throw httpError(400, 'Tournament is already finalised.');
      }

      const submissionsSnap = await transaction.get(
        req.db.collection('submissions').where('tournamentId', '==', tournamentId)
      );

      const rankedByRank = new Map();
      submissionsSnap.docs.forEach((doc) => {
        const submission = doc.data();
        const rank = Number(submission.rank || 0);
        if (!REQUIRED_WINNER_RANKS.includes(rank)) return;

        if (rankedByRank.has(rank)) {
          throw httpError(400, `Rank ${rank} is assigned to more than one submission.`);
        }

        rankedByRank.set(rank, { ref: doc.ref, id: doc.id, data: submission });
      });

      const assignedRanks = REQUIRED_WINNER_RANKS.filter((rank) => rankedByRank.has(rank));

      const winners = assignedRanks.map((rank) => {
        const winner = rankedByRank.get(rank);
        if (!winner.data.userId) {
          throw httpError(400, `Rank ${rank} submission is missing a userId.`);
        }
        return { rank, ...winner };
      });

      // ── Guard: prevent double-awarding if any winner was already paid individually ──
      const alreadyAwarded = winners.filter((w) => w.data.prizeAwarded === true);
      if (alreadyAwarded.length) {
        const ranks = alreadyAwarded.map((w) => `Rank ${w.rank}`).join(', ');
        throw httpError(400,
          `Cannot finalise: ${ranks} ha${alreadyAwarded.length === 1 ? 's' : 've'} already been awarded prizes individually via the Verify flow. ` +
          `Remove the prizeAwarded flag or use only one awarding method per tournament.`
        );
      }

      // ── Read all user docs inside the transaction (required before any writes) ──
      const userRefs = winners.map((winner) => req.db.collection('users').doc(winner.data.userId));
      const userDocs = await Promise.all(userRefs.map((userRef) => transaction.get(userRef)));

      const awarded = winners.map((winner, index) => {
        const fraction = PRIZE_DISTRIBUTION[winner.rank];
        const prizeCoins = Math.floor(toNumber(tournament.prizePool, 0) * fraction);
        const walletTxRef = req.db.collection('walletTransactions').doc();
        const userRef = userRefs[index];
        const userDoc = userDocs[index];
        const currentBalance = toNumber(userDoc.exists ? userDoc.data().walletBalance : 0, 0);
        const newBalance = currentBalance + prizeCoins;

        console.log(`[admin] finalise: rank ${winner.rank} → user ${winner.data.userId} → ${prizeCoins} coins (${currentBalance} + ${prizeCoins} = ${newBalance})`);

        transaction.set(userRef, {
          uid: winner.data.userId,
          email: winner.data.userEmail || '',
          walletBalance: newBalance,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });

        transaction.update(winner.ref, {
          status: 'verified',
          winner: true,
          verified: true,
          prizeAwarded: true,
          prizeAwardedAt: FieldValue.serverTimestamp(),
          paymentSent: false,
          rank: winner.rank,
          reward: prizeCoins,
          prizeAmount: prizeCoins,
          prizeFraction: fraction,
          finalisedAt: FieldValue.serverTimestamp(),
          finalisedBy: req.userId,
          verifiedAt: FieldValue.serverTimestamp(),
          verifiedBy: req.userId,
        });

        transaction.set(walletTxRef, {
          userId: winner.data.userId,
          amount: prizeCoins,
          type: 'prize',
          description: `Rank ${winner.rank} prize for ${tournament.name || 'tournament'}`,
          referenceId: tournamentId,
          tournamentId,
          submissionId: winner.id,
          rank: winner.rank,
          prizeFraction: fraction,
          awardedBy: req.userId,
          timestamp: FieldValue.serverTimestamp(),
          status: 'completed',
        });

        return {
          rank: winner.rank,
          submissionId: winner.id,
          userId: winner.data.userId,
          amount: prizeCoins,
          fraction,
        };
      });

      transaction.update(tournamentRef, {
        finalised: true,
        resultDescription,
        finalisedAt: FieldValue.serverTimestamp(),
        finalisedBy: req.userId,
        prizeDistribution: PRIZE_DISTRIBUTION,
        updatedAt: FieldValue.serverTimestamp(),
      });

      result = {
        tournamentId,
        prizePool: tournament.prizePool,
        prizeDistribution: PRIZE_DISTRIBUTION,
        awarded,
      };
    });

    return res.json({
      success: true,
      message: 'Tournament finalised and prizes credited.',
      ...result,
    });
  } catch (error) {
    console.error('[admin] finalise tournament error:', error);
    return res.status(error.status || 400).json({
      success: false,
      error: error.message || 'Failed to finalise tournament.',
    });
  }
});

router.get('/submissions', async (req, res) => {
  try {
    const validStatuses = ['pending', 'verified', 'rejected'];
    let query = req.db.collection('submissions').orderBy('submittedAt', 'desc');

    if (validStatuses.includes(req.query.status)) {
      query = req.db.collection('submissions')
        .where('status', '==', req.query.status)
        .orderBy('submittedAt', 'desc');
    }

    const snapshot = await query.limit(100).get();
    const submissions = await Promise.all(snapshot.docs.map((doc) => enrichSubmission(req.db, doc)));

    return res.json({ success: true, submissions, data: submissions, count: submissions.length });
  } catch (error) {
    console.error('[admin] submissions list error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch submissions.' });
  }
});

router.put('/submissions/:id/verify', async (req, res) => {
  try {
    const status = String(req.body.status || 'verified').toLowerCase();
    const adminNote = String(req.body.adminNote || '').trim();

    if (!['verified', 'rejected'].includes(status)) {
      return res.status(400).json({ success: false, error: 'Status must be verified or rejected.' });
    }

    // Validate rank if provided
    let rank = null;
    if (req.body.rank !== undefined && req.body.rank !== null && req.body.rank !== '') {
      rank = normalizeRank(req.body.rank); // throws httpError(400) if invalid
    }

    let prizeCoins = 0;
    let submissionSnapshot;

    await req.db.runTransaction(async (transaction) => {
      const submissionRef = req.db.collection('submissions').doc(req.params.id);
      const submissionDoc = await transaction.get(submissionRef);

      if (!submissionDoc.exists) {
        throw httpError(404, 'Submission not found.');
      }

      submissionSnapshot = submissionDoc.data();

      // ── Guard: prevent double-awarding ───────────────────────────────────
      if (submissionSnapshot.prizeAwarded) {
        throw httpError(400, 'Prize has already been awarded for this submission.');
      }
      if (submissionSnapshot.status !== 'pending') {
        throw httpError(400, `Submission already processed as "${submissionSnapshot.status}". Cannot re-verify.`);
      }

      // ── Fetch tournament ──────────────────────────────────────────────────
      let tournament = {};
      let tournamentRef = null;
      if (submissionSnapshot.tournamentId) {
        tournamentRef = req.db.collection('tournaments').doc(submissionSnapshot.tournamentId);
        const tournamentDoc = await transaction.get(tournamentRef);
        if (tournamentDoc.exists) {
          tournament = normalizeTournament(tournamentDoc.id, tournamentDoc.data());
        }
      }

      // ── Guard: do not allow manual verify if tournament is already finalised ──
      if (tournament.finalised) {
        throw httpError(400, 'Tournament is already finalised. Use the finalise flow to award prizes, not individual verify.');
      }

      // ── Calculate prize ───────────────────────────────────────────────────
      if (status === 'verified') {
        const prizePool = toNumber(tournament.prizePool, 0);
        const dist = tournament.prizeDistribution || PRIZE_DISTRIBUTION;

        if (rank !== null && dist[rank] !== undefined) {
          // Rank-based distribution
          prizeCoins = Math.max(0, Math.floor(prizePool * dist[rank]));
        } else if (rank !== null) {
          // Rank provided but not in distribution – fall back to full pool
          prizeCoins = Math.max(0, prizePool);
        } else {
          // No rank (single-winner scenario) – use manual reward or full pool
          const manualReward = toNumber(req.body.reward, -1);
          prizeCoins = Math.max(0, Math.floor(manualReward >= 0 ? manualReward : prizePool));
        }
      }

      // ── Build submission update ───────────────────────────────────────────
      const submissionUpdate = {
        status,
        winner: status === 'verified',
        reward: prizeCoins,
        prizeAmount: prizeCoins,
        adminNote,
        verified: status === 'verified',
        verifiedAt: FieldValue.serverTimestamp(),
        verifiedBy: req.userId,
      };

      if (rank !== null) {
        submissionUpdate.rank = rank;
        submissionUpdate.prizeFraction = (tournament.prizeDistribution || PRIZE_DISTRIBUTION)[rank] || null;
      }

      if (status === 'verified' && prizeCoins > 0) {
        submissionUpdate.prizeAwarded = true;
        submissionUpdate.prizeAwardedAt = FieldValue.serverTimestamp();
      }

      let userDoc = null;
      let userRef = null;
      if (status === 'verified' && prizeCoins > 0) {
        if (!submissionSnapshot.userId) {
          throw httpError(400, 'Submission is missing a userId; cannot credit wallet.');
        }
        userRef = req.db.collection('users').doc(submissionSnapshot.userId);
        userDoc = await transaction.get(userRef);
      }

      transaction.update(submissionRef, submissionUpdate);

      // ── Credit wallet & log transaction ──────────────────────────────────
      if (status === 'verified' && prizeCoins > 0 && userDoc) {

        const currentBalance = toNumber(userDoc.exists ? userDoc.data().walletBalance : 0, 0);
        const newBalance = currentBalance + prizeCoins;

        transaction.set(userRef, {
          uid: submissionSnapshot.userId,
          email: submissionSnapshot.userEmail || '',
          walletBalance: newBalance,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });

        const walletTxRef = req.db.collection('walletTransactions').doc();
        transaction.set(walletTxRef, {
          userId: submissionSnapshot.userId,
          amount: prizeCoins,
          type: 'prize',
          description: `${rank ? `Rank ${rank} prize` : 'Winner prize'} for ${submissionSnapshot.tournamentName || tournament.name || 'tournament'}`,
          referenceId: req.params.id,
          tournamentId: submissionSnapshot.tournamentId || null,
          submissionId: req.params.id,
          rank: rank || null,
          prizeFraction: rank ? ((tournament.prizeDistribution || PRIZE_DISTRIBUTION)[rank] || null) : null,
          status: 'completed',
          timestamp: FieldValue.serverTimestamp(),
          awardedBy: req.userId,
        });
      }
    });

    return res.json({
      success: true,
      message: status === 'verified'
        ? `Submission verified. ${prizeCoins > 0 ? `${prizeCoins} prize coins credited to wallet.` : 'No prize coins awarded.'}`
        : 'Submission rejected.',
      status,
      prizeAmount: prizeCoins,
      reward: prizeCoins,
      rank,
    });
  } catch (error) {
    console.error('[admin] verify submission error:', error);
    return res.status(error.status || 400).json({
      success: false,
      error: error.message || 'Failed to process submission.',
    });
  }
});

router.put('/submissions/:id/payment-sent', async (req, res) => {
  try {
    await req.db.collection('submissions').doc(req.params.id).update({
      paymentSent: true,
      paymentSentAt: FieldValue.serverTimestamp(),
      paymentSentBy: req.userId,
    });

    return res.json({ success: true, message: 'Payment marked as sent.' });
  } catch (error) {
    console.error('[admin] payment sent error:', error);
    return res.status(500).json({ success: false, error: 'Failed to update payment status.' });
  }
});

router.get('/purchase-requests', async (req, res) => {
  try {
    const status = req.query.status || '';
    let query = req.db.collection('coinPurchaseRequests').limit(200);

    // Allow filtering by status via ?status=pending|approved|rejected
    const validStatuses = ['pending', 'approved', 'rejected'];
    if (validStatuses.includes(status)) {
      query = req.db.collection('coinPurchaseRequests')
        .where('status', '==', status)
        .limit(200);
    }

    const snapshot = await query.get();

    const requests = await Promise.all(snapshot.docs.map(async (doc) => {
      const data = doc.data();
      const userDoc = await req.db.collection('users').doc(data.userId || '_missing').get();
      const user = userDoc.exists ? userDoc.data() : {};
      const createdAt = data.createdAt || data.requestedAt || data.submittedAt || null;
      const screenshotUrl = data.paymentScreenshotUrl || data.screenshotUrl || '';
      const transactionId = data.transactionId || data.upiTransactionId || data.txnId || data.paymentTransactionId || '';

      return {
        id: doc.id,
        ...data,
        userName: data.userName || user.name || '',
        userEmail: data.userEmail || user.email || '',
        userGameId: user.gameId || '',
        // normalise field names: backend may store coinsRequested or coinAmount
        coinsRequested: toNumber(data.coinsRequested || data.coinAmount, 0),
        inrAmount: toNumber(data.inrAmount, 0),
        transactionId,
        paymentScreenshotUrl: screenshotUrl,
        screenshotUrl,
        status: data.status || 'pending',
        createdAt,
        requestedAt: data.requestedAt || createdAt,
      };
    }));

    requests.sort((a, b) => timestampMillis(b.createdAt || b.requestedAt) - timestampMillis(a.createdAt || a.requestedAt));

    return res.json({ success: true, requests, data: requests, count: requests.length });
  } catch (error) {
    console.error('[admin] purchase requests error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch purchase requests.' });
  }
});

async function updatePurchaseStatus(req, res, status) {
  try {
    const adminNote = String(req.body.adminNote || '').trim();
    let requestData;

    await req.db.runTransaction(async (transaction) => {
      const requestRef = req.db.collection('coinPurchaseRequests').doc(req.params.id);
      const requestDoc = await transaction.get(requestRef);

      if (!requestDoc.exists) {
        throw new Error('Purchase request not found.');
      }

      requestData = requestDoc.data();
      if (requestData.status !== 'pending') {
        throw new Error(`Request already processed as ${requestData.status}.`);
      }

      // Idempotency guard: status must still be pending inside the transaction
      transaction.update(requestRef, {
        status,
        adminNote,
        processedAt: FieldValue.serverTimestamp(),
        processedBy: req.userId,
        approvedAt: status === 'approved' ? FieldValue.serverTimestamp() : null,
        approvedBy: status === 'approved' ? req.userId : null,
        rejectedAt: status === 'rejected' ? FieldValue.serverTimestamp() : null,
        rejectedBy: status === 'rejected' ? req.userId : null,
      });

      if (status === 'approved') {
        const coins = Math.max(0, Math.floor(toNumber(requestData.coinsRequested || requestData.coinAmount, 0)));
        const userRef = req.db.collection('users').doc(requestData.userId);

        if (!requestData.userId || !coins) {
          throw new Error('Purchase request is missing user or coin amount.');
        }

        transaction.set(userRef, {
          uid: requestData.userId,
          email: requestData.userEmail || '',
          walletBalance: FieldValue.increment(coins),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });

        transaction.set(req.db.collection('walletTransactions').doc(), {
          userId: requestData.userId,
          amount: coins,
          type: 'purchase',
          paymentMethod: 'UPI',
          description: `UPI coin purchase approved: ${coins} coins (₹${toNumber(requestData.inrAmount, 0)})`,
          referenceId: req.params.id,
          purchaseRequestId: req.params.id,
          inrAmount: toNumber(requestData.inrAmount, 0),
          upiTransactionId: requestData.transactionId || '',
          timestamp: FieldValue.serverTimestamp(),
          status: 'completed',
        });
      }
    });

    // ── Send notification to user (outside transaction) ───────────────────
    if (requestData) {
      const coins = toNumber(requestData.coinsRequested || requestData.coinAmount, 0);
      const inrAmt = toNumber(requestData.inrAmount, 0);
      try {
        if (status === 'approved') {
          await createNotification(req.db, {
            userId: requestData.userId,
            title: 'Payment Approved 💰',
            message: `Your purchase of ${coins.toLocaleString()} coins (₹${inrAmt}) has been approved. Coins added to your wallet!`,
            type: 'payment',
          });
        } else {
          await createNotification(req.db, {
            userId: requestData.userId,
            title: 'Payment Rejected ❌',
            message: `Your coin purchase request (${coins.toLocaleString()} coins, ₹${inrAmt}) was rejected.${adminNote ? ' Reason: ' + adminNote : ''}`,
            type: 'payment',
          });
        }
      } catch (notifError) {
        console.warn('[admin] purchase notification failed:', notifError.message);
      }
    }

    return res.json({
      success: true,
      message: status === 'approved' ? 'Purchase approved and coins added.' : 'Purchase rejected.',
      status,
    });
  } catch (error) {
    console.error('[admin] purchase status error:', error);
    return res.status(400).json({ success: false, error: error.message || 'Failed to update request.' });
  }
}

router.put('/purchase-requests/:id/approve', (req, res) => updatePurchaseStatus(req, res, 'approved'));
router.put('/purchase-requests/:id/reject', (req, res) => updatePurchaseStatus(req, res, 'rejected'));
router.post('/purchase-requests/:id/approve', (req, res) => updatePurchaseStatus(req, res, 'approved'));
router.post('/purchase-requests/:id/reject', (req, res) => updatePurchaseStatus(req, res, 'rejected'));

router.get('/users', async (req, res) => {
  try {
    const snapshot = await req.db.collection('users').orderBy('createdAt', 'desc').limit(200).get();
    const users = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    return res.json({ success: true, users, data: users });
  } catch (error) {
    console.error('[admin] users list error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch users.' });
  }
});

router.post('/users/:uid/add-coins', async (req, res) => {
  try {
    const amount = Math.floor(toNumber(req.body.amount, 0));
    const reason = String(req.body.reason || 'Admin adjustment').trim();

    if (!amount) {
      return res.status(400).json({ success: false, error: 'Amount is required.' });
    }

    const userRef = req.db.collection('users').doc(req.params.uid);
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      return res.status(404).json({ success: false, error: 'User not found.' });
    }

    await req.db.runTransaction(async (transaction) => {
      transaction.update(userRef, {
        walletBalance: FieldValue.increment(amount),
        updatedAt: FieldValue.serverTimestamp(),
      });
      transaction.set(req.db.collection('walletTransactions').doc(), {
        userId: req.params.uid,
        amount,
        type: 'admin_adjustment',
        description: reason,
        referenceId: `admin:${req.userId}`,
        timestamp: FieldValue.serverTimestamp(),
      });
    });

    return res.json({ success: true, message: 'Wallet adjusted.' });
  } catch (error) {
    console.error('[admin] add coins error:', error);
    return res.status(500).json({ success: false, error: 'Failed to adjust wallet.' });
  }
});

router.delete('/users/:uid', async (req, res) => {
  try {
    const userRef = req.db.collection('users').doc(req.params.uid);
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      return res.status(404).json({ success: false, error: 'User not found.' });
    }

    await userRef.delete();

    try {
      await admin.auth().deleteUser(req.params.uid);
    } catch (authErr) {
      console.warn(`[admin] could not delete auth user ${req.params.uid}:`, authErr.message);
    }

    return res.json({ success: true, message: 'User deleted successfully.' });
  } catch (error) {
    console.error('[admin] delete user error:', error);
    return res.status(500).json({ success: false, error: 'Failed to delete user.' });
  }
});

module.exports = router;
