import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

const CONNECTIVITY_TIMEOUT_MS = 5000;
const RECHECK_INTERVAL_MS = 15000;

/**
 * Android WebView/Chrome may keep navigator.onLine=true while the internet
 * route is unusable. Verify the Supabase session with a short timeout and
 * fail closed to offline instead of leaving the header stuck in "online".
 */
export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : false
  );

  useEffect(() => {
    let active = true;
    let checking = false;

    const checkSupabase = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (active) setIsOnline(false);
        return;
      }
      if (!supabase) {
        if (active) setIsOnline(false);
        return;
      }
      if (checking) return;
      checking = true;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          supabase.auth.getUser(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('CONNECTIVITY_CHECK_TIMEOUT')), CONNECTIVITY_TIMEOUT_MS);
          }),
        ]);
        if (active) setIsOnline(!result.error && Boolean(result.data.user));
      } catch {
        if (active) setIsOnline(false);
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('hazri:supabase-unavailable'));
      } finally {
        if (timeout) clearTimeout(timeout);
        checking = false;
      }
    };

    const onOnline = () => { void checkSupabase(); };
    const onOffline = () => { if (active) setIsOnline(false); };
    const onFocus = () => { void checkSupabase(); };
    const onBackendConnected = () => { if (active && navigator.onLine) setIsOnline(true); };
    const onBackendUnavailable = () => { if (active) setIsOnline(false); };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void checkSupabase();
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onFocus);
    window.addEventListener('hazri:supabase-connected', onBackendConnected);
    window.addEventListener('hazri:supabase-unavailable', onBackendUnavailable);
    document.addEventListener('visibilitychange', onVisibility);
    const interval = window.setInterval(() => { void checkSupabase(); }, RECHECK_INTERVAL_MS);
    void checkSupabase();

    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('hazri:supabase-connected', onBackendConnected);
      window.removeEventListener('hazri:supabase-unavailable', onBackendUnavailable);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return isOnline;
}
