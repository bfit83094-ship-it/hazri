import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    supabaseUrl.startsWith('http') &&
    !supabaseUrl.includes('YOUR_PROJECT_REF')
);

const CONNECTIVITY_FETCH_TIMEOUT_MS = 8000;

/** Bound every Supabase request. Android may report online while the route is dead;
 * aborting stalled requests lets service-level offline queues take over. */
const connectivityAwareFetch: typeof fetch = async (input, init) => {
  const controller = new AbortController();
  const upstreamSignal = init?.signal;
  const abortFromUpstream = () => controller.abort(upstreamSignal?.reason);
  if (upstreamSignal?.aborted) abortFromUpstream();
  else upstreamSignal?.addEventListener('abort', abortFromUpstream, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('SUPABASE_REQUEST_TIMEOUT')), CONNECTIVITY_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(response.status < 500 ? 'hazri:supabase-connected' : 'hazri:supabase-unavailable'));
    }
    return response;
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('hazri:supabase-unavailable'));
    throw error;
  } finally {
    clearTimeout(timer);
    upstreamSignal?.removeEventListener('abort', abortFromUpstream);
  }
};

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      global: { fetch: connectivityAwareFetch },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;
