import React, { useState, useEffect, useCallback } from 'react';
import { Customer, Branch, VerificationSession, WithdrawalApplication } from '../../api/types';
import { api, ApiError } from '../../api/client';
import { useNotifications } from '../../context/NotificationsContext';
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ArrowRight,
  RefreshCw,
  Server,
  Zap,
  Send,
  Clock,
  Landmark,
} from 'lucide-react';

interface Step3Props {
  customer: Customer;
  branch: Branch;
  session: VerificationSession;
  amount: number;
  initialApplication?: WithdrawalApplication | null;
  onApplicationSubmitted?: (app: WithdrawalApplication) => void;
  onHomeBranchVerified: (data: any, approvedApp: WithdrawalApplication) => void;
  onOpenHomeBranchDashboard?: () => void;
  onBack: () => void;
}

export const Step3HomeBranchCheck: React.FC<Step3Props> = ({
  customer,
  branch,
  session,
  amount,
  initialApplication = null,
  onApplicationSubmitted,
  onHomeBranchVerified,
  onOpenHomeBranchDashboard,
  onBack,
}) => {
  const { lastEvent, refreshNotifications, connectionStatus } = useNotifications();
  const [loading, setLoading] = useState<boolean>(false);
  const [response, setResponse] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  // Withdrawal application state
  const [application, setApplication] = useState<WithdrawalApplication | null>(initialApplication);
  const [operatorNotes, setOperatorNotes] = useState<string>('');
  const [submittingApp, setSubmittingApp] = useState<boolean>(false);
  const [appError, setAppError] = useState<string | null>(null);
  const [refreshingApp, setRefreshingApp] = useState<boolean>(false);

  // Fault injection controls
  const [simulateTimeout, setSimulateTimeout] = useState<boolean>(false);
  const [simulateDown, setSimulateDown] = useState<boolean>(false);

  const executeHomeBranchQuery = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.verifyHomeBranch({
        customer_id: customer.id,
        simulate_timeout: simulateTimeout,
        simulate_down: simulateDown,
      });
      setResponse(res);
    } catch (err: any) {
      if (err instanceof ApiError) {
        setError(err.message || 'Home branch verification failed');
      } else {
        setError('Network connectivity or gateway timeout communicating with home branch switch');
      }
    } finally {
      setLoading(false);
    }
  }, [customer.id, simulateTimeout, simulateDown]);

  useEffect(() => {
    void executeHomeBranchQuery();
  }, [executeHomeBranchQuery]);

  // Listen for existing application on this session if returning to Step 3
  useEffect(() => {
    if (initialApplication) {
      setApplication(initialApplication);
      return;
    }
    const checkExisting = async () => {
      try {
        const res = await api.getWithdrawalApplications();
        const match = (res.applications || []).find(
          (a) => a.verification_session_id === session.id
        );
        if (match) {
          setApplication(match);
          onApplicationSubmitted?.(match);
        }
      } catch {
        // ignore
      }
    };
    void checkExisting();
  }, [initialApplication, session.id, onApplicationSubmitted]);

  // Real-time WebSocket update listener for Home Branch manager decision
  useEffect(() => {
    if (!application || !lastEvent) return;
    if (
      lastEvent.application &&
      lastEvent.application.id === application.id &&
      (lastEvent.type === 'withdrawal_application:decided' ||
        lastEvent.type === 'withdrawal_application:submitted' ||
        lastEvent.type === 'transaction:updated')
    ) {
      setApplication(lastEvent.application);
      onApplicationSubmitted?.(lastEvent.application);
    }
  }, [lastEvent, application, onApplicationSubmitted]);

  const handleSubmitApplication = async () => {
    setSubmittingApp(true);
    setAppError(null);
    try {
      const created = await api.submitWithdrawalApplication({
        verification_session_id: session.id,
        customer_id: customer.id,
        visiting_branch_id: branch.id,
        amount,
        operator_notes: operatorNotes.trim() || undefined,
      });
      setApplication(created);
      onApplicationSubmitted?.(created);
      await refreshNotifications();
    } catch (err: any) {
      setAppError(
        err instanceof ApiError ? err.message : 'Failed to submit withdrawal application'
      );
    } finally {
      setSubmittingApp(false);
    }
  };

  const handleRefreshApplicationStatus = async () => {
    if (!application) return;
    setRefreshingApp(true);
    setAppError(null);
    try {
      const fresh = await api.getWithdrawalApplication(application.id);
      setApplication(fresh);
      onApplicationSubmitted?.(fresh);
    } catch (err: any) {
      setAppError(err instanceof ApiError ? err.message : 'Failed to fetch latest decision');
    } finally {
      setRefreshingApp(false);
    }
  };

  const isEligible = response?.is_eligible === true;
  const isApproved = application?.status === 'APPROVED';
  const isRejected = application?.status === 'REJECTED';
  const isPendingApproval = application?.status === 'PENDING_HOME_BRANCH_APPROVAL';

  return (
    <div className="space-y-6">
      <div className="border-b border-[#E2E8F0] pb-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#2563EB]">
          <span>STEP 3 OF 5</span>
          <span className="text-slate-300">·</span>
          <span>HOME-BRANCH CHECK &amp; APPROVAL APPLICATION</span>
        </div>
        <h2 className="text-xl font-bold text-[#172554] mt-1">
          Registered Home-Branch Authentication &amp; Manager Approval
        </h2>
        <p className="text-xs text-[#64748B] mt-1">
          Queries the registered home branch switch for account standing, then dispatches a real-time withdrawal application for Home Branch Manager authorization before cash security token issuance.
        </p>
      </div>

      {/* Network & Service Path Diagram */}
      <div className="p-4 sm:p-5 rounded-xl bg-white border border-[#E2E8F0] shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-[#172554] font-semibold flex items-center gap-1.5">
            <Server className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>INTER-BRANCH CORE SWITCH ROUTING</span>
          </span>
          <span className="text-[#16A34A] font-semibold font-mono text-[11px]">
            STATUS: MUTUAL TLS (mTLS) ENCRYPTED
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 text-xs">
          <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
            <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
              REQUESTING TERMINAL (NON-HOME)
            </span>
            <span className="font-bold text-[#172554] block mt-0.5">{branch.name}</span>
            <span className="text-[11px] font-mono text-[#64748B]">Code: {branch.branch_code}</span>
          </div>

          <div className="p-3.5 rounded-lg bg-[#EFF6FF] border border-blue-200 flex flex-col justify-center items-center text-center">
            <Zap className="w-4 h-4 text-[#D97706] mb-1" />
            <span className="text-[10px] font-semibold text-[#64748B] uppercase">
              SECURECROSS SWITCHWAY
            </span>
            <span className="text-[11px] font-mono font-semibold text-[#2563EB]">
              {loading
                ? 'Transmitting RPC packet...'
                : `Latency: ${response?.simulated_switch_latency_ms || 120}ms`}
            </span>
          </div>

          <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
            <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
              REGISTERED HOME BRANCH
            </span>
            <span className="font-bold text-[#172554] block mt-0.5">
              {response?.home_branch?.name || customer.home_branch_name || 'Registered Home Branch'}
            </span>
            <span className="text-[11px] font-mono text-[#64748B]">
              Code: {response?.home_branch?.branch_code || customer.home_branch_id}
            </span>
          </div>
        </div>
      </div>

      {/* Fault Injection for Home Branch */}
      <div className="p-4 sm:p-5 rounded-xl bg-white border border-[#E2E8F0] shadow-xs space-y-3">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
          <span className="text-xs font-bold text-[#172554] uppercase tracking-wider">
            Fault Injection &amp; Resilience Testing
          </span>
          <button
            type="button"
            onClick={() => void executeHomeBranchQuery()}
            disabled={loading}
            className="flex items-center gap-1.5 text-xs text-[#2563EB] hover:text-blue-700 font-semibold cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Re-query Switch</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="flex items-center gap-2.5 p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] cursor-pointer hover:border-blue-300 transition-colors">
            <input
              type="checkbox"
              checked={simulateTimeout}
              onChange={(e) => {
                setSimulateTimeout(e.target.checked);
                if (e.target.checked) setSimulateDown(false);
              }}
              className="rounded border-slate-300 text-[#2563EB] focus:ring-[#2563EB]"
            />
            <div>
              <span className="font-semibold text-[#172554] block">
                Simulate Gateway Timeout (Test 18)
              </span>
              <span className="text-[11px] text-[#64748B]">
                Remote switch fails to respond within timeout window (HTTP 504)
              </span>
            </div>
          </label>

          <label className="flex items-center gap-2.5 p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] cursor-pointer hover:border-blue-300 transition-colors">
            <input
              type="checkbox"
              checked={simulateDown}
              onChange={(e) => {
                setSimulateDown(e.target.checked);
                if (e.target.checked) setSimulateTimeout(false);
              }}
              className="rounded border-slate-300 text-[#2563EB] focus:ring-[#2563EB]"
            />
            <div>
              <span className="font-semibold text-[#172554] block">
                Simulate Switch Offline (Fail-Closed)
              </span>
              <span className="text-[11px] text-[#64748B]">
                Core banking system offline triggers immediate fail-closed denial (HTTP 503)
              </span>
            </div>
          </label>
        </div>
      </div>

      {/* Query Outcome / Error Display */}
      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-[#DC2626] text-xs space-y-2">
          <div className="flex items-center gap-2 font-bold">
            <XCircle className="w-4 h-4 text-[#DC2626]" />
            <span>HOME-BRANCH VERIFICATION FAILED (FAIL-CLOSED DEFENSE)</span>
          </div>
          <p className="text-[#172554] font-medium">{error}</p>
          <p className="text-[11px] text-[#64748B]">
            Security policy: Zero cash may be disbursed when home branch authentication or status checks cannot be verified authoritatively.
          </p>
        </div>
      )}

      {response && !error && (
        <div className="p-5 rounded-xl bg-white border border-[#E2E8F0] shadow-xs space-y-4">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
            <span className="text-xs font-bold text-[#172554] uppercase tracking-wider">
              Home-Branch Verification Payload
            </span>
            <span
              className={`text-xs font-semibold px-2.5 py-0.5 rounded border uppercase ${
                isEligible
                  ? 'bg-green-50 border-green-200 text-[#16A34A]'
                  : 'bg-red-50 border-red-200 text-[#DC2626]'
              }`}
            >
              Account Status: {response.account_status}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
              <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
                AVAILABLE BALANCE
              </span>
              <span className="text-lg font-bold font-mono text-[#16A34A] block mt-1 tabular-nums">
                ₹{response.available_balance.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </span>
            </div>

            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
              <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
                REMAINING DAILY ALLOWANCE
              </span>
              <span className="text-lg font-bold font-mono text-[#172554] block mt-1 tabular-nums">
                ₹
                {response.remaining_daily_allowance.toLocaleString('en-IN', {
                  minimumFractionDigits: 2,
                })}
              </span>
              <span className="text-[11px] text-[#64748B] block mt-0.5">
                Policy Max ₹50,000/day
              </span>
            </div>

            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
              <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
                CORE SWITCH ELIGIBILITY
              </span>
              <span
                className={`text-sm font-bold block mt-1.5 uppercase ${
                  isEligible ? 'text-[#16A34A]' : 'text-[#DC2626]'
                }`}
              >
                {isEligible ? 'ELIGIBLE FOR APPLICATION' : 'DENIED / BLOCKED'}
              </span>
            </div>
          </div>

          {!isEligible && (
            <div className="p-3.5 rounded-lg border bg-red-50 border-red-200 text-[#DC2626] flex items-center gap-3 text-xs">
              <AlertTriangle className="w-5 h-5 text-[#DC2626] shrink-0" />
              <div>
                <p className="font-bold">
                  Customer account is inactive, frozen or ineligible for withdrawal.
                </p>
                <p className="text-[11px] text-[#172554]/80 mt-0.5">
                  Account cannot be debited in this state under anti-fraud banking rules.
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Registered Home Branch Approval Application Workflow */}
      {response && !error && isEligible && (
        <div className="p-5 rounded-xl bg-white border border-[#E2E8F0] shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
            <span className="text-xs font-bold text-[#172554] uppercase tracking-wider flex items-center gap-2">
              <Landmark className="w-4 h-4 text-[#2563EB]" />
              <span>Registered Home Branch Approval Application</span>
            </span>
            {application && (
              <span
                className={`text-[11px] font-mono font-bold px-2.5 py-0.5 rounded border uppercase ${
                  isApproved
                    ? 'bg-green-50 border-green-200 text-[#16A34A]'
                    : isRejected
                    ? 'bg-red-50 border-red-200 text-[#DC2626]'
                    : 'bg-amber-50 border-amber-200 text-[#D97706]'
                }`}
              >
                {application.status}
              </span>
            )}
          </div>

          {appError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium">
              {appError}
            </div>
          )}

          {!application ? (
            <div className="space-y-3 text-xs">
              <p className="text-[#64748B] leading-relaxed">
                Biometrics and core switch checks passed. Submit this withdrawal application (₹
                {amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}) to{' '}
                <strong className="text-[#172554]">
                  {response.home_branch?.name || 'Registered Home Branch'}
                </strong>{' '}
                for real-time manager approval.
              </p>

              <div>
                <label className="block font-semibold text-[#172554] mb-1">
                  Visiting Teller Notes to Home Branch (Optional)
                </label>
                <textarea
                  rows={2}
                  value={operatorNotes}
                  onChange={(e) => setOperatorNotes(e.target.value)}
                  placeholder="Optional context for the Home Branch Manager (e.g. counter verification notes)..."
                  className="w-full p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#172554] focus:outline-none focus:border-[#2563EB]"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleSubmitApplication()}
                disabled={submittingApp}
                className="min-h-[44px] px-5 py-2.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:bg-slate-200 text-white font-semibold text-xs flex items-center justify-center gap-2 shadow-xs cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span>
                  {submittingApp
                    ? 'Dispatching Application & Notification...'
                    : 'Submit Withdrawal Application to Home Branch'}
                </span>
              </button>
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                  <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
                    APPLICATION REF
                  </span>
                  <span className="font-mono font-bold text-[#172554] block mt-0.5">
                    {application.application_reference}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                  <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
                    ROUTED TO HOME BRANCH
                  </span>
                  <span className="font-semibold text-[#172554] block mt-0.5">
                    {application.home_branch_name}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                  <span className="text-[10px] font-semibold text-[#64748B] uppercase block">
                    SUBMITTED AT
                  </span>
                  <span className="font-mono text-[#172554] block mt-0.5">
                    {new Date(application.created_at).toLocaleTimeString()}
                  </span>
                </div>
              </div>

              {isPendingApproval && (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <Clock className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5 animate-pulse" />
                    <div>
                      <p className="font-bold text-[#172554]">
                        Real-time notification dispatched to {application.home_branch_name}
                      </p>
                      <p className="text-[11px] text-[#64748B] mt-0.5 leading-relaxed">
                        {connectionStatus === 'connected'
                          ? 'Awaiting registered Home Branch Manager approval. Live WebSocket connected — this screen updates immediately when a decision is recorded.'
                          : connectionStatus === 'polling'
                          ? 'Awaiting registered Home Branch Manager approval. Using controlled 10s polling sync while live WebSocket is unavailable.'
                          : 'Awaiting registered Home Branch Manager approval. Connecting real-time update channel...'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleRefreshApplicationStatus()}
                      disabled={refreshingApp}
                      className="min-h-[40px] px-3.5 py-2 rounded-lg bg-white hover:bg-slate-50 border border-amber-300 text-[#172554] font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${refreshingApp ? 'animate-spin text-[#2563EB]' : ''}`}
                      />
                      <span>Check Latest Status</span>
                    </button>

                    {onOpenHomeBranchDashboard && (
                      <button
                        type="button"
                        onClick={onOpenHomeBranchDashboard}
                        className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Landmark className="w-3.5 h-3.5" />
                        <span>Open Home Branch Dashboard →</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {isApproved && (
                <div className="p-4 rounded-xl bg-green-50 border border-green-200 flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 text-[#16A34A] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold text-[#16A34A]">
                      Approved by {application.reviewed_by_operator_name || 'Home Branch Manager'}
                    </p>
                    <p className="text-[11px] text-[#172554] mt-0.5">
                      {application.decision_notes ||
                        'Home Branch authorized this cross-branch withdrawal.'}
                    </p>
                  </div>
                </div>
              )}

              {isRejected && (
                <div className="p-4 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3">
                  <XCircle className="w-5 h-5 text-[#DC2626] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold text-[#DC2626]">
                      Application Declined by {application.reviewed_by_operator_name || 'Home Branch'}
                    </p>
                    <p className="text-[11px] text-[#172554] mt-0.5">
                      {application.decision_notes || 'Withdrawal rejected by Home Branch Manager.'}{' '}
                      {application.rejection_reason_code
                        ? `(${application.rejection_reason_code})`
                        : ''}
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Navigation Footer */}
      <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-4 border-t border-[#E2E8F0]">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] px-4 py-2.5 text-xs font-medium text-[#64748B] hover:text-[#172554] transition-colors rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-50 flex items-center justify-center cursor-pointer"
        >
          ← Back to Biometric Verification
        </button>

        <button
          type="button"
          onClick={() => {
            if (response && isEligible && application && isApproved) {
              onHomeBranchVerified(response, application);
            }
          }}
          disabled={!response || !isEligible || loading || !isApproved}
          className="min-h-[44px] flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-semibold text-xs transition-colors shadow-xs w-full sm:w-auto cursor-pointer disabled:cursor-not-allowed"
        >
          <span>Proceed to Transaction Security Checks</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
