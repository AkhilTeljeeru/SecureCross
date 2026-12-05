import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { BranchNotification, WithdrawalApplication } from '../api/types';
import { api, ApiError, getAccessToken } from '../api/client';
import { resolveNotificationsWsUrl } from '../config/env';
import { useAuth } from './AuthContext';

export interface RealtimeApplicationEvent {
  type: string;
  application?: WithdrawalApplication;
  notification?: BranchNotification;
  timestamp: string;
}

export type RealtimeConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'polling'
  | 'disconnected'
  | 'unauthorized';

export type RealtimeTransport = 'ws' | 'polling' | 'none';

interface NotificationsContextType {
  notifications: BranchNotification[];
  unreadCount: number;
  homeBranchUnreadCount: number;
  visitingBranchUnreadCount: number;
  pendingHomeBranchCount: number;
  lastEvent: RealtimeApplicationEvent | null;
  toastNotification: BranchNotification | null;
  connectionStatus: RealtimeConnectionStatus;
  transport: RealtimeTransport;
  reconnectAttempts: number;
  dismissToast: () => void;
  refreshNotifications: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  reconnectRealtime: () => void;
}

const MAX_WS_RETRIES = 5;
const BASE_BACKOFF_MS = 1500;
const MAX_BACKOFF_MS = 30000;
const FALLBACK_POLL_INTERVAL_MS = 10000;
const WS_KEEPALIVE_INTERVAL_MS = 25000;

const NotificationsContext = createContext<NotificationsContextType | undefined>(undefined);

function generateClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sc_tab_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export const NotificationsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { operator } = useAuth();
  const [notifications, setNotifications] = useState<BranchNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [homeBranchUnreadCount, setHomeBranchUnreadCount] = useState<number>(0);
  const [visitingBranchUnreadCount, setVisitingBranchUnreadCount] = useState<number>(0);
  const [pendingHomeBranchCount, setPendingHomeBranchCount] = useState<number>(0);
  const [lastEvent, setLastEvent] = useState<RealtimeApplicationEvent | null>(null);
  const [toastNotification, setToastNotification] = useState<BranchNotification | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<RealtimeConnectionStatus>('disconnected');
  const [transport, setTransport] = useState<RealtimeTransport>('none');
  const [reconnectAttempts, setReconnectAttempts] = useState<number>(0);
  const [manualReconnectTrigger, setManualReconnectTrigger] = useState<number>(0);

  const toastTimerRef = useRef<number | null>(null);
  const seenNotifIdsRef = useRef<Set<string>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);
  const clientIdRef = useRef<string>(generateClientId());

  const showToastIfNew = useCallback(
    (incomingNotif?: BranchNotification) => {
      if (!incomingNotif || seenNotifIdsRef.current.has(incomingNotif.id)) return;
      if (
        operator?.branch_id &&
        operator.role !== 'AUDITOR' &&
        incomingNotif.target_branch_id !== operator.branch_id
      ) {
        return;
      }
      seenNotifIdsRef.current.add(incomingNotif.id);
      setToastNotification(incomingNotif);
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setToastNotification(null);
      }, 6500);
    },
    [operator?.branch_id, operator?.role]
  );

  const refreshNotifications = useCallback(async () => {
    if (!operator) return;
    try {
      const res = await api.getNotifications();
      setNotifications(res.notifications || []);
      setUnreadCount(res.unread_count || 0);
      setHomeBranchUnreadCount(res.home_branch_unread_count || 0);
      setVisitingBranchUnreadCount(res.visiting_branch_unread_count || 0);
      setPendingHomeBranchCount(res.pending_home_branch_applications_count || 0);
      for (const n of res.notifications || []) {
        seenNotifIdsRef.current.add(n.id);
      }
    } catch (err) {
      console.error('Failed to sync notifications', err);
    }
  }, [operator]);

  useEffect(() => {
    void refreshNotifications();
  }, [refreshNotifications, operator?.id, operator?.branch_id]);

  // Authenticated WebSocket push with duplicate guard, bounded exponential backoff, and controlled polling fallback
  useEffect(() => {
    if (!operator) {
      setConnectionStatus('disconnected');
      setTransport('none');
      setReconnectAttempts(0);
      return;
    }

    let closed = false;
    let retryCount = 0;
    let reconnectTimer: number | null = null;
    let pollTimer: number | null = null;
    let pingTimer: number | null = null;

    const clearTimers = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const closeActiveSocket = (reason = 'Closing previous connection') => {
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      const existing = wsRef.current;
      if (existing) {
        wsRef.current = null;
        try {
          existing.onopen = null;
          existing.onmessage = null;
          existing.onerror = null;
          existing.onclose = null;
          if (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING) {
            existing.close(1000, reason);
          }
        } catch {
          // ignore close errors
        }
      }
    };

    const startPollingFallback = () => {
      if (closed || pollTimer !== null) return;
      setConnectionStatus('polling');
      setTransport('polling');

      const executePoll = () => {
        if (closed) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        void refreshNotifications();
      };

      executePoll();
      pollTimer = window.setInterval(executePoll, FALLBACK_POLL_INTERVAL_MS);
    };

    const handleRealtimePayload = (raw: string) => {
      try {
        const parsed = JSON.parse(raw);
        const evtType = parsed?.type;
        if (!evtType || evtType === 'pong') return;

        if (evtType === 'init_sync') {
          setConnectionStatus('connected');
          setTransport('ws');
          return;
        }

        if (
          evtType === 'withdrawal_application:submitted' ||
          evtType === 'withdrawal_application:decided' ||
          evtType === 'notification:created' ||
          evtType === 'notification:read' ||
          evtType === 'transaction:updated'
        ) {
          if (parsed?.data?.notification) {
            showToastIfNew(parsed.data.notification as BranchNotification);
          }
          setLastEvent({
            type: evtType,
            application: parsed?.data?.application,
            notification: parsed?.data?.notification,
            timestamp: parsed?.timestamp || new Date().toISOString(),
          });
          void refreshNotifications();
        }
      } catch {
        // ignore keep-alive or malformed payloads
      }
    };

    const scheduleReconnectOrFallback = (closeCode?: number) => {
      if (closed) return;

      if (closeCode === 4401 || closeCode === 4403) {
        setConnectionStatus('unauthorized');
        setTransport('none');
        return;
      }

      if (retryCount >= MAX_WS_RETRIES) {
        startPollingFallback();
        return;
      }

      retryCount += 1;
      setReconnectAttempts(retryCount);
      setConnectionStatus('reconnecting');

      const jitterMs = Math.floor(Math.random() * 500);
      const delayMs = Math.min(BASE_BACKOFF_MS * Math.pow(2, retryCount - 1), MAX_BACKOFF_MS) + jitterMs;

      reconnectTimer = window.setTimeout(() => {
        void connectWs();
      }, delayMs);
    };

    const connectWs = async () => {
      if (closed) return;

      closeActiveSocket('Replacing socket before reconnect');
      setConnectionStatus(retryCount > 0 ? 'reconnecting' : 'connecting');

      let ticket: string | null = null;
      let fallbackToken: string | null = null;

      try {
        const ticketRes = await api.createWsTicket();
        ticket = ticketRes.ticket;
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          setConnectionStatus('unauthorized');
          setTransport('none');
          return;
        }
        // Backward compatibility if backend build does not expose /auth/ws-ticket yet
        fallbackToken = getAccessToken();
      }

      if (closed) return;

      let wsUrl: string;
      try {
        wsUrl = resolveNotificationsWsUrl({
          ticket,
          clientId: clientIdRef.current,
        });
      } catch (err) {
        console.error('Invalid WebSocket URL configuration', err);
        startPollingFallback();
        return;
      }

      try {
        const socket = new WebSocket(wsUrl);
        wsRef.current = socket;

        socket.onopen = () => {
          if (closed || wsRef.current !== socket) {
            socket.close(1000, 'Stale socket');
            return;
          }
          retryCount = 0;
          setReconnectAttempts(0);
          if (pollTimer !== null) {
            window.clearInterval(pollTimer);
            pollTimer = null;
          }

          if (!ticket && fallbackToken) {
            try {
              socket.send(
                JSON.stringify({
                  type: 'auth',
                  token: fallbackToken,
                  client_id: clientIdRef.current,
                })
              );
            } catch {
              // ignore
            }
          }

          setConnectionStatus('connected');
          setTransport('ws');

          pingTimer = window.setInterval(() => {
            if (socket.readyState === WebSocket.OPEN) {
              try {
                socket.send(JSON.stringify({ type: 'ping' }));
              } catch {
                // ignore
              }
            }
          }, WS_KEEPALIVE_INTERVAL_MS);
        };

        socket.onmessage = (event) => {
          if (wsRef.current !== socket) return;
          handleRealtimePayload(event.data);
        };

        socket.onerror = () => {
          // Handled via onclose lifecycle with bounded backoff & polling fallback
        };

        socket.onclose = (event) => {
          if (wsRef.current === socket) {
            wsRef.current = null;
          }
          if (pingTimer !== null) {
            window.clearInterval(pingTimer);
            pingTimer = null;
          }
          if (!closed) {
            scheduleReconnectOrFallback(event.code);
          }
        };
      } catch {
        scheduleReconnectOrFallback();
      }
    };

    void connectWs();

    const handleVisibilityChange = () => {
      if (
        !closed &&
        document.visibilityState === 'visible' &&
        pollTimer !== null
      ) {
        void refreshNotifications();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearTimers();
      closeActiveSocket('NotificationsProvider cleanup');
    };
  }, [operator?.id, operator?.branch_id, manualReconnectTrigger, refreshNotifications, showToastIfNew]);

  const reconnectRealtime = useCallback(() => {
    setReconnectAttempts(0);
    setManualReconnectTrigger((c) => c + 1);
  }, []);

  const markRead = async (id: string) => {
    try {
      await api.markNotificationRead(id);
      await refreshNotifications();
    } catch (e) {
      console.error('Failed to mark notification read', e);
    }
  };

  const markAllRead = async () => {
    try {
      await api.markAllNotificationsRead();
      await refreshNotifications();
    } catch (e) {
      console.error('Failed to mark all notifications read', e);
    }
  };

  const dismissToast = () => {
    setToastNotification(null);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  };

  return (
    <NotificationsContext.Provider
      value={{
        notifications,
        unreadCount,
        homeBranchUnreadCount,
        visitingBranchUnreadCount,
        pendingHomeBranchCount,
        lastEvent,
        toastNotification,
        connectionStatus,
        transport,
        reconnectAttempts,
        dismissToast,
        refreshNotifications,
        markRead,
        markAllRead,
        reconnectRealtime,
      }}
    >
      {children}
    </NotificationsContext.Provider>
  );
};

export const useNotifications = () => {
  const ctx = useContext(NotificationsContext);
  if (!ctx) {
    throw new Error('useNotifications must be used within a NotificationsProvider');
  }
  return ctx;
};
