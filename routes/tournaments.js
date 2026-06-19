'use strict';

const express = require('express');
const admin = require('firebase-admin');
const { hasRequiredProfileFields, missingProfileFields } = require('./user');

const router = express.Router();
const { FieldValue } = admin.firestore;
const TEAM_UID_REGEX = /^[a-zA-Z0-9]{8,20}$/;

function numberValue(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function httpError(status, message, details) {
  const error = new Error(message);
  error.status = status;
  return Object.assign(error, details || {});
}

function isEmailVerified(userData, authUser) {
  return Boolean((userData && userData.emailVerified) || (authUser && authUser.emailVerified));
}

function tournamentType(data) {
  const type = String((data && data.type) || 'solo').toLowerCase();
  return ['duo', 'squad'].includes(type) ? type : 'solo';
}

function teamSizeForType(type) {
  if (type === 'duo') return 2;
  if (type === 'squad') return 4;
  return null;
}

function normalizeGameUid(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizeTournament(id, data) {
  const type = tournamentType(data);
  const teamSize = teamSizeForType(type);
  const maxTeams = teamSize ? numberValue(data.maxTeams ?? 12, 12) : null;
  const playerLimit = numberValue(data.playerLimit ?? data.maxPlayers ?? (teamSize ? teamSize * maxTeams : 0), 0);
  const currentPlayers = numberValue(data.currentPlayers, 0);
  const matchTime = data.matchTime || data.startTime || '';

  return {
    id,
    ...data,
    type,
    teamSize,
    maxTeams,
    playerLimit,
    maxPlayers: data.maxPlayers ?? playerLimit,
    currentPlayers,
    matchTime,
    startTime: data.startTime || matchTime,
    status: data.status || 'upcoming',
    entryFee: numberValue(data.entryFee, 0),
    prizePool: numberValue(data.prizePool, 0),
  };
}

async function hasJoinedTournament(db, tournamentId, userId) {
  if (!userId) return false;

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

function validateTeamPayload(body, teamSize, leaderGamingUid, maxTeams) {
  const slot = Math.floor(numberValue(body.slot, 0));
  const rawMemberUIDs = Array.isArray(body.memberUIDs) ? body.memberUIDs : [];
  const memberUIDs = rawMemberUIDs.map(normalizeGameUid);
  const leaderUid = normalizeGameUid(leaderGamingUid);

  const teamName = String(body.teamName || '').trim();
  if (!teamName) {
    throw httpError(400, 'Team name is required.');
  }
  if (teamName.length > 25) {
    throw httpError(400, 'Team name cannot exceed 25 characters.');
  }

  if (!Number.isInteger(slot) || slot < 1 || slot > maxTeams || slot > 12) {
    throw httpError(400, `Choose a valid team slot from 1 to ${Math.min(maxTeams, 12)}.`);
  }

  if (memberUIDs.length !== teamSize) {
    throw httpError(400, `Enter exactly ${teamSize} Free Fire UIDs.`);
  }

  if (!leaderUid || memberUIDs[0] !== leaderUid) {
    throw httpError(400, 'Leader UID must be the first team member.');
  }

  for (const uid of memberUIDs) {
    if (!TEAM_UID_REGEX.test(uid)) {
      throw httpError(400, 'Each Free Fire UID must be alphanumeric and 8-20 characters.');
    }
  }

  if (new Set(memberUIDs).size !== memberUIDs.length) {
    throw httpError(400, 'Each team member UID must be unique.');
  }

  return { slot, memberUIDs, teamName };
}

router.get('/', async (req, res) => {
  try {
    const snapshot = await req.db.collection('tournaments').orderBy('matchTime', 'asc').get();
    const tournaments = snapshot.docs.map((doc) => normalizeTournament(doc.id, doc.data()));

    return res.json({ success: true, tournaments, data: tournaments });
  } catch (error) {
    console.error('[tournaments] list error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch tournaments.' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const doc = await req.db.collection('tournaments').doc(req.params.id).get();

    if (!doc.exists) {
      return res.status(404).json({ success: false, error: 'Tournament not found.' });
    }

    const tournament = normalizeTournament(doc.id, doc.data());
    const hasJoined = await hasJoinedTournament(req.db, req.params.id, req.userId);
    let userProfile = null;
    let occupiedTeamSlots = [];
    let teamRegistration = null;

    if (teamSizeForType(tournament.type)) {
      const teamSnap = await req.db
        .collection('teamRegistrations')
        .where('tournamentId', '==', req.params.id)
        .get();

      occupiedTeamSlots = teamSnap.docs
        .map((teamDoc) => numberValue((teamDoc.data() || {}).slot, 0))
        .filter(Boolean);

      if (req.userId) {
        const ownTeamDoc = teamSnap.docs.find((teamDoc) => {
          return (teamDoc.data() || {}).leaderId === req.userId;
        });

        if (ownTeamDoc) {
          teamRegistration = { id: ownTeamDoc.id, ...ownTeamDoc.data() };
        }
      }
    }

    if (req.userId) {
      const userDoc = await req.db.collection('users').doc(req.userId).get();
      if (userDoc.exists) {
        const user = userDoc.data();
        const missingFields = missingProfileFields(user);
        userProfile = {
          gamingUid: user.gamingUid || '',
          gmail: user.gmail || '',
          mobile: user.mobile || '',
          profileComplete: missingFields.length === 0,
          missingFields,
        };
      }
    }

    return res.json({
      success: true,
      tournament,
      hasJoined: Boolean(hasJoined || teamRegistration),
      userProfile,
      occupiedTeamSlots,
      teamRegistration,
    });
  } catch (error) {
    console.error('[tournaments] detail error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch tournament.' });
  }
});

router.post('/:id/join-team', async (req, res) => {
  const db = req.db;
  const tournamentId = req.params.id;
  const userId = req.userId;

  try {
    let joinedTournamentName = '';
    let joinedSlot = 0;
    const authUser = await admin.auth().getUser(userId).catch(() => null);

    await db.runTransaction(async (transaction) => {
      const tournamentRef = db.collection('tournaments').doc(tournamentId);
      const userRef = db.collection('users').doc(userId);

      const [tournamentDoc, userDoc] = await Promise.all([
        transaction.get(tournamentRef),
        transaction.get(userRef),
      ]);

      if (!tournamentDoc.exists) {
        throw new Error('Tournament not found.');
      }
      if (!userDoc.exists) {
        throw new Error('User profile not found. Please register again.');
      }

      const tournament = normalizeTournament(tournamentDoc.id, tournamentDoc.data());
      const type = tournament.type;
      const teamSize = teamSizeForType(type);

      if (!teamSize) {
        throw httpError(400, 'Team registration is only available for Duo and Squad tournaments.');
      }

      const user = userDoc.data();
      if (user.disabled === true) {
        throw httpError(403, 'Account deactivated');
      }
      if (!isEmailVerified(user, authUser)) {
        throw httpError(403, 'Email not verified', {
          redirect: '/verify-email.html',
        });
      }

      if (!hasRequiredProfileFields(user)) {
        throw httpError(403, 'Please complete your profile before joining tournaments.', {
          redirect: '/profile.html',
          missingFields: missingProfileFields(user),
        });
      }

      const maxTeams = Math.min(numberValue(tournament.maxTeams ?? 12, 12), 12);
      const { slot, memberUIDs, teamName } = validateTeamPayload(req.body || {}, teamSize, user.gamingUid, maxTeams);
      const registrationRef = db.collection('teamRegistrations').doc(`${tournamentId}_${slot}`);
      const participantRef = tournamentRef.collection('participants').doc(userId);

      const [registrationDoc, participantDoc, existingUidSnap] = await Promise.all([
        transaction.get(registrationRef),
        transaction.get(participantRef),
        transaction.get(
          db.collection('teamRegistrations')
            .where('tournamentId', '==', tournamentId)
            .where('memberUIDs', 'array-contains-any', memberUIDs)
            .limit(1)
        ),
      ]);

      if (registrationDoc.exists) {
        throw new Error('This team slot is already taken.');
      }
      if (participantDoc.exists) {
        throw new Error('You have already joined this tournament.');
      }
      if (!existingUidSnap.empty) {
        throw new Error('One or more Free Fire UIDs are already registered in this tournament.');
      }

      const walletBalance = numberValue(user.walletBalance, 0);
      const entryFee = numberValue(tournament.entryFee, 0);
      const playerLimit = numberValue(tournament.playerLimit, teamSize * maxTeams);
      const currentPlayers = numberValue(tournament.currentPlayers, 0);

      joinedTournamentName = tournament.name || 'Tournament';
      joinedSlot = slot;

      if (['ongoing', 'completed', 'cancelled'].includes(tournament.status)) {
        throw new Error('Tournament is not open for new entries.');
      }
      if (currentPlayers + teamSize > playerLimit) {
        throw new Error('Tournament is full.');
      }
      if (walletBalance < entryFee) {
        throw new Error('Not enough coin. Top up to join the tournament.');
      }

      const newPlayerCount = currentPlayers + teamSize;
      const tournamentUpdates = {
        currentPlayers: FieldValue.increment(teamSize),
        updatedAt: FieldValue.serverTimestamp(),
      };

      if (newPlayerCount >= playerLimit) {
        tournamentUpdates.status = 'full';
      }

      const userUpdates = {
        walletBalance: FieldValue.increment(-entryFee),
        updatedAt: FieldValue.serverTimestamp(),
      };

      if (authUser && authUser.emailVerified && !user.emailVerified) {
        userUpdates.emailVerified = true;
      }

      transaction.update(userRef, userUpdates);
      transaction.update(tournamentRef, tournamentUpdates);
      transaction.set(registrationRef, {
        tournamentId,
        teamName,
        type,
        slot,
        leaderId: userId,
        memberUIDs,
        entryFeePaid: entryFee,
        registeredAt: FieldValue.serverTimestamp(),
      });
      transaction.set(participantRef, {
        tournamentId,
        teamRegistrationId: registrationRef.id,
        type,
        slot,
        leaderId: userId,
        userId,
        userEmail: req.userEmail || '',
        gamingUid: user.gamingUid || '',
        gmail: user.gmail || '',
        mobile: user.mobile || '',
        memberUIDs,
        joinedAt: FieldValue.serverTimestamp(),
      });
      transaction.set(db.collection('walletTransactions').doc(), {
        userId,
        amount: -entryFee,
        type: 'join_fee',
        description: `Registered ${type} team for ${joinedTournamentName} (slot ${slot})`,
        referenceId: tournamentId,
        tournamentId,
        teamSlot: slot,
        timestamp: FieldValue.serverTimestamp(),
      });
    });

    return res.json({
      success: true,
      message: `Registered ${joinedTournamentName} team slot ${joinedSlot}. Room details unlock when the admin publishes them.`,
    });
  } catch (error) {
    console.error('[tournaments] team join error:', error.message);
    return res.status(error.status || 400).json({
      success: false,
      error: error.message,
      redirect: error.redirect || '',
      missingFields: error.missingFields || [],
    });
  }
});

router.post('/:id/join', async (req, res) => {
  const db = req.db;
  const tournamentId = req.params.id;
  const userId = req.userId;
  const registrationId = `${tournamentId}_${userId}`;

  try {
    let joinedTournamentName = '';
    const authUser = await admin.auth().getUser(userId).catch(() => null);

    await db.runTransaction(async (transaction) => {
      const tournamentRef = db.collection('tournaments').doc(tournamentId);
      const userRef = db.collection('users').doc(userId);
      const registrationRef = db.collection('tournamentRegistrations').doc(registrationId);
      const participantRef = tournamentRef.collection('participants').doc(userId);

      const [tournamentDoc, userDoc, registrationDoc] = await Promise.all([
        transaction.get(tournamentRef),
        transaction.get(userRef),
        transaction.get(registrationRef),
      ]);

      if (!tournamentDoc.exists) {
        throw new Error('Tournament not found.');
      }
      if (!userDoc.exists) {
        throw new Error('User profile not found. Please register again.');
      }
      if (registrationDoc.exists) {
        throw new Error('You have already joined this tournament.');
      }

      const legacyRegSnap = await transaction.get(
        db.collection('tournamentRegistrations')
          .where('tournamentId', '==', tournamentId)
          .where('userId', '==', userId)
          .limit(1)
      );

      if (!legacyRegSnap.empty) {
        throw new Error('You have already joined this tournament.');
      }

      const tournament = normalizeTournament(tournamentDoc.id, tournamentDoc.data());
      const user = userDoc.data();
      if (user.disabled === true) {
        throw httpError(403, 'Account deactivated');
      }

      if (teamSizeForType(tournament.type)) {
        throw httpError(400, 'Use team registration for Duo and Squad tournaments.');
      }

      if (!isEmailVerified(user, authUser)) {
        throw httpError(403, 'Email not verified', {
          redirect: '/verify-email.html',
        });
      }

      if (!hasRequiredProfileFields(user)) {
        throw httpError(403, 'Please complete your profile before joining tournaments.', {
          redirect: '/profile.html',
          missingFields: missingProfileFields(user),
        });
      }

      const walletBalance = numberValue(user.walletBalance, 0);
      const entryFee = numberValue(tournament.entryFee, 0);
      const playerLimit = numberValue(tournament.playerLimit, 0);
      const currentPlayers = numberValue(tournament.currentPlayers, 0);

      joinedTournamentName = tournament.name || 'Tournament';

      if (['ongoing', 'completed', 'cancelled'].includes(tournament.status)) {
        throw new Error('Tournament is not open for new entries.');
      }
      if (playerLimit > 0 && currentPlayers >= playerLimit) {
        throw new Error('Tournament is full.');
      }
      if (walletBalance < entryFee) {
        throw new Error('Not enough coin. Top up to join the tournament.');
      }

      const newPlayerCount = currentPlayers + 1;
      const tournamentUpdates = {
        currentPlayers: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      };

      if (playerLimit > 0 && newPlayerCount >= playerLimit) {
        tournamentUpdates.status = 'full';
      }

      const userUpdates = {
        walletBalance: FieldValue.increment(-entryFee),
        updatedAt: FieldValue.serverTimestamp(),
      };

      if (authUser && authUser.emailVerified && !user.emailVerified) {
        userUpdates.emailVerified = true;
      }

      transaction.update(userRef, userUpdates);
      transaction.update(tournamentRef, tournamentUpdates);
      transaction.set(registrationRef, {
        tournamentId,
        tournamentName: joinedTournamentName,
        userId,
        userEmail: req.userEmail || '',
        gamingUid: user.gamingUid || '',
        gmail: user.gmail || '',
        mobile: user.mobile || '',
        joinedAt: FieldValue.serverTimestamp(),
      });
      transaction.set(participantRef, {
        userId,
        userEmail: req.userEmail || '',
        gamingUid: user.gamingUid || '',
        gmail: user.gmail || '',
        mobile: user.mobile || '',
        joinedAt: FieldValue.serverTimestamp(),
      });
      transaction.set(db.collection('walletTransactions').doc(), {
        userId,
        amount: -entryFee,
        type: 'join_fee',
        description: `Joined tournament: ${joinedTournamentName}`,
        referenceId: tournamentId,
        timestamp: FieldValue.serverTimestamp(),
      });
    });

    return res.json({
      success: true,
      message: `Joined ${joinedTournamentName}. Room details unlock when the admin publishes them.`,
    });
  } catch (error) {
    console.error('[tournaments] join error:', error.message);
    return res.status(error.status || 400).json({
      success: false,
      error: error.message,
      redirect: error.redirect || '',
      missingFields: error.missingFields || [],
    });
  }
});

router.get('/:id/room', async (req, res) => {
  try {
    const tournamentId = req.params.id;
    const hasJoined = await hasJoinedTournament(req.db, tournamentId, req.userId);

    if (!hasJoined) {
      return res.status(403).json({ success: false, error: 'You have not joined this tournament.' });
    }

    const doc = await req.db.collection('tournaments').doc(tournamentId).get();
    if (!doc.exists) {
      return res.status(404).json({ success: false, error: 'Tournament not found.' });
    }

    const tournament = normalizeTournament(doc.id, doc.data());
    if (!tournament.roomId || !tournament.roomPassword) {
      return res.status(400).json({
        success: false,
        error: 'Room details are not available yet.',
      });
    }

    return res.json({
      success: true,
      tournamentId,
      tournamentName: tournament.name || 'Tournament',
      roomId: tournament.roomId,
      roomPassword: tournament.roomPassword,
      matchTime: tournament.matchTime,
    });
  } catch (error) {
    console.error('[tournaments] room error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch room details.' });
  }
});

module.exports = router;
