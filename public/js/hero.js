(function () {
  'use strict';

  function ready(callback) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', callback, { once: true });
      return;
    }

    callback();
  }

  ready(function () {
    var hero = document.querySelector('.hero-section');

    if (!hero) {
      return;
    }

    var title = hero.querySelector('.hero-title');
    var reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    var mobileQuery = window.matchMedia('(max-width: 719px)');
    var isHeroNearViewport = true;
    var ticking = false;
    var minHeight = 40;
    var expandedHeight = getExpandedHeight();
    var lastHeight = -1;
    var lastOpacity = '';
    var lastProgress = '';
    var lastParallax = '';

    if (title) {
      window.requestAnimationFrame(function () {
        title.classList.add('hero-title-animated');
      });
    }

    if ('IntersectionObserver' in window) {
      var observer = new IntersectionObserver(function (entries) {
        isHeroNearViewport = entries.some(function (entry) {
          return entry.isIntersecting;
        });

        if (isHeroNearViewport) {
          requestTick();
        }
      }, {
        rootMargin: '180px 0px',
        threshold: 0
      });

      observer.observe(hero);
    }

    function getExpandedHeight() {
      var viewportRatio = mobileQuery.matches ? 0.72 : 0.8;

      return Math.max(window.innerHeight * viewportRatio, minHeight);
    }

    function clamp(value, min, max) {
      return Math.min(Math.max(value, min), max);
    }

    function setHeroProperty(name, value) {
      hero.style.setProperty(name, value);
    }

    function updateHero() {
      var scrollY = window.scrollY || window.pageYOffset || 0;
      var progress = clamp(scrollY / expandedHeight, 0, 1);
      var nextHeight = Math.round(expandedHeight - ((expandedHeight - minHeight) * progress));
      var nextOpacity = clamp(1 - (progress * 1.35), 0, 1).toFixed(3);
      var nextProgress = progress.toFixed(3);

      if (nextHeight !== lastHeight) {
        setHeroProperty('--hero-height', nextHeight + 'px');
        lastHeight = nextHeight;
      }

      if (nextProgress !== lastProgress) {
        setHeroProperty('--hero-progress', nextProgress);
        lastProgress = nextProgress;
      }

      if (nextOpacity !== lastOpacity) {
        setHeroProperty('--hero-content-opacity', nextOpacity);
        lastOpacity = nextOpacity;
      }

      if (isHeroNearViewport && !reduceMotionQuery.matches) {
        var factor = mobileQuery.matches ? 0.12 : 0.22;
        var nextParallax = Math.round(scrollY * factor) + 'px';

        if (nextParallax !== lastParallax) {
          setHeroProperty('--hero-parallax-y', nextParallax);
          lastParallax = nextParallax;
        }
      }

      ticking = false;
    }

    function requestTick() {
      if (ticking) {
        return;
      }

      ticking = true;
      window.requestAnimationFrame(updateHero);
    }

    function handleResize() {
      expandedHeight = getExpandedHeight();
      requestTick();
    }

    window.addEventListener('scroll', requestTick, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });

    if (typeof reduceMotionQuery.addEventListener === 'function') {
      reduceMotionQuery.addEventListener('change', requestTick);
      mobileQuery.addEventListener('change', handleResize);
    } else if (typeof reduceMotionQuery.addListener === 'function') {
      reduceMotionQuery.addListener(requestTick);
      mobileQuery.addListener(handleResize);
    }

    requestTick();
  });
}());
