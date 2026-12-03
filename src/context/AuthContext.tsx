import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { Operator, Branch } from '../api/types';
import { api } from '../api/client';

export type SwitchableRoleKey = 'OPERATOR' | 'MANAGER' | 'HOME_MANAGER' | 'AUDITOR';

interface AuthContextType {
  operator: Operator | null;
  branch: Branch | null;
  loading: boolean;
  login: (username: string, role?: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshOperator: () => Promise<void>;
  switchRole: (role: SwitchableRoleKey) => Promise<void>;
  switchBranch: (branchId: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [operator, setOperator] = useState<Operator | null>(null);
  const [branch, setBranch] = useState<Branch | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const refreshOperator = useCallback(async () => {
    try {
      const res = await api.getCurrentOperator();
      setOperator(res.operator);
      setBranch(res.branch);
      localStorage.setItem('sc_operator_id', res.operator.id);
    } catch (e) {
      console.error('Failed to refresh operator state', e);
    }
  }, []);

  useEffect(() => {
    const init = async () => {
      try {
        const storedOpId = localStorage.getItem('sc_operator_id');
        if (storedOpId) {
          const res = await api.getCurrentOperator();
          setOperator(res.operator);
          setBranch(res.branch);
          localStorage.setItem('sc_operator_id', res.operator.id);
          return;
        }
        const res = await api.login('delhi_teller_1', 'OPERATOR');
        setOperator(res.operator);
        setBranch(res.branch);
        localStorage.setItem('sc_operator_id', res.operator.id);
      } catch (err) {
        try {
          localStorage.removeItem('sc_operator_id');
          const res = await api.login('delhi_teller_1', 'OPERATOR');
          setOperator(res.operator);
          setBranch(res.branch);
          localStorage.setItem('sc_operator_id', res.operator.id);
        } catch (e) {
          console.error('Failed to initialize operator session', e);
        }
      } finally {
        setLoading(false);
      }
    };
    init();
  }, []);

  const login = async (username: string, role?: string) => {
    setLoading(true);
    try {
      const res = await api.login(username, role);
      setOperator(res.operator);
      setBranch(res.branch);
      localStorage.setItem('sc_operator_id', res.operator.id);
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    try {
      await api.logout();
    } finally {
      setOperator(null);
      setBranch(null);
      localStorage.removeItem('sc_operator_id');
    }
  };

  const switchRole = async (role: SwitchableRoleKey) => {
    const roleUsernames: Record<SwitchableRoleKey, { username: string; apiRole: string }> = {
      OPERATOR: { username: 'delhi_teller_1', apiRole: 'OPERATOR' },
      MANAGER: { username: 'delhi_manager', apiRole: 'MANAGER' },
      HOME_MANAGER: { username: 'mumbai_home_manager', apiRole: 'MANAGER' },
      AUDITOR: { username: 'security_auditor', apiRole: 'AUDITOR' },
    };
    const target = roleUsernames[role] || roleUsernames.OPERATOR;
    await login(target.username, target.apiRole);
  };

  const switchBranch = async (branchId: string) => {
    const res = await api.switchBranchTerminal(branchId);
    setOperator(res.operator);
    setBranch(res.branch);
  };

  return (
    <AuthContext.Provider
      value={{ operator, branch, loading, login, logout, refreshOperator, switchRole, switchBranch }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
