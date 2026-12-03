import React, { useState, useEffect } from 'react';
import {
  Customer,
  Branch,
  VerificationSession,
  Transaction,
  WithdrawalApplication,
} from '../../api/types';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { Step1BranchCustomer } from './Step1BranchCustomer';
import { Step2CombinedVerification } from './Step2CombinedVerification';
import { Step3HomeBranchCheck } from './Step3HomeBranchCheck';
import { Step4TransactionSecurity } from './Step4TransactionSecurity';
import { Step5AuthorizedResult } from './Step5AuthorizedResult';

interface NewWithdrawalViewProps {
  resumedApplication?: WithdrawalApplication | null;
  onApplicationCleared?: () => void;
  onOpenHomeBranchDashboard?: () => void;
  onFinish: () => void;
  onViewAudit: () => void;
}

export const NewWithdrawalView: React.FC<NewWithdrawalViewProps> = ({
  resumedApplication = null,
  onApplicationCleared,
  onOpenHomeBranchDashboard,
  onFinish,
  onViewAudit,
}) => {
  const { branch: currentBranch } = useAuth();

  const [step, setStep] = useState<number>(1);
  const [hydrating, setHydrating] = useState<boolean>(Boolean(resumedApplication));
  const [selectedBranch, setSelectedBranch] = useState<Branch | null>(null);
  const [claimReference, setClaimReference] = useState<string | undefined>(undefined);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [amount, setAmount] = useState<number>(15000);
  const [verificationSession, setVerificationSession] = useState<VerificationSession | null>(null);
  const [homeBranchData, setHomeBranchData] = useState<any>(null);
  const [withdrawalApplication, setWithdrawalApplication] =
    useState<WithdrawalApplication | null>(resumedApplication);
  const [authorizedTx, setAuthorizedTx] = useState<Transaction | null>(null);
  const [authToken, setAuthToken] = useState<string>('');
  const [tokenJti, setTokenJti] = useState<string>('');
  const [expiresAt, setExpiresAt] = useState<string>('');

  useEffect(() => {
    if (!resumedApplication) return;
    let cancelled = false;
    const hydrate = async () => {
      setHydrating(true);
      try {
        const [customer, branchesRes, session] = await Promise.all([
          api.getCustomer(resumedApplication.customer_id),
          api.getBranches(),
          api.getVerificationSession(resumedApplication.verification_session_id),
        ]);
        if (cancelled) return;
        const visitingBranch =
          branchesRes.branches.find((b) => b.id === resumedApplication.visiting_branch_id) || null;
        const homeBranch =
          branchesRes.branches.find((b) => b.id === resumedApplication.home_branch_id) || null;

        setSelectedCustomer(customer);
        setSelectedBranch(visitingBranch);
        setVerificationSession(session);
        setAmount(resumedApplication.amount);
        setWithdrawalApplication(resumedApplication);
        setHomeBranchData({
          success: true,
          is_eligible: true,
          home_branch: homeBranch,
          available_balance: resumedApplication.account_snapshot.available_balance,
          remaining_daily_allowance:
            resumedApplication.account_snapshot.remaining_daily_allowance,
          account_status: resumedApplication.account_snapshot.account_status,
        });
        setStep(resumedApplication.status === 'APPROVED' ? 4 : 3);
      } catch (err) {
        console.error('Failed to hydrate resumed withdrawal application', err);
      } finally {
        if (!cancelled) setHydrating(false);
      }
    };
    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [resumedApplication]);

  const stepLabels = [
    '1. Visiting Branch & Amount',
    '2. Identity-First Verification',
    '3. Home-Branch Approval',
    '4. Security Gate',
    '5. Authorized Cash',
  ];

  const handleFinishWorkflow = () => {
    onApplicationCleared?.();
    onFinish();
  };

  if (hydrating) {
    return (
      <div className="max-w-5xl mx-auto px-3 sm:px-6 lg:px-8 py-12 flex flex-col items-center justify-center space-y-3">
        <div className="w-8 h-8 border-2 border-[#2563EB] border-t-transparent rounded-full animate-spin" />
        <span className="text-xs font-medium text-[#64748B]">
          Resuming approved Home Branch withdrawal application...
        </span>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8 space-y-4 sm:space-y-6">
      {/* Visual Stepper Bar */}
      <div className="p-3.5 sm:p-4 rounded-xl bg-white border border-[#E2E8F0] shadow-xs">
        {/* Mobile Stepper: Compact step counter + segmented progress bar */}
        <div className="sm:hidden space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#2563EB] font-semibold">
              STEP {step} OF 5: {stepLabels[step - 1].split('. ')[1]}
            </span>
            <span className="text-[#64748B] font-mono text-[11px]">
              {Math.round((step / 5) * 100)}% Complete
            </span>
          </div>
          <div className="grid grid-cols-5 gap-1.5 h-1.5 w-full">
            {[1, 2, 3, 4, 5].map((s) => (
              <div
                key={s}
                className={`rounded-full transition-all ${
                  s < step
                    ? 'bg-[#16A34A]'
                    : s === step
                    ? 'bg-[#2563EB]'
                    : 'bg-slate-200'
                }`}
              />
            ))}
          </div>
        </div>

        {/* Desktop / Tablet Stepper: Full 5-box step grid */}
        <div className="hidden sm:grid sm:grid-cols-5 gap-2">
          {stepLabels.map((label, idx) => {
            const stepNum = idx + 1;
            const isCurrent = step === stepNum;
            const isCompleted = step > stepNum;

            return (
              <div
                key={label}
                className={`py-2 px-3 rounded-lg text-xs transition-colors flex items-center gap-2 ${
                  isCurrent
                    ? 'bg-[#EFF6FF] text-[#2563EB] border border-blue-200 font-semibold'
                    : isCompleted
                    ? 'bg-green-50 text-[#16A34A] border border-green-200 font-medium'
                    : 'bg-[#F8FAFC] text-[#64748B] border border-[#E2E8F0]'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                    isCurrent
                      ? 'bg-[#2563EB] text-white'
                      : isCompleted
                      ? 'bg-[#16A34A] text-white'
                      : 'bg-slate-200 text-[#64748B]'
                  }`}
                >
                  {isCompleted ? '✓' : stepNum}
                </div>
                <span className="truncate">{label.split('. ')[1]}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Step Render Area */}
      {step === 1 && (
        <Step1BranchCustomer
          currentBranch={currentBranch}
          onProceed={(br, amt, claimRef) => {
            setSelectedBranch(br);
            setAmount(amt);
            setClaimReference(claimRef);
            setWithdrawalApplication(null);
            setStep(2);
          }}
          onCancel={handleFinishWorkflow}
        />
      )}

      {step === 2 && selectedBranch && (
        <Step2CombinedVerification
          branch={selectedBranch}
          amount={amount}
          claimReference={claimReference}
          onVerificationPassed={(sess, cust) => {
            setVerificationSession(sess);
            setSelectedCustomer(cust);
            setStep(3);
          }}
          onBack={() => setStep(1)}
        />
      )}

      {step === 3 && selectedCustomer && selectedBranch && verificationSession && (
        <Step3HomeBranchCheck
          customer={selectedCustomer}
          branch={selectedBranch}
          session={verificationSession}
          amount={amount}
          initialApplication={withdrawalApplication}
          onApplicationSubmitted={(app) => setWithdrawalApplication(app)}
          onOpenHomeBranchDashboard={onOpenHomeBranchDashboard}
          onHomeBranchVerified={(data, approvedApp) => {
            setHomeBranchData(data);
            setWithdrawalApplication(approvedApp);
            setStep(4);
          }}
          onBack={() => setStep(2)}
        />
      )}

      {step === 4 &&
        selectedCustomer &&
        selectedBranch &&
        verificationSession &&
        withdrawalApplication && (
          <Step4TransactionSecurity
            customer={selectedCustomer}
            branch={selectedBranch}
            session={verificationSession}
            amount={amount}
            homeBranchData={homeBranchData}
            approvedApplication={withdrawalApplication}
            onAuthorized={(tx, token, jti, exp) => {
              setAuthorizedTx(tx);
              setAuthToken(token);
              setTokenJti(jti);
              setExpiresAt(exp);
              setStep(5);
            }}
            onBack={() => setStep(3)}
          />
        )}

      {step === 5 && selectedCustomer && selectedBranch && authorizedTx && (
        <Step5AuthorizedResult
          transaction={authorizedTx}
          customer={selectedCustomer}
          branch={selectedBranch}
          authToken={authToken}
          tokenJti={tokenJti}
          expiresAt={expiresAt}
          onFinish={handleFinishWorkflow}
          onViewAudit={onViewAudit}
        />
      )}
    </div>
  );
};
