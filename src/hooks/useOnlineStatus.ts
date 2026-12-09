import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

/**
 * This reports usable Supabase connectivity, not just navigator.onLine.
 * The browser flag is only a fast first signal; a server-verified session
 * is required before the app claims its backend is reachable.
 */
export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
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
        if (active) setIsOnline(true);
        return;
      }
      if (checking) return;
      checking = true;
      try {
        const { data, error } = await supabase.auth.getUser();
        if (active) setIsOnline(!error && Boolean(data.user));
      } catch {
        if (active) setIsOnline(false);
      } finally {
        checking = false;
      }
    };

    const onOnline = () => { void checkSupabase(); };
    const onOffline = () => { if (active) setIsOnline(false); };
    const onFocus = () => { void checkSupabase(); };
    const onBackendConnected = () => { if (active) setIsOnline(true); };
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
    void checkSupabase();

    return () => {
      active = false;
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
