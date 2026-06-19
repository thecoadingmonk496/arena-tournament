/* =============================================================================
   public/js/notifications.js
   ─────────────────────────────────────────────────────────────────────────────
   In-app notification system for FF Arena.
   - Renders bell icon badge with unread count in all navbars
   - Polls the /api/notifications endpoint every 30 s
   - Uses Firebase onSnapshot for real-time updates (if db available)
   - Shows browser desktop notifications (Notification API) when permitted
   - Marks individual or all notifications as read via the API
   ============================================================================= */

(function () {
  'use strict';

  /* ── Constants ────────────────────────────────────────────────────────────── */
  var POLL_INTERVAL_MS = 30000; // 30 s polling fallback
  var MAX_TOAST_QUEUE = 5;

  /* ── State ────────────────────────────────────────────────────────────────── */
  var state = {
    notifications: [],
    unreadCount: 0,
    open: false,
    lastSeenIds: new Set(), // prevent duplicate desktop alerts
    desktopPermission: 'default',
    snapshotUnsub: null,
    pollTimer: null,
    initialized: false,
  };

  /* ── Inject styles ────────────────────────────────────────────────────────── */
  function injectStyles() {
    if (document.getElementById('ff-notif-styles')) return;
    var style = document.createElement('style');
    style.id = 'ff-notif-styles';
    style.textContent = [
      /* Bell wrapper */
      '.notif-bell-wrapper{position:relative;display:inline-flex;align-items:center;margin-right:8px}',
      '.notif-bell-btn{background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);color:#e0e4f0;width:38px;height:38px;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:16px;transition:background .2s,transform .2s;position:relative}',
      '.notif-bell-btn:hover{background:rgba(0,240,255,0.12);color:#00f0ff;transform:scale(1.08)}',
      '.notif-bell-btn:active{transform:scale(0.95)}',
      /* Badge */
      '.notif-badge{position:absolute;top:-4px;right:-4px;background:#ff3860;color:#fff;border-radius:50%;min-width:18px;height:18px;font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;padding:0 3px;line-height:1;animation:notif-pop .3s cubic-bezier(.34,1.56,.64,1) both;pointer-events:none}',
      '.notif-badge.hidden{display:none}',
      '@keyframes notif-pop{0%{transform:scale(0)}100%{transform:scale(1)}}',
      /* Dropdown panel */
      '.notif-panel{position:absolute;top:calc(100% + 10px);right:0;width:340px;max-height:420px;background:rgba(14,17,24,0.97);border:1px solid rgba(255,255,255,0.1);border-radius:14px;overflow:hidden;z-index:9999;box-shadow:0 20px 60px rgba(0,0,0,.6);display:flex;flex-direction:column;animation:notif-slide .2s ease both}',
      '@keyframes notif-slide{0%{opacity:0;transform:translateY(-8px)}100%{opacity:1;transform:translateY(0)}}',
      /* Panel header */
      '.notif-panel-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px 10px;border-bottom:1px solid rgba(255,255,255,0.07)}',
      '.notif-panel-head h4{margin:0;font-size:.85rem;font-weight:700;color:#e0e4f0;letter-spacing:.04em}',
      '.notif-mark-all{font-size:.7rem;color:#00f0ff;background:none;border:none;cursor:pointer;padding:0;font-family:inherit;opacity:.8;transition:opacity .2s}',
      '.notif-mark-all:hover{opacity:1}',
      /* List */
      '.notif-list{overflow-y:auto;flex:1;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.1) transparent}',
      '.notif-list::-webkit-scrollbar{width:4px}',
      '.notif-list::-webkit-scrollbar-thumb{background:rgba(255,255,255,.15);border-radius:4px}',
      /* Individual item */
      '.notif-item{display:flex;gap:10px;padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.04);cursor:pointer;transition:background .15s;position:relative}',
      '.notif-item:hover{background:rgba(255,255,255,0.04)}',
      '.notif-item.unread{background:rgba(0,240,255,0.04)}',
      '.notif-item.unread::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:#00f0ff;border-radius:0 2px 2px 0}',
      '.notif-icon{width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:14px;flex-shrink:0;margin-top:2px}',
      '.notif-icon.payment{background:rgba(0,240,255,0.12);color:#00f0ff}',
      '.notif-icon.tournament{background:rgba(255,100,0,0.12);color:#ff6400}',
      '.notif-icon.withdrawal{background:rgba(0,200,80,0.12);color:#00c850}',
      '.notif-icon.announcement{background:rgba(160,80,240,0.12);color:#a050f0}',
      '.notif-icon.general{background:rgba(200,200,200,0.08);color:#a0a4b8}',
      '.notif-body{flex:1;min-width:0}',
      '.notif-title{font-size:.78rem;font-weight:600;color:#e0e4f0;margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.notif-message{font-size:.72rem;color:#8a8fa8;line-height:1.4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
      '.notif-time{font-size:.65rem;color:#5a5f78;margin-top:4px}',
      /* Empty */
      '.notif-empty{padding:32px 16px;text-align:center;color:#5a5f78;font-size:.8rem}',
      '.notif-empty i{font-size:28px;display:block;margin-bottom:8px;opacity:.4}',
      /* Mobile overlay close */
      '.notif-overlay{position:fixed;inset:0;z-index:9998;display:none}',
      '.notif-overlay.active{display:block}',
      /* Responsive */
      '@media(max-width:400px){.notif-panel{width:calc(100vw - 24px);right:-12px}}',
    ].join('');
    document.head.appendChild(style);
  }

  /* ── Icon map ─────────────────────────────────────────────────────────────── */
  var ICON_MAP = {
    payment: '💰',
    tournament: '🏆',
    withdrawal: '💸',
    announcement: '📢',
    general: '🔔',
  };

  function getIcon(type) {
    return ICON_MAP[type] || ICON_MAP.general;
  }

  /* ── Time helper ──────────────────────────────────────────────────────────── */
  function timeAgo(ms) {
    if (!ms) return '';
    var diff = Date.now() - ms;
    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    return Math.floor(diff / 86400000) + 'd ago';
  }

  /* ── Escape HTML ──────────────────────────────────────────────────────────── */
  function esc(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ── Build bell HTML ──────────────────────────────────────────────────────── */
  function buildBellHTML() {
    return [
      '<div class="notif-bell-wrapper" id="notif-bell-wrapper">',
      '  <button class="notif-bell-btn" id="notif-bell-btn" aria-label="Notifications" title="Notifications">',
      '    <i class="fa-solid fa-bell"></i>',
      '    <span class="notif-badge hidden" id="notif-badge">0</span>',
      '  </button>',
      '</div>',
      '<div class="notif-overlay" id="notif-overlay"></div>',
    ].join('');
  }

  /* ── Build panel HTML ─────────────────────────────────────────────────────── */
  function buildPanelHTML(notifications) {
    var items = notifications.length
      ? notifications.map(function (n) {
          var iconClass = 'notif-icon ' + esc(n.type || 'general');
          var itemClass = 'notif-item' + (n.read ? '' : ' unread');
          return [
            '<div class="' + itemClass + '" data-id="' + esc(n.id) + '" data-notif-item>',
            '  <div class="' + iconClass + '">' + getIcon(n.type) + '</div>',
            '  <div class="notif-body">',
            '    <div class="notif-title">' + esc(n.title) + '</div>',
            '    <div class="notif-message">' + esc(n.message) + '</div>',
            '    <div class="notif-time">' + timeAgo(n.createdAt) + '</div>',
            '  </div>',
            '</div>',
          ].join('');
        }).join('')
      : '<div class="notif-empty"><i class="fa-solid fa-bell-slash"></i>No notifications yet</div>';

    return [
      '<div class="notif-panel" id="notif-panel">',
      '  <div class="notif-panel-head">',
      '    <h4>🔔 Notifications</h4>',
      '    <button class="notif-mark-all" id="notif-mark-all">Mark all read</button>',
      '  </div>',
      '  <div class="notif-list">' + items + '</div>',
      '</div>',
    ].join('');
  }

  /* ── Update badge ─────────────────────────────────────────────────────────── */
  function updateBadge() {
    var badge = document.getElementById('notif-badge');
    if (!badge) return;
    var count = state.unreadCount;
    if (count > 0) {
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  /* ── Inject bell into navbar ──────────────────────────────────────────────── */
  function injectBell() {
    // Insert before #auth-nav (or wallet-badge if auth-nav absent)
    var navbar = document.querySelector('.navbar');
    if (!navbar) return;
    if (document.getElementById('notif-bell-wrapper')) return;

    var anchor = document.getElementById('auth-nav') || document.querySelector('.wallet-badge') || null;
    var bellDiv = document.createElement('div');
    bellDiv.innerHTML = buildBellHTML();

    if (anchor) {
      navbar.insertBefore(bellDiv.firstChild, anchor);
      navbar.insertBefore(bellDiv.firstChild, anchor); // overlay
    } else {
      navbar.appendChild(bellDiv.firstChild);
      navbar.appendChild(bellDiv.firstChild);
    }

    // Bell click
    var bellBtn = document.getElementById('notif-bell-btn');
    if (bellBtn) {
      bellBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        togglePanel();
      });
    }

    // Overlay click (close panel)
    var overlay = document.getElementById('notif-overlay');
    if (overlay) {
      overlay.addEventListener('click', closePanel);
    }
  }

  /* ── Panel open/close ─────────────────────────────────────────────────────── */
  function openPanel() {
    var wrapper = document.getElementById('notif-bell-wrapper');
    if (!wrapper) return;

    // Remove old panel if any
    var old = document.getElementById('notif-panel');
    if (old) old.remove();

    // Build fresh panel
    var panelDiv = document.createElement('div');
    panelDiv.innerHTML = buildPanelHTML(state.notifications);
    wrapper.appendChild(panelDiv.firstChild);

    // Bind events inside panel
    var panel = document.getElementById('notif-panel');
    if (panel) {
      panel.addEventListener('click', function (e) {
        var item = e.target.closest('[data-notif-item]');
        if (item) {
          var id = item.dataset.id;
          markRead(id, item);
        }
        var markAll = e.target.closest('#notif-mark-all');
        if (markAll) {
          markAllRead();
        }
      });
    }

    // Activate overlay
    var overlay = document.getElementById('notif-overlay');
    if (overlay) overlay.classList.add('active');

    state.open = true;
  }

  function closePanel() {
    var panel = document.getElementById('notif-panel');
    if (panel) panel.remove();

    var overlay = document.getElementById('notif-overlay');
    if (overlay) overlay.classList.remove('active');

    state.open = false;
  }

  function togglePanel() {
    if (state.open) {
      closePanel();
    } else {
      openPanel();
    }
  }

  /* ── Mark single read ─────────────────────────────────────────────────────── */
  function markRead(id, itemEl) {
    // Optimistic UI
    if (itemEl) {
      itemEl.classList.remove('unread');
      var dot = itemEl.querySelector('[style*="left:0"]');
      if (dot) dot.remove();
    }

    var notif = state.notifications.find(function (n) { return n.id === id; });
    if (notif && !notif.read) {
      notif.read = true;
      state.unreadCount = Math.max(0, state.unreadCount - 1);
      updateBadge();

      // API call (fire-and-forget)
      if (window.api) {
        api.put('/notifications/' + encodeURIComponent(id) + '/read', {}).catch(function (err) {
          console.warn('[notifications] markRead failed:', err.message);
        });
      }
    }
  }

  /* ── Mark all read ────────────────────────────────────────────────────────── */
  function markAllRead() {
    state.notifications.forEach(function (n) { n.read = true; });
    state.unreadCount = 0;
    updateBadge();
    closePanel();

    if (window.api) {
      api.put('/notifications/read-all', {}).catch(function (err) {
        console.warn('[notifications] markAllRead failed:', err.message);
      });
    }
  }

  /* ── Desktop notification ─────────────────────────────────────────────────── */
  function requestDesktopPermission() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'granted') {
      state.desktopPermission = 'granted';
      return;
    }
    if (Notification.permission !== 'denied') {
      Notification.requestPermission().then(function (perm) {
        state.desktopPermission = perm;
      });
    }
  }

  function showDesktopNotification(title, message) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      var n = new Notification('FF Arena – ' + title, {
        body: message,
        icon: '/images/logo.png', // adjust path if needed
        tag: 'ff-arena-notif',
      });
      setTimeout(function () { n.close(); }, 6000);
    } catch (e) {
      // Silently ignore – service worker context issues, etc.
    }
  }

  /* ── Process new notifications (diff from last fetch) ────────────────────── */
  function processNewNotifications(notifications) {
    notifications.forEach(function (n) {
      if (!n.read && !state.lastSeenIds.has(n.id)) {
        // Show desktop alert only for truly new (within last 2 minutes)
        var age = Date.now() - (n.createdAt || 0);
        if (age < 120000) {
          showDesktopNotification(n.title, n.message);
        }
      }
      state.lastSeenIds.add(n.id);
    });
  }

  /* ── Fetch from API ───────────────────────────────────────────────────────── */
  async function fetchNotifications() {
    if (!window.api) return;
    try {
      var data = await api.get('/notifications');
      var fresh = data.notifications || [];
      processNewNotifications(fresh);
      state.notifications = fresh;
      state.unreadCount = data.unreadCount || 0;
      updateBadge();
    } catch (err) {
      // Not critical – silently ignore auth/network errors
      if (err && err.status !== 401) {
        console.warn('[notifications] fetch error:', err.message);
      }
    }
  }

  /* ── Firebase real-time listener (optional enhancement) ──────────────────── */
  function startRealtimeListener(userId) {
    if (!window.firebase || !firebase.firestore) return;

    // Unsubscribe any existing listener
    if (state.snapshotUnsub) {
      state.snapshotUnsub();
      state.snapshotUnsub = null;
    }

    try {
      var db = firebase.firestore();
      var query = db.collection('notifications')
        .where('userId', 'in', [userId, '__broadcast__'])
        .orderBy('createdAt', 'desc')
        .limit(50);

      state.snapshotUnsub = query.onSnapshot(function (snap) {
        var fresh = snap.docs.map(function (doc) {
          var d = doc.data();
          return Object.assign({ id: doc.id }, d, {
            createdAt: d.createdAt && typeof d.createdAt.toMillis === 'function'
              ? d.createdAt.toMillis()
              : (d.createdAt || 0),
          });
        }).sort(function (a, b) { return b.createdAt - a.createdAt; });

        processNewNotifications(fresh);
        state.notifications = fresh;
        state.unreadCount = fresh.filter(function (n) { return !n.read; }).length;
        updateBadge();

        // Refresh panel if open
        if (state.open) {
          closePanel();
          openPanel();
        }
      }, function (err) {
        console.warn('[notifications] snapshot error:', err.message);
        // Fall back to polling
        startPolling();
      });

      // Cancel polling if snapshot is active
      if (state.pollTimer) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
      }
    } catch (e) {
      console.warn('[notifications] could not start snapshot, falling back to polling', e.message);
      startPolling();
    }
  }

  /* ── Polling fallback ─────────────────────────────────────────────────────── */
  function startPolling() {
    if (state.pollTimer) return;
    fetchNotifications();
    state.pollTimer = setInterval(fetchNotifications, POLL_INTERVAL_MS);
  }

  /* ── Init ─────────────────────────────────────────────────────────────────── */
  function init(userId) {
    if (state.initialized) return;
    state.initialized = true;

    injectStyles();
    injectBell();
    requestDesktopPermission();

    if (userId) {
      startRealtimeListener(userId);
      // Also do an immediate API fetch to get unread count
      fetchNotifications();
    }
  }

  /* ── Public API ───────────────────────────────────────────────────────────── */
  window.FFNotifications = {
    /**
     * Call this once after the user is authenticated.
     * @param {string} userId – Firebase UID
     */
    init: init,

    /**
     * Manually refresh the notification list (e.g., after an action).
     */
    refresh: fetchNotifications,

    /** Expose state for debugging */
    getState: function () { return state; },
  };
})();
