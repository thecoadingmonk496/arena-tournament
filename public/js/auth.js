(function () {
  'use strict';

  function friendlyAuthError(error) {
    var code = typeof error === 'string' ? error : error && error.code;
    var messages = {
      'auth/user-not-found': 'No account exists with this email.',
      'auth/wrong-password': 'Incorrect password.',
      'auth/invalid-email': 'Enter a valid email address.',
      'auth/email-already-in-use': 'This email is already registered.',
      'auth/weak-password': 'Use a password with at least 6 characters.',
      'auth/too-many-requests': 'Too many attempts. Try again later.',
      'auth/network-request-failed': 'Network error. Check your connection.',
      'auth/invalid-credential': 'Invalid email or password.',
      'auth/invalid-login-credentials': 'Invalid email or password.',
      'auth/user-disabled': 'This account has been disabled.',
    };

    return messages[code] || (error && error.message) || 'Authentication failed.';
  }

  function onAuthReady() {
    return new Promise(function (resolve) {
      var unsubscribe = firebase.auth().onAuthStateChanged(function (user) {
        unsubscribe();
        resolve(user);
      });
    });
  }

  function currentPageName() {
    return window.location.pathname.split('/').pop() || 'index.html';
  }

  function isEmailVerificationExemptPage() {
    return [
      'login.html',
      'register.html',
      'forgot-password.html',
      'verify-email.html',
      'terms.html',
      'privacy.html',
      'refund.html',
      'responsible-gaming.html',
      'grievance.html',
      'deactivated.html',
    ].indexOf(currentPageName()) !== -1;
  }

  async function checkDeactivated(user) {
    if (!user) return false;
    if (currentPageName() === 'deactivated.html') return true;
    try {
      var doc = await firebase.firestore().collection('users').doc(user.uid).get();
      if (doc.exists && doc.data().disabled === true) {
        await firebase.auth().signOut();
        window.location.href = 'deactivated.html';
        return true;
      }
    } catch (e) {}
    return false;
  }

  async function maybeRedirectUnverified(user) {
    if (!user || isEmailVerificationExemptPage()) {
      return false;
    }

    try {
      await user.reload();
    } catch (error) {
      return false;
    }

    var refreshedUser = firebase.auth().currentUser;
    if (refreshedUser && !refreshedUser.emailVerified) {
      window.location.href = 'verify-email.html';
      return true;
    }

    return false;
  }

  async function checkAdmin() {
    if (!firebase.auth().currentUser || !window.api) {
      return false;
    }

    try {
      var data = await window.api.get('/admin/me');
      return Boolean(data.isAdmin);
    } catch (error) {
      return false;
    }
  }

  async function refreshShell(user) {
    var isAdmin = false;

    if (user) {
      isAdmin = await checkAdmin();
    }

    if (window.FFUI) {
      window.FFUI.updateNavbar(user, { isAdmin: isAdmin });
    }

    if (user && window.wallet) {
      window.wallet.updateWalletDisplay();
    }
  }

  async function loginWithEmail(email, password) {
    try {
      var credential = await firebase.auth().signInWithEmailAndPassword(
        String(email || '').trim(),
        password
      );
      await credential.user.getIdToken(true);
      await refreshShell(credential.user);
      return credential.user;
    } catch (error) {
      throw new Error(friendlyAuthError(error));
    }
  }

  async function registerUser(email, password, name, gameId, profileFields) {
    throw new Error('Use the email OTP registration flow to create an account.');
  }

  async function logoutUser() {
    await firebase.auth().signOut();
    if (window.FFUI) {
      window.FFUI.showToast('Logged out.', 'info');
    }
    window.location.href = 'login.html';
  }

  async function sendPasswordReset(email) {
    try {
      await window.api.publicPost('/send-reset-otp', {
        email: String(email || '').trim(),
      });
      return true;
    } catch (error) {
      throw new Error(friendlyAuthError(error));
    }
  }

  async function requireAuth(redirectTo) {
    var user = await onAuthReady();
    if (!user) {
      window.location.href = redirectTo || 'login.html';
      return null;
    }

    if (await checkDeactivated(user)) {
      return null;
    }

    if (await maybeRedirectUnverified(user)) {
      return null;
    }

    return user;
  }

  async function redirectIfLoggedIn(redirectTo) {
    var user = await onAuthReady();
    if (user) {
      try {
        await user.reload();
      } catch (error) {}

      var refreshedUser = firebase.auth().currentUser || user;
      window.location.href = refreshedUser.emailVerified
        ? (redirectTo || 'index.html')
        : 'verify-email.html';
      return true;
    }

    return false;
  }

  firebase.auth().onAuthStateChanged(async function (user) {
    if (await checkDeactivated(user)) {
      return;
    }

    if (await maybeRedirectUnverified(user)) {
      return;
    }

    refreshShell(user);
  });

  window.authHelper = {
    onAuthReady: onAuthReady,
    loginWithEmail: loginWithEmail,
    registerUser: registerUser,
    logoutUser: logoutUser,
    sendPasswordReset: sendPasswordReset,
    requireAuth: requireAuth,
    redirectIfLoggedIn: redirectIfLoggedIn,
    maybeRedirectUnverified: maybeRedirectUnverified,
    friendlyAuthError: friendlyAuthError,
    checkAdmin: checkAdmin,
  };

  window.loginWithEmail = loginWithEmail;
  window.loginUser = loginWithEmail;
  window.registerUser = registerUser;
  window.logoutUser = logoutUser;
  window.requireAuth = requireAuth;
  window.redirectIfLoggedIn = redirectIfLoggedIn;
})();
