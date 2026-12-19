import { useState, useEffect, useMemo, useCallback } from 'react';
import { apiGet, apiPost } from '../config/api';

interface PendingMember {
  id: string; // membershipId
  userId: string;
  joinedAt: string;
  createdAt?: string;
  user: {
    mobileNumber: string;
    profile?: {
      fullName: string;
      city: string;
      nativeVillage: string;
      surname: string;
      gotra: string;
    };
  };
}

interface UseApprovalsProps {
  communityId: string | null;
  showToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

/**
 * Parse a date/timestamp value into epoch milliseconds, returning null for
 * missing, invalid, or epoch-zero (<= 0) placeholder values.
 */
const parseValidTimestamp = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value < 1e12 ? value * 1000 : value;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const rawSecs = obj.seconds ?? obj._seconds;
    const secs = typeof rawSecs === 'string' ? Number(rawSecs) : rawSecs;
    if (typeof secs === 'number' && Number.isFinite(secs) && secs > 0) {
      return secs * 1000;
    }
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return null;
      return num < 1e12 ? num * 1000 : num;
    }
    let ms = new Date(trimmed).getTime();
    if (Number.isFinite(ms) && ms > 0) return ms;

    // Fallback for DD/MM/YYYY or DD-MM-YYYY formats
    const dmyMatch = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (dmyMatch) {
      const [, day, month, year, hour = '0', min = '0', sec = '0'] = dmyMatch;
      ms = new Date(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(min),
        Number(sec)
      ).getTime();
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    return null;
  }
  return null;
};

/**
 * Resolve the latest valid request timestamp (ms) from a pending/rejected member record,
 * taking the most recent valid timestamp among request/membership date fields and
 * falling back to nested user/profile timestamps if none exist on the request itself.
 */
export const getRequestTimestamp = (req: PendingMember): number => {
  const record = req as unknown as Record<string, unknown>;
  const topLevelCandidates = [
    record.requestedAt,
    record.requested_at,
    record.appliedAt,
    record.applied_at,
    record.submittedAt,
    record.submitted_at,
    req.joinedAt,
    record.joined_at,
    record.updatedAt,
    record.updated_at,
    req.createdAt,
    record.created_at,
  ];

  let latestTopLevel = 0;
  for (const candidate of topLevelCandidates) {
    const ts = parseValidTimestamp(candidate);
    if (ts !== null && ts > latestTopLevel) {
      latestTopLevel = ts;
    }
  }
  if (latestTopLevel > 0) return latestTopLevel;

  const userRecord = (req.user ?? {}) as unknown as Record<string, unknown>;
  const profileRecord = (req.user?.profile ?? {}) as unknown as Record<string, unknown>;
  const nestedCandidates = [
    userRecord.updatedAt,
    userRecord.updated_at,
    userRecord.createdAt,
    userRecord.created_at,
    profileRecord.updatedAt,
    profileRecord.updated_at,
    profileRecord.createdAt,
    profileRecord.created_at,
  ];
  for (const candidate of nestedCandidates) {
    const ts = parseValidTimestamp(candidate);
    if (ts !== null) return ts;
  }
  return 0;
};

const sortByLatest = (list: PendingMember[]): PendingMember[] => {
  return [...list].sort((a, b) => {
    const diff = getRequestTimestamp(b) - getRequestTimestamp(a);
    if (diff !== 0) return diff;
    const idA = Number(a.id);
    const idB = Number(b.id);
    if (Number.isFinite(idA) && Number.isFinite(idB) && idA !== idB) {
      return idB - idA;
    }
    return 0;
  });
};

export const useApprovals = ({ communityId, showToast }: UseApprovalsProps) => {
  const [pendingRequests, setPendingRequests] = useState<PendingMember[]>([]);
  const [rejectedRequests, setRejectedRequests] = useState<PendingMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [actioningId, setActioningId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'pending' | 'rejected'>('pending');

  const fetchAllRequests = useCallback(async (commId: string) => {
    setLoading(true);
    try {
      const [pendingRes, rejectedRes] = await Promise.all([
        apiGet(`/communities/${commId}/pending`),
        apiGet(`/communities/${commId}/rejected`),
      ]);
      if (pendingRes.success && Array.isArray(pendingRes.data)) {
        setPendingRequests(sortByLatest(pendingRes.data));
      }
      if (rejectedRes.success && Array.isArray(rejectedRes.data)) {
        setRejectedRequests(sortByLatest(rejectedRes.data));
      }
    } catch (err: any) {
      showToast(err.message || 'Failed to retrieve join requests', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (communityId) {
      fetchAllRequests(communityId);
    } else {
      setPendingRequests([]);
      setRejectedRequests([]);
    }
  }, [communityId, fetchAllRequests]);

  const handleApprove = async (membershipId: string) => {
    if (!communityId) return;
    setActioningId(membershipId);
    try {
      const res = await apiPost(`/communities/${communityId}/approve`, { membershipId });
      if (res.success) {
        showToast(
          activeTab === 'rejected' 
            ? 'Membership request re-approved successfully' 
            : 'Membership request approved successfully', 
          'success'
        );
        if (activeTab === 'pending') {
          setPendingRequests(prev => prev.filter(req => req.id !== membershipId));
        } else {
          setRejectedRequests(prev => prev.filter(req => req.id !== membershipId));
        }
      }
    } catch (err: any) {
      showToast(err.message || 'Approval failed', 'error');
    } finally {
      setActioningId(null);
    }
  };

  const handleReject = async (membershipId: string) => {
    if (!communityId) return;
    setActioningId(membershipId);
    try {
      const res = await apiPost(`/communities/${communityId}/reject`, { membershipId });
      if (res.success) {
        showToast('Membership request rejected successfully', 'success');
        const targetReq = pendingRequests.find(req => req.id === membershipId);
        setPendingRequests(prev => prev.filter(req => req.id !== membershipId));
        if (targetReq) {
          setRejectedRequests(prev => sortByLatest([targetReq, ...prev]));
        }
      }
    } catch (err: any) {
      showToast(err.message || 'Rejection failed', 'error');
    } finally {
      setActioningId(null);
    }
  };

  const requests = useMemo(() => {
    return activeTab === 'pending' ? pendingRequests : rejectedRequests;
  }, [activeTab, pendingRequests, rejectedRequests]);

  return {
    requests,
    pendingCount: pendingRequests.length,
    rejectedCount: rejectedRequests.length,
    loading,
    actioningId,
    activeTab,
    setActiveTab,
    handleApprove,
    handleReject,
    refetchRequests: () => communityId && fetchAllRequests(communityId),
  };
};
export type { PendingMember };
