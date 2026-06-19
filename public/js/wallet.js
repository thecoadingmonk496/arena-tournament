(function () {
  'use strict';

  async function fetchWalletBalance() {
    var data = await window.api.get('/wallet/balance');
    return data;
  }

  async function updateWalletDisplay() {
    var badge = document.getElementById('wallet-badge');
    var navBalance = document.getElementById('wallet-balance');
    var profileBalance = document.getElementById('profile-balance');

    if (!firebase.auth().currentUser) {
      if (badge) badge.style.display = 'none';
      return null;
    }

    try {
      var data = await fetchWalletBalance();
      var balance = Number(data.balance || 0);

      if (navBalance) navBalance.textContent = balance.toLocaleString('en-IN');
      if (profileBalance) profileBalance.textContent = balance.toLocaleString('en-IN');
      if (badge) badge.style.display = 'inline-flex';

      return data;
    } catch (error) {
      console.warn('Wallet balance unavailable:', error.message);
      return null;
    }
  }

  window.wallet = {
    fetchWalletBalance: fetchWalletBalance,
    updateWalletDisplay: updateWalletDisplay,
  };

  window.updateWalletDisplay = updateWalletDisplay;
})();
