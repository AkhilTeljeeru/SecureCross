import React, { useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { NotificationsProvider } from './context/NotificationsContext';
import { Header } from './components/Header';
import { DashboardView } from './features/dashboard/DashboardView';
import { NewWithdrawalView } from './features/withdrawals/NewWithdrawalView';
import { HomeBranchDashboardView } from './features/home-branch/HomeBranchDashboardView';
import { TransactionHistoryView } from './features/transactions/TransactionHistoryView';
import { AuditLogView } from './features/audit/AuditLogView';
import { SecurityTestLabView } from './features/tests/SecurityTestLabView';
import { DocsView } from './features/docs/DocsView';
import { BanksDirectoryView } from './features/banks/BanksDirectoryView';
import { WithdrawalApplication, BranchNotification } from './api/types';
import { api } from './api/client';

function AppContent() {
  const { loading, switchRole, switchBranch } = useAuth();
  const [currentView, setCurrentView] = useState<string>('dashboard');
  const [auditFilterTxId, setAuditFilterTxId] = useState<string | undefined>(undefined);
  const [resumedApplication, setResumedApplication] = useState<WithdrawalApplication | null>(null);
  const [refreshKey, setRefreshKey] = useState<number>(0);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F5F7FB] flex flex-col items-center justify-center space-y-3">
        <div className="w-8 h-8 border-2 border-[#2563EB] border-t-transparent rounded-full animate-spin" />
        <span className="text-xs font-medium text-[#64748B]">Initializing SecureCross Engine...</span>
      </div>
    );
  }

  const handleNavigateToAuditWithTx = (txId?: string) => {
    setAuditFilterTxId(txId);
    setCurrentView('audit');
  };

  const handleResumeApprovedApplication = async (app: WithdrawalApplication) => {
    try {
      await switchRole('OPERATOR');
      await switchBranch(app.visiting_branch_id);
    } catch {
      // fallback if branch switching is already aligned
    }
    setResumedApplication(app);
    setCurrentView('new_withdrawal');
  };

  const handleOpenNotification = async (notif: BranchNotification) => {
    if (
      notif.event_type === 'WITHDRAWAL_APPLICATION_APPROVED' ||
      notif.event_type === 'WITHDRAWAL_APPLICATION_REJECTED'
    ) {
      try {
        const app = await api.getWithdrawalApplication(notif.application_id);
        if (app.status === 'APPROVED') {
          await handleResumeApprovedApplication(app);
          return;
        }
      } catch {
        // fallback to home branch dashboard
      }
    }
    setCurrentView('home_branch');
  };

  return (
    <div className="min-h-screen bg-[#F5F7FB] text-[#172554] flex flex-col font-sans selection:bg-[#EFF6FF] selection:text-[#2563EB]">
      <Header
        currentView={currentView}
        onNavigate={(view) => {
          setAuditFilterTxId(undefined);
          if (view !== 'new_withdrawal') {
            setResumedApplication(null);
          }
          setCurrentView(view);
        }}
        onOpenNotification={(n) => void handleOpenNotification(n)}
        onRefreshData={() => {
          setResumedApplication(null);
          setRefreshKey((k) => k + 1);
        }}
      />

      <main className="flex-1 pb-16">
        {currentView === 'dashboard' && (
          <DashboardView
            key={refreshKey}
            onStartWithdrawal={() => {
              setResumedApplication(null);
              setCurrentView('new_withdrawal');
            }}
            onViewHomeBranch={() => setCurrentView('home_branch')}
            onResumeApplication={(app) => void handleResumeApprovedApplication(app)}
            onViewTransactions={() => setCurrentView('history')}
            onViewAudit={() => setCurrentView('audit')}
            onViewBanks={() => setCurrentView('banks')}
            onViewTests={() => setCurrentView('tests')}
          />
        )}

        {currentView === 'new_withdrawal' && (
          <NewWithdrawalView
            key={`${refreshKey}_${resumedApplication?.id || 'fresh'}`}
            resumedApplication={resumedApplication}
            onApplicationCleared={() => setResumedApplication(null)}
            onOpenHomeBranchDashboard={() => setCurrentView('home_branch')}
            onFinish={() => {
              setResumedApplication(null);
              setCurrentView('dashboard');
            }}
            onViewAudit={() => setCurrentView('audit')}
          />
        )}

        {currentView === 'home_branch' && (
          <HomeBranchDashboardView
            key={refreshKey}
            onResumeApprovedApplication={(app) => void handleResumeApprovedApplication(app)}
            onViewAudit={() => setCurrentView('audit')}
          />
        )}

        {currentView === 'history' && (
          <TransactionHistoryView
            key={refreshKey}
            onViewAudit={handleNavigateToAuditWithTx}
          />
        )}

        {currentView === 'audit' && (
          <AuditLogView
            key={`${refreshKey}_${auditFilterTxId}`}
            initialTransactionId={auditFilterTxId}
          />
        )}

        {currentView === 'banks' && <BanksDirectoryView key={refreshKey} />}

        {currentView === 'tests' && <SecurityTestLabView />}

        {currentView === 'docs' && <DocsView />}
      </main>

      <footer className="border-t border-[#E2E8F0] bg-white py-4 px-6 text-center text-xs text-[#64748B]">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>SecureCross V2.0 Academic Banking Prototype · Cardless Cross-Branch Authorization</span>
          <span className="font-medium text-[#64748B]">Zero Real Financial Connections · Synthetic Data Model</span>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <NotificationsProvider>
        <AppContent />
      </NotificationsProvider>
    </AuthProvider>
  );
}
