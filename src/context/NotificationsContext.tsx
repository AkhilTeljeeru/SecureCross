import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { BranchNotification, WithdrawalApplication } from '../api/types';
import { api } from '../api/client';
import { useAuth } from './AuthContext';

export interface RealtimeApplicationEvent {
  type: string;
  application?: WithdrawalApplication;
  notification?: BranchNotification;
  timestamp: string;
}

interface NotificationsContextType {
  notifications: BranchNotification[];
  unreadCount: number;
  homeBranchUnreadCount: number;
  visitingBranchUnreadCount: number;
  pendingHomeBranchCount: number;
  lastEvent: RealtimeApplicationEvent | null;
  toastNotification: BranchNotification | null;
  dismissToast: () => void;
  refreshNotifications: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
}

const NotificationsContext = createContext<NotificationsContextType | undefined>(undefined);

export const NotificationsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { operator } = useAuth();
  const [notifications, setNotifications] = useState<BranchNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [homeBranchUnreadCount, setHomeBranchUnreadCount] = useState<number>(0);
  const [visitingBranchUnreadCount, setVisitingBranchUnreadCount] = useState<number>(0);
  const [pendingHomeBranchCount, setPendingHomeBranchCount] = useState<number>(0);
  const [lastEvent, setLastEvent] = useState<RealtimeApplicationEvent | null>(null);
  const [toastNotification, setToastNotification] = useState<BranchNotification | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const seenNotifIdsRef = useRef<Set<string>>(new Set());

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
    refreshNotifications();
  }, [refreshNotifications, operator?.id, operator?.branch_id]);

  // Real-time WebSocket push + automatic SSE fallback
  useEffect(() => {
    if (!operator) return;

    let ws: WebSocket | null = null;
    let sse: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let closed = false;
    let wsConnectedOnce = false;
    let backoffMs = 1500;

    const handleRealtimePayload = (raw: string) => {
      try {
        const parsed = JSON.parse(raw);
        const evtType = parsed?.type;
        if (!evtType) return;

        if (
          evtType === 'withdrawal_application:submitted' ||
          evtType === 'withdrawal_application:decided' ||
          evtType === 'notification:created' ||
          evtType === 'notification:read' ||
          evtType === 'transaction:updated' ||
          evtType === 'init_sync'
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
        // ignore keep-alive or malformed messages
      }
    };

    const startSseFallback = () => {
      if (closed || sse) return;
      try {
        sse = new EventSource('/api/v1/notifications/stream');
        sse.onmessage = (e) => {
          handleRealtimePayload(e.data);
        };
        sse.onerror = () => {
          sse?.close();
          sse = null;
        };
      } catch {
        // ignore if EventSource unavailable
      }
    };

    const connectWs = () => {
      if (closed) return;
      try {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${protocol}//${window.location.host}/ws/notifications`);

        ws.onopen = () => {
          wsConnectedOnce = true;
          backoffMs = 1500;
          if (sse) {
            sse.close();
            sse = null;
          }
        };

        ws.onmessage = (e) => {
          handleRealtimePayload(e.data);
        };

        ws.onerror = () => {
          if (!wsConnectedOnce) {
            startSseFallback();
          }
        };

        ws.onclose = () => {
          if (closed) return;
          if (!wsConnectedOnce) {
            startSseFallback();
          }
          reconnectTimer = window.setTimeout(() => {
            backoffMs = Math.min(backoffMs * 1.5, 15000);
            connectWs();
          }, backoffMs);
        };
      } catch {
        startSseFallback();
      }
    };

    connectWs();

    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      if (sse) {
        try {
          sse.close();
        } catch {
          // ignore
        }
      }
    };
  }, [operator?.id, refreshNotifications, showToastIfNew]);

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
        dismissToast,
        refreshNotifications,
        markRead,
        markAllRead,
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
