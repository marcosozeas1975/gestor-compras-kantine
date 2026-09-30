import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getAppSettings } from './authService';

let cachedClient: SupabaseClient | null = null;
let cachedUrl = '';
let cachedAnonKey = '';

export function getSupabaseConfig() {
  const settings = getAppSettings();
  const url = settings.supabase.url.trim().replace(/\/$/, '');
  const anonKey = settings.supabase.anonKey.trim();
  return { url, anonKey, isConfigured: Boolean(url && anonKey) };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig().isConfigured;
}

export function getSupabaseClient(): SupabaseClient | null {
  const { url, anonKey, isConfigured } = getSupabaseConfig();
  if (!isConfigured) return null;

  if (!cachedClient || cachedUrl !== url || cachedAnonKey !== anonKey) {
    cachedClient = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    cachedUrl = url;
    cachedAnonKey = anonKey;
  }

  return cachedClient;
}

export function resetSupabaseClient(): void {
  cachedClient = null;
  cachedUrl = '';
  cachedAnonKey = '';
}
