const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function isOpenPalm(points) {
  const palmWidth = Math.max(distance(points[5], points[17]), .001);
  const fingers = [[8, 6], [12, 10], [16, 14], [20, 18]];
  return fingers.every(([tip, joint]) => distance(points[tip], points[0]) > distance(points[joint], points[0]) * 1.12)
    && distance(points[4], points[8]) / palmWidth > .7;
}

// A horizontal sweep needs an open palm, a stable beginning, little vertical
// drift, and a neutral/held hand before another sweep can trigger.
export function createSwipeDetector() {
  let history = [];
  let blockedUntil = 0;
  let latched = false;
  let stillSince = 0;
  let previous = null;
  let moving = false;
  return {
    get moving() { return moving; },
    get ready() { return !latched; },
    reset(now = 0, cooldown = 1000) {
      history = [];
      previous = null;
      stillSince = 0;
      latched = true;
      blockedUntil = now + cooldown;
      moving = false;
    },
    update(points, now) {
      moving = false;
      if (!points || !isOpenPalm(points)) {
        history = [];
        previous = null;
        latched = false;
        stillSince = 0;
        return null;
      }
      // Webcam coordinates are mirrored to match the user's visible motion.
      const x = 1 - (points[0].x + points[5].x + points[9].x + points[17].x) / 4;
      const y = (points[0].y + points[5].y + points[9].y + points[17].y) / 4;
      const sample = { x, y, time: now };
      if (!previous) {
        stillSince = now;
      } else if (Math.hypot(x - previous.x, y - previous.y) < .012) {
        if (!stillSince) stillSince = now;
      } else stillSince = 0;
      previous = sample;
      if (now < blockedUntil) { history = []; return null; }
      if (latched) {
        if (stillSince && now - stillSince >= 300) latched = false;
        else return null;
      }
      history.push(sample);
      history = history.filter(point => now - point.time <= 450);
      const first = history[0];
      const elapsed = now - first.time;
      const dx = x - first.x;
      moving = elapsed >= 80 && Math.abs(dx) > .035 && Math.abs(y - first.y) <= .12;
      if (elapsed < 100 || Math.abs(dx) < .18 || Math.abs(y - first.y) > .12) return null;
      history = [];
      latched = true;
      blockedUntil = now + 1200;
      return dx < 0 ? 1 : -1;
    }
  };
}

// The first hand owns flower opening. A second hand is navigation-only and
// must hold an open palm before a horizontal sweep can request a flower swap.
export function createTwoHandRouter() {
  const navigatorSwipe = createSwipeDetector();
  let primaryId = null;
  let navigatorId = null;
  let primaryMissingSince = 0;

  const idFor = (hand, index) => hand.handedness || `slot-${index}`;
  const findById = (hands, id) => hands.find((hand, index) => idFor(hand, index) === id) || null;

  function resetNavigator(now) {
    navigatorId = null;
    navigatorSwipe.reset(now, 0);
  }

  return {
    reset(now = 0) {
      primaryId = null;
      primaryMissingSince = 0;
      resetNavigator(now);
    },
    update(rawHands, now) {
      const hands = rawHands.filter(hand => Array.isArray(hand?.landmarks));
      let primaryChanged = false;
      if (!hands.length) {
        primaryId = null;
        primaryMissingSince = 0;
        resetNavigator(now);
        return { primary: null, navigator: null, direction: null, navigationReady: false, primaryChanged };
      }

      if (!primaryId) {
        primaryId = idFor(hands[0], 0);
        primaryChanged = true;
      }
      let primary = findById(hands, primaryId);
      if (!primary) {
        if (!primaryMissingSince) primaryMissingSince = now;
        // A remaining hand only becomes the flower controller after a short
        // gap, so briefly crossing hands cannot swap their roles.
        if (hands.length === 1 && now - primaryMissingSince >= 450) {
          primaryId = idFor(hands[0], 0);
          primary = hands[0];
          primaryMissingSince = 0;
          primaryChanged = true;
        }
      } else {
        primaryMissingSince = 0;
      }

      if (!primary) {
        resetNavigator(now);
        return { primary: null, navigator: null, direction: null, navigationReady: false, primaryChanged };
      }

      const navigator = hands.find((hand, index) => idFor(hand, index) !== primaryId) || null;
      if (!navigator) {
        resetNavigator(now);
        return { primary, navigator: null, direction: null, navigationReady: false, primaryChanged };
      }

      const nextNavigatorId = idFor(navigator, hands.indexOf(navigator));
      if (nextNavigatorId !== navigatorId) {
        navigatorId = nextNavigatorId;
        navigatorSwipe.reset(now, 0);
      }
      const direction = navigatorSwipe.update(navigator.landmarks, now);
      return {
        primary,
        navigator,
        direction,
        navigationReady: navigatorSwipe.ready,
        primaryChanged
      };
    }
  };
}
