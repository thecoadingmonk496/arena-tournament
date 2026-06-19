(function () {
  'use strict';

  var THRESHOLD = 80;
  var SHOW_DISTANCE = 60;
  var MAX_TRANSLATE = 74;
  var touchStartY = 0;
  var touchStartX = 0;
  var pullDistance = 0;
  var tracking = false;
  var indicatorVisible = false;
  var refreshing = false;
  var indicator = null;
  var indicatorText = null;

  function isMobileTouchscreen() {
    return Boolean(
      window.matchMedia &&
      window.matchMedia('(hover: none) and (pointer: coarse)').matches
    );
  }

  function isAtPageTop() {
    return window.scrollY <= 0 && document.documentElement.scrollTop <= 0;
  }

  function ensureIndicator() {
    if (indicator) return indicator;

    indicator = document.createElement('div');
    indicator.id = 'pull-to-refresh-indicator';
    indicator.setAttribute('aria-live', 'polite');
    indicator.innerHTML = [
      '<div class="pull-refresh-content">',
      '<span class="pull-refresh-spinner" aria-hidden="true"></span>',
      '<span class="pull-refresh-text">Pull to refresh</span>',
      '</div>',
    ].join('');

    indicatorText = indicator.querySelector('.pull-refresh-text');
    document.body.insertBefore(indicator, document.body.firstChild);
    return indicator;
  }

  function setIndicatorVisible(isVisible) {
    ensureIndicator();
    indicatorVisible = isVisible;
    indicator.classList.toggle('is-visible', isVisible);
  }

  function updateIndicator(distance) {
    ensureIndicator();

    var translate = Math.min(MAX_TRANSLATE, Math.max(0, distance - 18));
    indicator.style.transform = 'translateY(' + translate + 'px)';

    if (indicatorText) {
      indicatorText.textContent = distance >= THRESHOLD ? 'Release to refresh' : 'Pull to refresh';
    }

    if (distance >= SHOW_DISTANCE) {
      setIndicatorVisible(true);
    }
  }

  function resetIndicator() {
    if (!indicator || refreshing) return;
    pullDistance = 0;
    indicator.style.transform = 'translateY(-100%)';
    indicator.classList.remove('is-refreshing');
    setIndicatorVisible(false);
  }

  function triggerRefresh() {
    if (refreshing) return;

    refreshing = true;
    ensureIndicator();
    indicator.classList.add('is-visible', 'is-refreshing');
    indicator.style.transform = 'translateY(' + MAX_TRANSLATE + 'px)';

    if (indicatorText) {
      indicatorText.textContent = 'Refreshing...';
    }

    window.setTimeout(function () {
      window.location.reload();
    }, 120);
  }

  function onTouchStart(event) {
    if (refreshing || event.touches.length !== 1 || !isAtPageTop()) {
      tracking = false;
      return;
    }

    touchStartY = event.touches[0].clientY;
    touchStartX = event.touches[0].clientX;
    pullDistance = 0;
    tracking = true;
  }

  function onTouchMove(event) {
    if (!tracking || refreshing || event.touches.length !== 1) return;

    var touch = event.touches[0];
    var deltaY = touch.clientY - touchStartY;
    var deltaX = Math.abs(touch.clientX - touchStartX);

    if (deltaY <= 0 || deltaX > deltaY) {
      resetIndicator();
      tracking = false;
      return;
    }

    if (!isAtPageTop()) {
      resetIndicator();
      tracking = false;
      return;
    }

    pullDistance = deltaY;
    updateIndicator(pullDistance);

    if (indicatorVisible) {
      event.preventDefault();
    }
  }

  function onTouchEnd() {
    if (!tracking || refreshing) return;
    tracking = false;

    if (pullDistance >= THRESHOLD) {
      triggerRefresh();
      return;
    }

    resetIndicator();
  }

  function initPullToRefresh() {
    if (!isMobileTouchscreen()) return;

    ensureIndicator();
    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', onTouchEnd, { passive: true });
    document.addEventListener('touchcancel', resetIndicator, { passive: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPullToRefresh);
  } else {
    initPullToRefresh();
  }
})();
