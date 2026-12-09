import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, CloudDownload, CloudUpload, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { offlineStore, type OfflineSyncStatus, type OfflineCacheDiagnostics } from '../services/offlineStore';
import { downloadAllOfflineData } from '../services/offlineBootstrap';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

const emptyStatus: OfflineSyncStatus = {
  pending: 0,
  pendingUploads: 0,
  pendingUpdates: 0,
  pendingDeletions: 0,
  failedOperations: 0,
  lastSuccessfulSync: null,
  lastError: null,
};

export const OfflineSyncPanel: React.FC = () => {
  const { userId } = useAuth();
  const isOnline = useOnlineStatus();
  const browserOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const connectionLabel = !browserOnline ? 'انٹرنیٹ بند' : isOnline ? 'Supabase سے رابطہ موجود' : 'Supabase سرور دستیاب نہیں';
  const [status, setStatus] = useState<OfflineSyncStatus>(emptyStatus);
  const [cache, setCache] = useState<OfflineCacheDiagnostics>({ database: 'unavailable', students: 0, classes: 0, attendance: 0, lessonRecords: 0, error: null });
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState('');
  const [downloaded, setDownloaded] = useState<{ classes: number; students: number; attendance: number; lessonRecords: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [nextStatus, nextCache] = await Promise.all([offlineStore.getSyncStatus(), offlineStore.getCacheDiagnostics()]);
      setStatus(nextStatus);
      setCache(nextCache);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'LOCAL_SYNC_STATUS_UNAVAILABLE');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const update = () => { void refresh(); };
    const onSyncError = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      setError(detail?.message ?? 'SYNC_FAILED');
      void refresh();
    };
    window.addEventListener('hazri:offline-queue-changed', update);
    window.addEventListener('hazri:offline-synced', update);
    window.addEventListener('hazri:offline-sync-error', onSyncError);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('hazri:offline-queue-changed', update);
      window.removeEventListener('hazri:offline-synced', update);
      window.removeEventListener('hazri:offline-sync-error', onSyncError);
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, [refresh]);

  const downloadNow = async () => {
    if (!userId) return;
    setDownloading(true);
    setError(null);
    setDownloaded(null);
    setDownloadMessage('ڈیٹا حاصل کیا جا رہا ہے…');
    try {
      const result = await downloadAllOfflineData(userId, setDownloadMessage);
      setDownloaded(result);
      setDownloadMessage('تمام ڈیٹا فون میں محفوظ ہو گیا۔');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OFFLINE_DOWNLOAD_FAILED');
      setDownloadMessage('ڈاؤن لوڈ مکمل نہیں ہوا۔ انٹرنیٹ اور لاگ اِن چیک کرکے دوبارہ کوشش کریں۔');
      await refresh();
    } finally {
      setDownloading(false);
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    setError(null);
    try {
      await offlineStore.sync();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SYNC_FAILED');
      await refresh();
    } finally {
      setSyncing(false);
    }
  };

  const lastSync = status.lastSuccessfulSync
    ? new Date(status.lastSuccessfulSync).toLocaleString()
    : 'ابھی تک نہیں ہوئی';

  return (
    <section aria-labelledby="offline-sync-heading" className="bg-white rounded-2xl border border-[#E2E8F0] p-4 md:p-5 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="offline-sync-heading" className="text-base font-bold text-[#0F172A]">آف لائن ڈیٹا اور Sync</h2>
          <p className="text-xs text-[#64748B] mt-1">مقامی طور پر محفوظ تبدیلیاں انٹرنیٹ واپس آنے پر بھیجی جاتی ہیں۔</p>
        </div>
        <span className={`shrink-0 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ${isOnline ? 'bg-[#DCFCE7] text-[#166534]' : 'bg-[#FFEDD5] text-[#9A3412]'}`}>
          {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
          {connectionLabel}
        </span>
      </div>

      <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-bold text-[#334155]">مقامی ڈیٹا کی جانچ</p>
          <span className={`text-xs font-bold ${cache.database === 'ready' ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>{cache.database === 'ready' ? 'IndexedDB تیار' : 'IndexedDB دستیاب نہیں'}</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-[#475569]">
          <span>طلبہ: <b>{cache.students}</b></span>
          <span>درجے: <b>{cache.classes}</b></span>
          <span>حاضری: <b>{cache.attendance}</b></span>
          <span>سبق: <b>{cache.lessonRecords}</b></span>
        </div>
        {cache.error && <p role="alert" className="text-xs text-[#B91C1C]">{cache.error}</p>}
      </div>

      <div className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA] p-3 space-y-2">
        <p className="text-sm font-bold text-[#115E59]">پورا ڈیٹا آف لائن محفوظ کریں</p>
        <p className="text-xs text-[#475569]">کلاسیں، فعال و غیر فعال طلبہ، مکمل حاضری اور سبق کی ہسٹری اس فون میں ڈاؤن لوڈ ہوگی۔</p>
        <button type="button" onClick={downloadNow} disabled={!browserOnline || !userId || downloading || syncing} className="min-h-[46px] w-full rounded-xl bg-[#0F766E] text-white font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed">
          <CloudDownload className={`w-4 h-4 ${downloading ? 'animate-bounce' : ''}`} />
          {downloading ? 'ڈیٹا ڈاؤن لوڈ ہو رہا ہے…' : 'تمام ڈیٹا ڈاؤن لوڈ کریں'}
        </button>
        {downloadMessage && <p aria-live="polite" className="text-xs font-medium text-[#115E59]">{downloadMessage}</p>}
        {downloaded && <p className="text-xs text-[#166534]">محفوظ: {downloaded.classes} کلاسیں، {downloaded.students} طلبہ، {downloaded.attendance} حاضری ریکارڈ، {downloaded.lessonRecords} سبق ریکارڈ۔</p>}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-xl bg-[#F8FAFC] p-3"><p className="text-xs text-[#64748B]">کل زیرِ التوا</p><p className="text-xl font-bold tabular-nums">{loading ? '…' : status.pending}</p></div>
        <div className="rounded-xl bg-[#F8FAFC] p-3"><p className="text-xs text-[#64748B]">نئے ریکارڈ</p><p className="text-xl font-bold tabular-nums">{status.pendingUploads}</p></div>
        <div className="rounded-xl bg-[#F8FAFC] p-3"><p className="text-xs text-[#64748B]">تبدیلیاں</p><p className="text-xl font-bold tabular-nums">{status.pendingUpdates}</p></div>
        <div className="rounded-xl bg-[#F8FAFC] p-3"><p className="text-xs text-[#64748B]">حذف</p><p className="text-xl font-bold tabular-nums">{status.pendingDeletions}</p></div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B]">
        <span>آخری کامیاب سرور رابطہ: {lastSync}</span>
        <span className="inline-flex items-center gap-1">
          {status.pending === 0 && status.failedOperations === 0
            ? <><CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A]" /> تمام تبدیلیاں Sync ہیں</>
            : <><CloudUpload className="w-3.5 h-3.5 text-[#D97706]" /> تبدیلیاں مقامی طور پر محفوظ ہیں</>}
        </span>
      </div>

      {(status.failedOperations > 0 || error || status.lastError) && (
        <div role="alert" className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-3 text-xs text-[#991B1B] flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error || status.lastError || `${status.failedOperations} تبدیلیاں دوبارہ بھیجنے کی منتظر ہیں۔`}</span>
        </div>
      )}

      <button type="button" onClick={syncNow} disabled={!browserOnline || syncing || downloading} className="min-h-[44px] w-full rounded-xl bg-[#0F766E] text-white font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed">
        <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
        {syncing ? 'Sync ہو رہا ہے…' : 'ابھی Sync کریں'}
      </button>
    </section>
  );
};
