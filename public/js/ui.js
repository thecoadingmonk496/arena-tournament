(function () {
  'use strict';

  function escapeHTML(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function timestampToDate(value) {
    if (!value) return null;
    if (typeof value.toDate === 'function') return value.toDate();
    if (value._seconds) return new Date(value._seconds * 1000);
    return new Date(value);
  }

  function formatDate(value) {
    var date = timestampToDate(value);
    if (!date || Number.isNaN(date.getTime())) return 'TBD';

    return date.toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }

  function formatCoins(value) {
    var amount = Number(value || 0);
    return amount.toLocaleString('en-IN') + ' coins';
  }

  function spinner(label) {
    return [
      '<div class="loader-card">',
      '<div class="spinner" aria-hidden="true"></div>',
      '<p>' + escapeHTML(label || 'Loading') + '</p>',
      '</div>',
    ].join('');
  }

  function emptyState(title, detail) {
    return [
      '<div class="empty-state">',
      '<div class="empty-mark">FF</div>',
      '<h3>' + escapeHTML(title || 'Nothing here yet') + '</h3>',
      detail ? '<p>' + escapeHTML(detail) + '</p>' : '',
      '</div>',
    ].join('');
  }

  function showToast(message, type) {
    var stack = document.getElementById('toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toast-stack';
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }

    var toast = document.createElement('div');
    toast.className = 'toast toast-' + (type || 'info');
    toast.textContent = message;
    stack.appendChild(toast);

    window.setTimeout(function () {
      toast.classList.add('toast-out');
      window.setTimeout(function () {
        toast.remove();
      }, 250);
    }, 3600);
  }

  function showAlert(target, message, type) {
    var element = typeof target === 'string' ? document.getElementById(target) : target;
    if (!element) {
      showToast(message, type);
      return;
    }

    element.className = 'alert alert-' + (type || 'info') + ' show';
    element.textContent = message;
  }

  function clearAlert(target) {
    var element = typeof target === 'string' ? document.getElementById(target) : target;
    if (!element) return;
    element.className = 'alert';
    element.textContent = '';
  }

  function setButtonLoading(button, isLoading, loadingText) {
    if (!button) return;

    if (isLoading) {
      button.dataset.originalText = button.textContent;
      button.disabled = true;
      button.innerHTML = '<span class="mini-spinner" aria-hidden="true"></span>' + escapeHTML(loadingText || 'Loading');
      return;
    }

    button.disabled = false;
    button.textContent = button.dataset.originalText || button.textContent;
  }

  function statusBadge(status) {
    var safeStatus = String(status || 'upcoming').toLowerCase();
    return '<span class="badge badge-' + escapeHTML(safeStatus) + '">' + escapeHTML(safeStatus) + '</span>';
  }

  async function copyText(text, successMessage) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      var input = document.createElement('input');
      input.value = text;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
    }

    showToast(successMessage || 'Copied to clipboard.', 'success');
  }

  function updateNavbar(user, options) {
    var nav = document.getElementById('auth-nav');
    var walletBadge = document.getElementById('wallet-badge');
    var opts = options || {};

    if (walletBadge) {
      walletBadge.style.display = user ? 'inline-flex' : 'none';
    }

    if (!nav) return;

    if (!user) {
      var currentPage = window.location.pathname.split('/').pop() || 'index.html';
      nav.innerHTML = [
        currentPage !== 'login.html' ? '<a class="nav-pill" href="login.html">Login</a>' : '',
        currentPage !== 'register.html' ? '<a class="nav-pill nav-pill-primary" href="register.html">Register</a>' : '',
      ].join('');
      return;
    }

    nav.innerHTML = [
      opts.isAdmin ? '<a class="nav-pill" href="admin.html">Admin</a>' : '',
      '<a class="nav-pill" href="profile.html">Profile</a>',
      '<button class="nav-pill nav-pill-ghost" type="button" id="global-logout">Logout</button>',
    ].join('');

    var logoutButton = document.getElementById('global-logout');
    if (logoutButton) {
      logoutButton.addEventListener('click', async function () {
        if (window.logoutUser) {
          await window.logoutUser();
        } else {
          await firebase.auth().signOut();
          window.location.href = 'login.html';
        }
      });
    }
  }

  function setActiveBottomNav() {
    var current = window.location.pathname.split('/').pop() || 'index.html';
    document.querySelectorAll('.bottom-nav a').forEach(function (link) {
      var href = link.getAttribute('href') || '';
      link.classList.toggle('active', href === current);
    });
  }

  function getPageContentTarget() {
    return document.querySelector('[data-page-focus]') ||
      document.querySelector('.auth-card') ||
      document.querySelector('.hero-strip') ||
      document.querySelector('.coin-packages') ||
      document.querySelector('.qr-section') ||
      document.querySelector('.form-panel') ||
      document.querySelector('.data-panel') ||
      document.querySelector('main section:not(.page-header)') ||
      document.querySelector('main');
  }

  function centerElementOnMobile(element) {
    var mobileQuery = window.matchMedia && window.matchMedia('(max-width: 719px)');

    if (!mobileQuery || !mobileQuery.matches || !element || window.location.hash) {
      return;
    }

    if ((window.pageYOffset || document.documentElement.scrollTop || 0) > 24) {
      return;
    }

    window.setTimeout(function () {
      var rect = element.getBoundingClientRect();
      var viewportHeight = window.innerHeight || document.documentElement.clientHeight;
      var nav = document.querySelector('.navbar');
      var navHeight = nav ? nav.getBoundingClientRect().height : 0;
      var currentScroll = window.pageYOffset || document.documentElement.scrollTop || 0;
      var maxScroll = Math.max(0, document.documentElement.scrollHeight - viewportHeight);
      var targetTop;

      if (rect.height + navHeight + 24 < viewportHeight) {
        targetTop = currentScroll + rect.top - ((viewportHeight - rect.height) / 2);
      } else {
        targetTop = currentScroll + rect.top - navHeight - 12;
      }

      window.scrollTo({
        top: Math.min(Math.max(0, targetTop), maxScroll),
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    }, 160);
  }

  function centerPageContentOnMobile() {
    centerElementOnMobile(getPageContentTarget());
  }

  function centerAuthCardOnMobile() {
    centerElementOnMobile(document.querySelector('.auth-card'));
  }

  document.addEventListener('DOMContentLoaded', setActiveBottomNav);
  document.addEventListener('DOMContentLoaded', centerPageContentOnMobile);

  window.FFUI = {
    escapeHTML: escapeHTML,
    timestampToDate: timestampToDate,
    formatDate: formatDate,
    formatCoins: formatCoins,
    spinner: spinner,
    emptyState: emptyState,
    showToast: showToast,
    showAlert: showAlert,
    clearAlert: clearAlert,
    setButtonLoading: setButtonLoading,
    statusBadge: statusBadge,
    copyText: copyText,
    updateNavbar: updateNavbar,
    setActiveBottomNav: setActiveBottomNav,
    centerPageContentOnMobile: centerPageContentOnMobile,
    centerAuthCardOnMobile: centerAuthCardOnMobile,
  };
})();
