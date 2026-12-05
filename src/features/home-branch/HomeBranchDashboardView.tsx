import React, { useState, useEffect, useCallback } from 'react';
import { api, ApiError } from '../../api/client';
import { Branch, WithdrawalApplication, WithdrawalApplicationStatus } from '../../api/types';
import { useAuth } from '../../context/AuthContext';
import { useNotifications } from '../../context/NotificationsContext';
import {
  Landmark,
  CheckCircle2,
  XCircle,
  Clock,
  Search,
  RefreshCw,
  ShieldCheck,
  Building2,
  UserCheck,
  AlertTriangle,
  ArrowRight,
  Fingerprint,
  ScanFace,
  BellRing,
  X,
  FileText,
} from 'lucide-react';

interface HomeBranchDashboardViewProps {
  onResumeApprovedApplication?: (app: WithdrawalApplication) => void;
  onViewAudit?: () => void;
}

const STATUS_BADGES: Record<WithdrawalApplicationStatus, string> = {
  PENDING_HOME_BRANCH_APPROVAL: 'bg-amber-50 border-amber-200 text-[#D97706]',
  APPROVED: 'bg-green-50 border-green-200 text-[#16A34A]',
  REJECTED: 'bg-red-50 border-red-200 text-[#DC2626]',
  COMPLETED: 'bg-[#EFF6FF] border-blue-200 text-[#2563EB]',
  EXPIRED: 'bg-slate-100 border-slate-200 text-[#64748B]',
};

const STATUS_LABELS: Record<WithdrawalApplicationStatus, string> = {
  PENDING_HOME_BRANCH_APPROVAL: 'Pending Approval',
  APPROVED: 'Approved · Ready',
  REJECTED: 'Rejected',
  COMPLETED: 'Dispensed',
  EXPIRED: 'Expired',
};

export const HomeBranchDashboardView: React.FC<HomeBranchDashboardViewProps> = ({
  onResumeApprovedApplication,
  onViewAudit,
}) => {
  const { operator, branch, switchRole, switchBranch } = useAuth();
  const { notifications, lastEvent, markRead, refreshNotifications, connectionStatus, reconnectRealtime } =
    useNotifications();

  const [applications, setApplications] = useState<WithdrawalApplication[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedApp, setSelectedApp] = useState<WithdrawalApplication | null>(null);

  const [decisionNotes, setDecisionNotes] = useState<string>('');
  const [rejectionReasonCode, setRejectionReasonCode] = useState<string>('HOME_BRANCH_CUSTOMER_NOT_CLEARED');
  const [submittingDecision, setSubmittingDecision] = useState<boolean>(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionSuccess, setDecisionSuccess] = useState<string | null>(null);
  const [branchSwitchBusy, setBranchSwitchBusy] = useState<boolean>(false);

  const loadApplications = useCallback(async () => {
    try {
      setLoading(true);
      const [appsRes, brRes] = await Promise.all([
        api.getHomeBranchApplications(),
        api.getBranches(),
      ]);
      const list = appsRes.applications || [];
      setApplications(list);
      setBranches(brRes.branches || []);
      setSelectedApp((prev) => (prev ? list.find((a) => a.id === prev.id) || prev : null));
    } catch (err) {
      console.error('Failed to load Home Branch applications', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadApplications();
  }, [loadApplications, operator?.id, operator?.branch_id]);

  useEffect(() => {
    if (
      lastEvent &&
      (lastEvent.type === 'withdrawal_application:submitted' ||
        lastEvent.type === 'withdrawal_application:decided' ||
        lastEvent.type === 'transaction:updated' ||
        lastEvent.type === 'init_sync')
    ) {
      void loadApplications();
    }
  }, [lastEvent, loadApplications]);

  const handleOpenReview = (app: WithdrawalApplication) => {
    setSelectedApp(app);
    setDecisionNotes('');
    setDecisionError(null);
    setDecisionSuccess(null);
  };

  const handleApprove = async () => {
    if (!selectedApp) return;
    setSubmittingDecision(true);
    setDecisionError(null);
    setDecisionSuccess(null);
    try {
      const res = await api.approveHomeBranchApplication(selectedApp.id, {
        notes: decisionNotes.trim() || undefined,
      });
      setSelectedApp(res.application);
      setDecisionSuccess(
        `Application ${res.application.application_reference} approved. Real-time approval notification sent to ${res.application.visiting_branch_name}.`
      );
      await Promise.all([loadApplications(), refreshNotifications()]);
    } catch (err: any) {
      setDecisionError(err instanceof ApiError ? err.message : 'Failed to approve application');
    } finally {
      setSubmittingDecision(false);
    }
  };

  const handleReject = async () => {
    if (!selectedApp) return;
    const trimmedNotes = decisionNotes.trim();
    if (trimmedNotes.length < 3) {
      setDecisionError('A rejection reason (minimum 3 characters) is required before declining an application.');
      return;
    }
    setSubmittingDecision(true);
    setDecisionError(null);
    setDecisionSuccess(null);
    try {
      const res = await api.rejectHomeBranchApplication(selectedApp.id, {
        notes: trimmedNotes,
        reason_code: rejectionReasonCode,
      });
      setSelectedApp(res.application);
      setDecisionSuccess(
        `Application ${res.application.application_reference} rejected. Rejection alert sent to ${res.application.visiting_branch_name}.`
      );
      await Promise.all([loadApplications(), refreshNotifications()]);
    } catch (err: any) {
      setDecisionError(err instanceof ApiError ? err.message : 'Failed to reject application');
    } finally {
      setSubmittingDecision(false);
    }
  };

  const handleSwitchBranch = async (branchId: string) => {
    if (!branchId) return;
    setBranchSwitchBusy(true);
    try {
      await switchBranch(branchId);
      await Promise.all([loadApplications(), refreshNotifications()]);
    } catch (err) {
      console.error('Failed to switch terminal branch', err);
    } finally {
      setBranchSwitchBusy(false);
    }
  };

  const pendingCount = applications.filter((a) => a.status === 'PENDING_HOME_BRANCH_APPROVAL').length;
  const approvedCount = applications.filter((a) => a.status === 'APPROVED').length;
  const completedCount = applications.filter((a) => a.status === 'COMPLETED').length;
  const rejectedCount = applications.filter((a) => a.status === 'REJECTED').length;

  const filtered = applications.filter((app) => {
    const matchesStatus = statusFilter === 'ALL' || app.status === statusFilter;
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      app.application_reference.toLowerCase().includes(q) ||
      app.customer_name.toLowerCase().includes(q) ||
      app.customer_reference.toLowerCase().includes(q) ||
      app.visiting_branch_name.toLowerCase().includes(q) ||
      app.home_branch_name.toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  const unreadHomeNotifications = notifications.filter(
    (n) => n.status === 'UNREAD' && n.target_scope === 'HOME_BRANCH'
  );

  const canDecideSelectedApp = Boolean(
    selectedApp &&
      selectedApp.status === 'PENDING_HOME_BRANCH_APPROVAL' &&
      operator?.role === 'MANAGER' &&
      (!operator.branch_id || operator.branch_id === selectedApp.home_branch_id) &&
      operator.branch_id !== selectedApp.visiting_branch_id
  );

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-5 sm:py-8 space-y-6">
      {/* Header Banner */}
      <div className="p-5 sm:p-6 rounded-xl bg-white border border-[#E2E8F0] shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] sm:text-xs font-semibold text-[#2563EB]">
            <Landmark className="w-3.5 h-3.5" />
            <span>REGISTERED HOME BRANCH AUTHORIZATION DESK</span>
            <span className="text-slate-300">·</span>
            <span>RBAC &amp; SEGREGATION OF DUTIES ENFORCED</span>
            <span className="text-slate-300">·</span>
            <span
              className={`inline-flex items-center gap-1 font-mono text-[10px] px-2 py-0.5 rounded border ${
                connectionStatus === 'connected'
                  ? 'bg-green-50 border-green-200 text-[#16A34A]'
                  : connectionStatus === 'polling'
                  ? 'bg-amber-50 border-amber-200 text-[#D97706]'
                  : connectionStatus === 'reconnecting' || connectionStatus === 'connecting'
                  ? 'bg-[#EFF6FF] border-blue-200 text-[#2563EB]'
                  : 'bg-red-50 border-red-200 text-[#DC2626]'
              }`}
            >
              {connectionStatus === 'connected'
                ? 'LIVE · WS'
                : connectionStatus === 'polling'
                ? 'FALLBACK · POLLING'
                : connectionStatus === 'reconnecting'
                ? 'RECONNECTING WS'
                : connectionStatus === 'connecting'
                ? 'CONNECTING WS'
                : connectionStatus === 'unauthorized'
                ? 'WS AUTH REQUIRED'
                : 'OFFLINE'}
            </span>
            {connectionStatus === 'polling' && (
              <button
                type="button"
                onClick={reconnectRealtime}
                className="text-[10px] font-semibold text-[#2563EB] hover:underline cursor-pointer"
              >
                Retry Live WS
              </button>
            )}
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#172554]">
            Home Branch Withdrawal Applications
          </h1>
          <p className="text-xs sm:text-sm text-[#64748B] max-w-2xl leading-relaxed">
            Review real-time cross-branch withdrawal requests sent by visiting branches, inspect verified biometric confidence and account balances, and authorize or decline disbursements.
          </p>
        </div>

        {/* Active Terminal Binding & Role Quick Switch */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
          {branches.length > 0 && (
            <div className="flex flex-col gap-1">
              <label
                htmlFor="home-branch-terminal-select"
                className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]"
              >
                Active Terminal Branch
              </label>
              <select
                id="home-branch-terminal-select"
                value={branch?.id || ''}
                disabled={branchSwitchBusy}
                onChange={(e) => handleSwitchBranch(e.target.value)}
                className="min-h-[44px] px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-medium text-[#172554] focus:outline-none focus:border-[#2563EB]"
              >
                <option value="">All Branches / Unassigned</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.branch_code})
                  </option>
                ))}
              </select>
            </div>
          )}

          {operator?.role !== 'MANAGER' && (
            <button
              type="button"
              onClick={() => void switchRole('HOME_MANAGER')}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold flex items-center justify-center gap-2 shadow-xs cursor-pointer self-end"
            >
              <UserCheck className="w-4 h-4" />
              <span>Switch to Home Manager</span>
            </button>
          )}
        </div>
      </div>

      {/* Segregation of Duties / Terminal Scoping Advisory */}
      {operator?.role !== 'MANAGER' && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
            <div>
              <span className="font-bold text-[#172554] block">
                Read-Only Preview ({operator?.role} Role)
              </span>
              <span className="text-[#64748B]">
                Only a registered Home Branch Manager (`MANAGER`) can approve or reject incoming withdrawal applications.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void switchRole('HOME_MANAGER')}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-[#D97706] font-semibold shrink-0 cursor-pointer"
          >
            Assume Home Branch Manager
          </button>
        </div>
      )}

      {/* KPI Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-4 sm:p-5 rounded-xl bg-white border border-[#E2E8F0] shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-[#64748B]">
            <span>Pending Home Approval</span>
            <div className="w-7 h-7 rounded-lg bg-amber-50 flex items-center justify-center">
              <Clock className="w-4 h-4 text-[#D97706]" />
            </div>
          </div>
          <span className="text-2xl sm:text-3xl font-bold text-[#D97706] font-mono tabular-nums mt-2 block">
            {pendingCount}
          </span>
          <span className="text-[11px] text-[#64748B] block mt-1">
            Awaiting manager decision
          </span>
        </div>

        <div className="p-4 sm:p-5 rounded-xl bg-white border border-[#E2E8F0] shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-[#64748B]">
            <span>Approved · Ready to Dispense</span>
            <div className="w-7 h-7 rounded-lg bg-green-50 flex items-center justify-center">
              <CheckCircle2 className="w-4 h-4 text-[#16A34A]" />
            </div>
          </div>
          <span className="text-2xl sm:text-3xl font-bold text-[#16A34A] font-mono tabular-nums mt-2 block">
            {approvedCount}
          </span>
          <span className="text-[11px] text-[#64748B] block mt-1">
            Cleared for visiting branch gate
          </span>
        </div>

        <div className="p-4 sm:p-5 rounded-xl bg-white border border-[#E2E8F0] shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-[#64748B]">
            <span>Dispensed / Completed</span>
            <div className="w-7 h-7 rounded-lg bg-[#EFF6FF] flex items-center justify-center">
              <ShieldCheck className="w-4 h-4 text-[#2563EB]" />
            </div>
          </div>
          <span className="text-2xl sm:text-3xl font-bold text-[#2563EB] font-mono tabular-nums mt-2 block">
            {completedCount}
          </span>
          <span className="text-[11px] text-[#64748B] block mt-1">
            Single-use token redeemed
          </span>
        </div>

        <div className="p-4 sm:p-5 rounded-xl bg-white border border-[#E2E8F0] shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-[#64748B]">
            <span>Declined / Blocked</span>
            <div className="w-7 h-7 rounded-lg bg-red-50 flex items-center justify-center">
              <XCircle className="w-4 h-4 text-[#DC2626]" />
            </div>
          </div>
          <span className="text-2xl sm:text-3xl font-bold text-[#DC2626] font-mono tabular-nums mt-2 block">
            {rejectedCount}
          </span>
          <span className="text-[11px] text-[#64748B] block mt-1">
            Denied by Home Branch
          </span>
        </div>
      </div>

      {/* Live Incoming Notifications Strip */}
      {unreadHomeNotifications.length > 0 && (
        <div className="p-4 rounded-xl bg-[#EFF6FF] border border-blue-200 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-[#2563EB] flex items-center gap-2">
              <BellRing className="w-4 h-4" />
              <span>Real-Time Registered Branch Alerts ({unreadHomeNotifications.length} Unread)</span>
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {unreadHomeNotifications.slice(0, 4).map((notif) => (
              <div
                key={notif.id}
                className="p-3 rounded-lg bg-white border border-blue-200 flex items-start justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-bold text-[#172554] block">{notif.title}</span>
                  <p className="text-[11px] text-[#64748B] mt-0.5">{notif.message}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void markRead(notif.id);
                    const match = applications.find((a) => a.id === notif.application_id);
                    if (match) handleOpenReview(match);
                  }}
                  className="text-[11px] font-semibold text-[#2563EB] hover:underline shrink-0 cursor-pointer"
                >
                  Review
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="p-4 rounded-xl bg-white border border-[#E2E8F0] shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0">
          {[
            { id: 'ALL', label: `All (${applications.length})` },
            { id: 'PENDING_HOME_BRANCH_APPROVAL', label: `Pending (${pendingCount})` },
            { id: 'APPROVED', label: `Approved (${approvedCount})` },
            { id: 'COMPLETED', label: `Dispensed (${completedCount})` },
            { id: 'REJECTED', label: `Rejected (${rejectedCount})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                statusFilter === tab.id
                  ? 'bg-[#2563EB] text-white shadow-2xs'
                  : 'bg-[#F8FAFC] text-[#64748B] hover:text-[#172554] border border-[#E2E8F0]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search ref, customer, branch..."
              className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#172554] placeholder-[#64748B] focus:outline-none focus:border-[#2563EB]"
            />
          </div>

          <button
            type="button"
            onClick={() => void loadApplications()}
            disabled={loading}
            className="min-h-[40px] px-3 py-2 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-50 text-xs font-medium text-[#172554] flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#2563EB]' : 'text-[#64748B]'}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Applications Ledger */}
      <div className="rounded-xl bg-white border border-[#E2E8F0] shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#64748B]">
            Loading registered Home Branch applications...
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 sm:p-12 text-center space-y-2.5">
            <Landmark className="w-9 h-9 text-slate-400 mx-auto" />
            <p className="text-sm font-bold text-[#172554]">
              No withdrawal applications in queue
            </p>
            <p className="text-xs text-[#64748B] max-w-md mx-auto leading-relaxed">
              {branch
                ? `No cross-branch withdrawal requests have been routed to ${branch.name} yet. When a visiting branch submits a verified customer application, it will appear here in real time.`
                : 'No cross-branch withdrawal applications exist yet. Initiate a withdrawal from a visiting branch to submit a real-time application to the registered Home Branch.'}
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Cards (< md) */}
            <div className="md:hidden divide-y divide-[#E2E8F0]">
              {filtered.map((app) => (
                <div key={app.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-xs text-[#172554] block">
                        {app.application_reference}
                      </span>
                      <span className="text-xs font-semibold text-[#172554] block mt-0.5">
                        {app.customer_name}
                      </span>
                    </div>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded border uppercase ${
                        STATUS_BADGES[app.status]
                      }`}
                    >
                      {STATUS_LABELS[app.status]}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px] text-[#64748B] bg-[#F8FAFC] p-3 rounded-lg border border-[#E2E8F0]">
                    <div>
                      <span className="block text-[10px] uppercase">Amount</span>
                      <span className="font-mono font-bold text-sm text-[#16A34A] tabular-nums">
                        ₹{app.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase">Face / Liveness</span>
                      <span className="font-mono font-semibold text-[#172554]">
                        {(app.biometric_summary.face_confidence * 100).toFixed(0)}% /{' '}
                        {(app.biometric_summary.liveness_score * 100).toFixed(0)}%
                      </span>
                    </div>
                    <div className="col-span-2 pt-1 border-t border-[#E2E8F0]">
                      <span>Visiting: </span>
                      <strong className="text-[#172554]">{app.visiting_branch_name}</strong>
                    </div>
                    <div className="col-span-2">
                      <span>Home: </span>
                      <strong className="text-[#172554]">{app.home_branch_name}</strong>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleOpenReview(app)}
                    className="w-full min-h-[44px] px-4 py-2 rounded-lg bg-[#EFF6FF] hover:bg-blue-100 border border-blue-200 text-[#2563EB] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <span>
                      {app.status === 'PENDING_HOME_BRANCH_APPROVAL'
                        ? 'Review & Decide'
                        : 'Inspect Application'}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B] text-[11px] uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Application Ref</th>
                    <th className="py-3 px-4 font-semibold">Customer</th>
                    <th className="py-3 px-4 font-semibold">Visiting Branch</th>
                    <th className="py-3 px-4 font-semibold">Home Branch</th>
                    <th className="py-3 px-4 font-semibold text-right">Amount</th>
                    <th className="py-3 px-4 font-semibold">Biometrics</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {filtered.map((app) => (
                    <tr
                      key={app.id}
                      onClick={() => handleOpenReview(app)}
                      className="hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className="font-mono font-bold text-[#172554] block">
                          {app.application_reference}
                        </span>
                        <span className="text-[10px] font-mono text-[#64748B]">
                          {new Date(app.created_at).toLocaleTimeString()}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <span className="font-semibold text-[#172554] block">{app.customer_name}</span>
                        <span className="text-[11px] font-mono text-[#64748B]">
                          {app.customer_reference}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-[#172554]">
                        <span className="block font-medium">{app.visiting_branch_name}</span>
                        <span className="text-[11px] font-mono text-[#64748B]">
                          {app.visiting_branch_code}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-[#172554]">
                        <span className="block font-medium">{app.home_branch_name}</span>
                        <span className="text-[11px] font-mono text-[#64748B]">
                          {app.home_branch_code}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-[#172554] tabular-nums whitespace-nowrap">
                        ₹{app.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] whitespace-nowrap">
                        <span className="text-[#16A34A] font-semibold block">
                          Face {(app.biometric_summary.face_confidence * 100).toFixed(0)}%
                        </span>
                        <span className="text-[#64748B]">
                          PAD {(app.biometric_summary.liveness_score * 100).toFixed(0)}% ·{' '}
                          {app.biometric_summary.secondary_modality}
                        </span>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded border uppercase ${
                            STATUS_BADGES[app.status]
                          }`}
                        >
                          {STATUS_LABELS[app.status]}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenReview(app);
                          }}
                          className="text-xs font-semibold text-[#2563EB] hover:text-blue-700 hover:underline cursor-pointer"
                        >
                          {app.status === 'PENDING_HOME_BRANCH_APPROVAL' ? 'Review →' : 'Inspect'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Application Review & Approval Modal */}
      {selectedApp && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-2xl max-w-2xl w-full p-4 sm:p-6 space-y-5 shadow-xl max-h-[92vh] overflow-y-auto text-xs">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 border-b border-[#E2E8F0] pb-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold text-[#2563EB] uppercase tracking-wider">
                    Home Branch Application Review
                  </span>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded border uppercase ${
                      STATUS_BADGES[selectedApp.status]
                    }`}
                  >
                    {STATUS_LABELS[selectedApp.status]}
                  </span>
                </div>
                <h2 className="text-lg font-bold text-[#172554] font-mono mt-1">
                  {selectedApp.application_reference}
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setSelectedApp(null)}
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#172554] hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Amount & Routing Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-xl bg-[#EFF6FF] border border-blue-200">
                <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
                  Requested Withdrawal
                </span>
                <span className="text-xl font-bold font-mono text-[#2563EB] tabular-nums block mt-1">
                  ₹{selectedApp.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
              </div>
              <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
                  Visiting Branch (Origin)
                </span>
                <span className="font-bold text-[#172554] block mt-1">
                  {selectedApp.visiting_branch_name}
                </span>
                <span className="text-[11px] font-mono text-[#64748B]">
                  {selectedApp.visiting_bank_name} · {selectedApp.submitted_by_operator_name}
                </span>
              </div>
              <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
                  Registered Home Branch
                </span>
                <span className="font-bold text-[#172554] block mt-1">
                  {selectedApp.home_branch_name}
                </span>
                <span className="text-[11px] font-mono text-[#64748B]">
                  {selectedApp.home_bank_name} ({selectedApp.home_branch_code})
                </span>
              </div>
            </div>

            {/* Customer Identity & Account Snapshot */}
            <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] space-y-2.5">
              <span className="text-[11px] font-bold text-[#172554] uppercase tracking-wider flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-[#2563EB]" />
                <span>Verified Customer &amp; Ledger Snapshot</span>
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="flex justify-between p-2 rounded-lg bg-white border border-[#E2E8F0]">
                  <span className="text-[#64748B]">Customer Name:</span>
                  <span className="font-semibold text-[#172554]">{selectedApp.customer_name}</span>
                </div>
                <div className="flex justify-between p-2 rounded-lg bg-white border border-[#E2E8F0]">
                  <span className="text-[#64748B]">Reference / PAN:</span>
                  <span className="font-mono text-[#172554]">
                    {selectedApp.customer_reference} · {selectedApp.synthetic_pan}
                  </span>
                </div>
                <div className="flex justify-between p-2 rounded-lg bg-white border border-[#E2E8F0]">
                  <span className="text-[#64748B]">Available Balance:</span>
                  <span className="font-mono font-bold text-[#16A34A] tabular-nums">
                    ₹
                    {selectedApp.account_snapshot.available_balance.toLocaleString('en-IN', {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>
                <div className="flex justify-between p-2 rounded-lg bg-white border border-[#E2E8F0]">
                  <span className="text-[#64748B]">Daily Allowance Left:</span>
                  <span className="font-mono font-semibold text-[#172554] tabular-nums">
                    ₹
                    {selectedApp.account_snapshot.remaining_daily_allowance.toLocaleString('en-IN', {
                      minimumFractionDigits: 2,
                    })}{' '}
                    / ₹{selectedApp.account_snapshot.daily_limit.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>
            </div>

            {/* Biometric Evidence Summary */}
            <div className="p-4 rounded-xl bg-white border border-[#E2E8F0] space-y-2.5">
              <span className="text-[11px] font-bold text-[#172554] uppercase tracking-wider flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#16A34A]" />
                <span>Biometric &amp; Anti-Spoofing Evidence</span>
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="p-3 rounded-lg bg-green-50 border border-green-200">
                  <div className="flex items-center gap-1.5 text-[#16A34A] font-semibold">
                    <ScanFace className="w-3.5 h-3.5" />
                    <span>Face Match</span>
                  </div>
                  <span className="font-mono font-bold text-sm text-[#172554] block mt-1">
                    {(selectedApp.biometric_summary.face_confidence * 100).toFixed(1)}%
                  </span>
                  <span className="text-[10px] font-mono text-[#16A34A]">
                    {selectedApp.biometric_summary.face_status}
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-green-50 border border-green-200">
                  <div className="flex items-center gap-1.5 text-[#16A34A] font-semibold">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>PAD Liveness</span>
                  </div>
                  <span className="font-mono font-bold text-sm text-[#172554] block mt-1">
                    {(selectedApp.biometric_summary.liveness_score * 100).toFixed(1)}%
                  </span>
                  <span className="text-[10px] font-mono text-[#16A34A]">
                    {selectedApp.biometric_summary.liveness_status}
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-green-50 border border-green-200">
                  <div className="flex items-center gap-1.5 text-[#16A34A] font-semibold">
                    <Fingerprint className="w-3.5 h-3.5" />
                    <span>{selectedApp.biometric_summary.secondary_modality}</span>
                  </div>
                  <span className="font-mono font-bold text-sm text-[#172554] block mt-1">
                    {(selectedApp.biometric_summary.secondary_confidence * 100).toFixed(1)}%
                  </span>
                  <span className="text-[10px] font-mono text-[#16A34A]">
                    {selectedApp.biometric_summary.secondary_status}
                  </span>
                </div>
              </div>
              {selectedApp.operator_notes && (
                <div className="p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[11px] text-[#64748B]">
                  <strong className="text-[#172554]">Teller Note:</strong> {selectedApp.operator_notes}
                </div>
              )}
            </div>

            {/* Decision History Timeline */}
            {selectedApp.decisions && selectedApp.decisions.length > 0 && (
              <div className="space-y-2">
                <span className="text-[11px] font-bold text-[#172554] uppercase tracking-wider block">
                  Decision &amp; Audit History
                </span>
                <div className="space-y-2">
                  {selectedApp.decisions.map((d) => (
                    <div
                      key={d.id}
                      className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-start justify-between gap-3"
                    >
                      <div>
                        <span className="font-bold text-[#172554] block">
                          {d.new_status} · {d.reviewer_name} ({d.reviewer_role})
                        </span>
                        {d.notes && <p className="text-[11px] text-[#64748B] mt-0.5">{d.notes}</p>}
                      </div>
                      <span className="text-[10px] font-mono text-[#64748B] shrink-0">
                        {new Date(d.created_at).toLocaleTimeString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {decisionError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] font-medium">
                {decisionError}
              </div>
            )}

            {decisionSuccess && (
              <div className="p-3 rounded-lg bg-green-50 border border-green-200 text-[#16A34A] font-medium">
                {decisionSuccess}
              </div>
            )}

            {/* Approval Action Controls */}
            {selectedApp.status === 'PENDING_HOME_BRANCH_APPROVAL' && (
              <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                {!canDecideSelectedApp ? (
                  <div className="space-y-2.5">
                    <div className="flex items-start gap-2 text-[#D97706]">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold text-[#172554] block">
                          Home Branch Authorization Required
                        </span>
                        <span className="text-[11px] text-[#64748B]">
                          {operator?.role !== 'MANAGER'
                            ? `Active role is ${operator?.role}. Only a MANAGER at ${selectedApp.home_branch_name} can decide.`
                            : operator?.branch_id === selectedApp.visiting_branch_id
                            ? 'Segregation of duties blocks the visiting branch from self-approving its own request.'
                            : `Active terminal (${branch?.name || 'Unassigned'}) does not match registered Home Branch (${selectedApp.home_branch_name}).`}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {operator?.role !== 'MANAGER' && (
                        <button
                          type="button"
                          onClick={() => void switchRole('HOME_MANAGER')}
                          className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-semibold cursor-pointer"
                        >
                          Switch to Home Branch Manager
                        </button>
                      )}
                      {operator?.role === 'MANAGER' &&
                        operator.branch_id !== selectedApp.home_branch_id && (
                          <button
                            type="button"
                            onClick={() => void handleSwitchBranch(selectedApp.home_branch_id)}
                            disabled={branchSwitchBusy}
                            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-semibold cursor-pointer"
                          >
                            Switch Terminal to {selectedApp.home_branch_name}
                          </button>
                        )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block font-semibold text-[#172554] mb-1">
                        Manager Review Notes (Optional for Approval · Required for Rejection)
                      </label>
                      <textarea
                        rows={2}
                        value={decisionNotes}
                        onChange={(e) => {
                          setDecisionNotes(e.target.value);
                          if (decisionError) setDecisionError(null);
                        }}
                        placeholder="Enter verification confirmation or mandatory rejection reason (min 3 characters)..."
                        className="w-full p-2.5 rounded-lg bg-white border border-[#E2E8F0] text-xs text-[#172554] focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
                      <select
                        value={rejectionReasonCode}
                        onChange={(e) => setRejectionReasonCode(e.target.value)}
                        className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-white border border-[#E2E8F0] text-[11px] text-[#64748B]"
                      >
                        <option value="HOME_BRANCH_CUSTOMER_NOT_CLEARED">
                          Reason: Customer Not Cleared
                        </option>
                        <option value="SUSPECTED_ACCOUNT_COMPROMISE">
                          Reason: Suspected Account Compromise
                        </option>
                        <option value="DISCREPANCY_IN_IDENTITY_CLAIM">
                          Reason: Identity / Amount Discrepancy
                        </option>
                      </select>

                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <button
                          type="button"
                          onClick={handleReject}
                          disabled={submittingDecision}
                          className="min-h-[44px] px-4 py-2 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-[#DC2626] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <XCircle className="w-4 h-4" />
                          <span>Reject Application</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleApprove}
                          disabled={submittingDecision}
                          className="min-h-[44px] px-5 py-2 rounded-lg bg-[#16A34A] hover:bg-green-700 text-white font-semibold flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>
                            {submittingDecision ? 'Processing...' : 'Approve Withdrawal'}
                          </span>
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Footer Controls */}
            <div className="pt-3 border-t border-[#E2E8F0] flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                {onViewAudit && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedApp(null);
                      onViewAudit();
                    }}
                    className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-50 text-[#64748B] hover:text-[#172554] font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>View Audit Log</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedApp(null)}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-50 text-[#172554] font-medium cursor-pointer"
                >
                  Close
                </button>
              </div>

              {selectedApp.status === 'APPROVED' && onResumeApprovedApplication && (
                <button
                  type="button"
                  onClick={() => {
                    const target = selectedApp;
                    setSelectedApp(null);
                    onResumeApprovedApplication(target);
                  }}
                  className="min-h-[44px] px-5 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-semibold flex items-center justify-center gap-2 shadow-xs cursor-pointer"
                >
                  <span>Proceed to Visiting Branch Security Gate</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
