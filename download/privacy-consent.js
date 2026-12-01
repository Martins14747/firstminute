(function installFirstMinutePrivacyConsent(global) {
  const key = 'firstminute_ai_privacy_consent_v1';
  let acceptedForPage = false;

  global.FirstMinutePrivacyConsent = {
    hasAccepted() {
      if (acceptedForPage) return true;
      try {
        return global.localStorage.getItem(key) === 'accepted';
      } catch {
        return false;
      }
    },
    accept() {
      acceptedForPage = true;
      try {
        global.localStorage.setItem(key, 'accepted');
        return true;
      } catch {
        return false;
      }
    },
    forget() {
      acceptedForPage = false;
      try {
        global.localStorage.removeItem(key);
        return true;
      } catch {
        return false;
      }
    },
  };
})(window);
