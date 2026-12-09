import React, { useState, useEffect, useCallback, useMemo, FormEvent, useRef } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../api/config'; // Adjust path
import {
  ArrowLeft, Plus, Edit, Trash2, X, Save,
  Loader2, AlertCircle, AlertTriangle, CheckCircle, PowerOff,
  Calendar, Activity, ArrowRightLeft, Info, Download, Upload,
  ChevronDown, ChevronRight
} from 'lucide-react';

// ============================================================================
// TYPES & CONFLICT HELPERS
// ============================================================================

export interface HTWStandardUncertainty {
  id?: number;
  valid_from: string;
  valid_upto: string;
  torque_nm: number;
  applied_torque: number;
  indicated_torque: number;
  error_value: number;
  uncertainty_percent: number;
  is_active: boolean;
}

export interface AppliedTorqueConflict {
  appliedTorqueKey: string;
  appliedTorque: number;
  activeCount: number;
  torqueGroups: number[];
  records: HTWStandardUncertainty[];
}

interface HTWStandardUncertaintyManagerProps {
  onBack: () => void;
}

const normalizeTorqueKey = (value: number | string): string => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric.toFixed(4) : String(value).trim();
};

const formatTorqueDisplay = (value: number | string): string => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric.toFixed(4) : String(value);
};

export const findAppliedTorqueConflicts = (
  items: HTWStandardUncertainty[]
): AppliedTorqueConflict[] => {
  const grouped = new Map<string, HTWStandardUncertainty[]>();

  items.forEach((item) => {
    if (!item.is_active) return;
    const key = normalizeTorqueKey(item.applied_torque);
    const list = grouped.get(key) || [];
    list.push(item);
    grouped.set(key, list);
  });

  const conflicts: AppliedTorqueConflict[] = [];
  grouped.forEach((records, key) => {
    if (records.length < 2) return;
    const sortedRecords = [...records].sort(
      (a, b) => a.torque_nm - b.torque_nm || (a.id || 0) - (b.id || 0)
    );
    const torqueGroups = Array.from(
      new Set(sortedRecords.map((r) => Number(r.torque_nm)))
    ).sort((a, b) => a - b);

    conflicts.push({
      appliedTorqueKey: key,
      appliedTorque: Number(key),
      activeCount: sortedRecords.length,
      torqueGroups,
      records: sortedRecords,
    });
  });

  return conflicts.sort((a, b) => a.appliedTorque - b.appliedTorque);
};

// --- SKELETON COMPONENT ---
const HTWStandardUncertaintySkeleton = () => {
  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-20 animate-pulse">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200">
              {[...Array(6)].map((_, i) => (
                <th key={i} className="px-6 py-4">
                  <div className="h-4 w-20 bg-slate-200 rounded"></div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {[...Array(5)].map((_, i) => (
              <tr key={i}>
                <td className="px-6 py-4">
                  <div className="space-y-1">
                    <div className="h-3 w-24 bg-slate-200 rounded"></div>
                    <div className="h-3 w-24 bg-slate-200 rounded"></div>
                  </div>
                </td>
                <td className="px-6 py-4">
                  <div className="space-y-1">
                    <div className="h-3 w-20 bg-slate-200 rounded"></div>
                    <div className="h-3 w-20 bg-slate-200 rounded"></div>
                  </div>
                </td>
                <td className="px-6 py-4"><div className="h-5 w-16 bg-slate-200 rounded"></div></td>
                <td className="px-6 py-4"><div className="h-5 w-12 bg-slate-200 rounded"></div></td>
                <td className="px-6 py-4"><div className="h-6 w-20 bg-slate-200 rounded-full"></div></td>
                <td className="px-6 py-4 text-right">
                  <div className="flex justify-end gap-2">
                    <div className="h-8 w-8 bg-slate-200 rounded"></div>
                    <div className="h-8 w-8 bg-slate-200 rounded"></div>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// ============================================================================
// DUPLICATE APPLIED TORQUE CONFLICT MODAL
// ============================================================================

interface DuplicateTorqueWarningModalProps {
  conflicts: AppliedTorqueConflict[];
  onClose: () => void;
  onJumpToTorqueGroup?: (torqueNm: number) => void;
}

const DuplicateTorqueWarningModal: React.FC<DuplicateTorqueWarningModalProps> = ({
  conflicts,
  onClose,
  onJumpToTorqueGroup,
}) => {
  if (!conflicts.length) return null;

  const formatDate = (dateString: string) => {
    if (!dateString) return 'N/A';
    return new Date(dateString).toLocaleDateString('en-GB');
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[99999] p-4 animate-fadeIn">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-xl overflow-hidden border border-amber-200">
        <div className="p-6">
          <div className="flex items-start gap-4 mb-4">
            <div className="p-3 bg-amber-100 text-amber-700 rounded-full shrink-0">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <div className="flex-1">
              <h3 className="text-lg font-bold text-gray-900">
                Duplicate Applied Torque Enabled
              </h3>
              <p className="text-sm text-gray-600 mt-1">
                2 or more records with the same Applied Torque value are currently enabled. This will create a conflict in calculation — please keep only one record enabled per Applied Torque before proceeding.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="text-gray-400 hover:text-gray-600 transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="bg-amber-50/60 rounded-lg border border-amber-200 p-4 mb-6 max-h-64 overflow-y-auto space-y-3">
            <h4 className="text-xs font-bold text-amber-800 uppercase tracking-wider">
              Conflicting Enabled Records
            </h4>
            {conflicts.map((conflict) => (
              <div
                key={conflict.appliedTorqueKey}
                className="bg-white rounded-lg border border-amber-200 p-3 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-sm font-bold text-gray-900 font-mono">
                    Applied Torque: {conflict.appliedTorqueKey}
                  </span>
                  <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-red-100 text-red-700">
                    {conflict.activeCount} Enabled
                  </span>
                </div>
                <div className="space-y-1.5">
                  {conflict.records.map((rec) => (
                    <div
                      key={rec.id ?? `${rec.torque_nm}-${rec.indicated_torque}`}
                      className="flex flex-wrap items-center justify-between gap-2 text-xs bg-gray-50 px-2.5 py-1.5 rounded border border-gray-200"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-gray-800">
                          Torque {rec.torque_nm} Nm
                        </span>
                        <span className="text-gray-400">|</span>
                        <span className="font-mono text-gray-700">
                          Ind: {formatTorqueDisplay(rec.indicated_torque)}
                        </span>
                        <span className="text-gray-400">|</span>
                        <span className="text-gray-500">
                          {formatDate(rec.valid_from)} – {formatDate(rec.valid_upto)}
                        </span>
                      </div>
                      {onJumpToTorqueGroup && (
                        <button
                          type="button"
                          onClick={() => {
                            onJumpToTorqueGroup(rec.torque_nm);
                            onClose();
                          }}
                          className="text-blue-600 hover:text-blue-800 font-semibold underline"
                        >
                          View Group
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="w-full sm:w-auto px-5 py-2.5 bg-gray-900 text-white text-sm font-bold rounded-lg hover:bg-black transition-colors shadow-sm"
            >
              Review & Resolve Conflict
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// MAIN MANAGER COMPONENT
// ============================================================================

export const HTWStandardUncertaintyManager: React.FC<HTWStandardUncertaintyManagerProps> = ({ onBack }) => {
  const [currentView, setCurrentView] = useState<'list' | 'add'>('list');

  // State for Edit Modal
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<HTWStandardUncertainty | null>(null);

  // State to control when the list refreshes & highlights newly introduced conflicts
  const [refreshKey, setRefreshKey] = useState(0);
  const [pendingSavedAppliedTorque, setPendingSavedAppliedTorque] = useState<string | null>(null);

  // Handle Scroll Locking
  useEffect(() => {
    if (isEditModalOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isEditModalOpen]);

  // Handlers
  const handleAddNew = () => {
    setCurrentView('add');
  };

  const handleEdit = (item: HTWStandardUncertainty) => {
    setEditingItem(item);
    setIsEditModalOpen(true);
    // Note: We DO NOT change refreshKey here, so the list behind stays static
  };

  const closeEditModal = () => {
    setEditingItem(null);
    setIsEditModalOpen(false);
  };

  const handleSaveSuccess = (savedAppliedTorque?: number | string) => {
    if (savedAppliedTorque !== undefined) {
      setPendingSavedAppliedTorque(normalizeTorqueKey(savedAppliedTorque));
    }
    setRefreshKey(prev => prev + 1);
    setCurrentView('list');
  };

  const handleEditSuccess = (savedAppliedTorque?: number | string) => {
    if (savedAppliedTorque !== undefined) {
      setPendingSavedAppliedTorque(normalizeTorqueKey(savedAppliedTorque));
    }
    setRefreshKey(prev => prev + 1);
    closeEditModal();
  };

  // 1. Render Add Page
  if (currentView === 'add') {
    return (
      <AddUncertaintyPage
        onCancel={() => setCurrentView('list')}
        onSuccess={handleSaveSuccess}
      />
    );
  }

  // 2. Render List (Default) + Edit Modal
  return (
    <div className="animate-fadeIn">
      <HTWStandardUncertaintyList
        onBack={onBack}
        onAddNew={handleAddNew}
        onEdit={handleEdit}
        refreshTrigger={refreshKey}
        pendingSavedAppliedTorque={pendingSavedAppliedTorque}
        onClearPendingSavedAppliedTorque={() => setPendingSavedAppliedTorque(null)}
      />

      {/* 2. USED PORTAL FOR EDIT MODAL */}
      {isEditModalOpen && editingItem && createPortal(
        <EditUncertaintyModal
          item={editingItem}
          onCancel={closeEditModal}
          onSuccess={handleEditSuccess}
        />,
        document.body
      )}
    </div>
  );
};

// ============================================================================
// COMPONENT 1: LIST VIEW
// ============================================================================

interface HTWStandardUncertaintyListProps {
  onBack: () => void;
  onAddNew: () => void;
  onEdit: (item: HTWStandardUncertainty) => void;
  refreshTrigger?: number;
  pendingSavedAppliedTorque?: string | null;
  onClearPendingSavedAppliedTorque?: () => void;
}

interface HTWStandardUncertaintyTorqueGroup {
  torque_nm: number;
  items: HTWStandardUncertainty[];
}

function HTWStandardUncertaintyList({
  onBack,
  onAddNew,
  onEdit,
  refreshTrigger,
  pendingSavedAppliedTorque,
  onClearPendingSavedAppliedTorque,
}: HTWStandardUncertaintyListProps) {
  const [data, setData] = useState<HTWStandardUncertainty[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [togglingTorqueNm, setTogglingTorqueNm] = useState<number | null>(null);
  const [togglingRecordId, setTogglingRecordId] = useState<number | null>(null);
  const [expandedTorqueNm, setExpandedTorqueNm] = useState<number | null>(null);
  const [warningModalConflicts, setWarningModalConflicts] = useState<AppliedTorqueConflict[]>([]);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const fetchData = useCallback(async (): Promise<HTWStandardUncertainty[]> => {
    try {
      setLoading(true);
      setError(null);
      const response = await api.get('/htw-standard-uncertainty/');
      const items: HTWStandardUncertainty[] = response.data || [];
      setData(items);
      return items;
    } catch (err: any) {
      console.error(err);
      setError(err.response?.data?.detail || 'Failed to load data');
      setData([]);
      return [];
    } finally {
      setTimeout(() => setLoading(false), 300);
    }
  }, []);

  useEffect(() => {
    let isMounted = true;
    fetchData().then((items) => {
      if (!isMounted || !pendingSavedAppliedTorque) return;
      const allConflicts = findAppliedTorqueConflicts(items);
      const matching = allConflicts.filter(
        (c) => c.appliedTorqueKey === pendingSavedAppliedTorque
      );
      if (matching.length > 0) {
        setWarningModalConflicts(matching);
        if (matching[0].torqueGroups.length > 0) {
          setExpandedTorqueNm(matching[0].torqueGroups[0]);
        }
      }
      onClearPendingSavedAppliedTorque?.();
    });
    return () => {
      isMounted = false;
    };
  }, [fetchData, refreshTrigger]);

  // Compute all active applied_torque conflicts across all groups
  const conflicts = useMemo(() => findAppliedTorqueConflicts(data), [data]);

  const conflictByRecordId = useMemo(() => {
    const map = new Map<number, AppliedTorqueConflict>();
    conflicts.forEach((conflict) => {
      conflict.records.forEach((rec) => {
        if (rec.id !== undefined) {
          map.set(rec.id, conflict);
        }
      });
    });
    return map;
  }, [conflicts]);

  const conflictsByTorqueGroup = useMemo(() => {
    const map = new Map<number, AppliedTorqueConflict[]>();
    conflicts.forEach((conflict) => {
      conflict.torqueGroups.forEach((torqueGroup) => {
        const existing = map.get(torqueGroup) || [];
        existing.push(conflict);
        map.set(torqueGroup, existing);
      });
    });
    return map;
  }, [conflicts]);

  const jumpToTorqueGroup = (torqueNm: number) => {
    setExpandedTorqueNm(torqueNm);
    setTimeout(() => {
      const el = document.getElementById(`torque-section-${torqueNm}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  };

  const torqueGroups = Object.values(
    data.reduce<Record<string, HTWStandardUncertaintyTorqueGroup>>((groups, item) => {
      const key = String(item.torque_nm);
      if (!groups[key]) {
        groups[key] = { torque_nm: item.torque_nm, items: [] };
      }
      groups[key].items.push(item);
      return groups;
    }, {})
  ).sort((a, b) => a.torque_nm - b.torque_nm);

  const handleToggleGroupStatus = async (group: HTWStandardUncertaintyTorqueGroup) => {
    const isGroupActive = group.items.length > 0 && group.items.every(item => item.is_active);
    const nextStatus = !isGroupActive;

    try {
      setTogglingTorqueNm(group.torque_nm);
      await api.put(
        `/htw-standard-uncertainty/groups/${encodeURIComponent(String(group.torque_nm))}/status`,
        { is_active: nextStatus }
      );
      const updatedItems = await fetchData();

      if (nextStatus) {
        const updatedConflicts = findAppliedTorqueConflicts(updatedItems).filter(
          (c) => c.torqueGroups.includes(group.torque_nm)
        );
        if (updatedConflicts.length > 0) {
          setExpandedTorqueNm(group.torque_nm);
          setWarningModalConflicts(updatedConflicts);
        }
      }
    } catch (err: any) {
      alert(err.response?.data?.detail || 'Failed to update torque group status');
    } finally {
      setTogglingTorqueNm(null);
    }
  };

  const handleToggleRecordStatus = async (item: HTWStandardUncertainty) => {
    if (!item.id) return;
    const nextStatus = !item.is_active;

    try {
      setTogglingRecordId(item.id);
      await api.put(`/htw-standard-uncertainty/records/${item.id}/status`, {
        is_active: nextStatus,
      });
      const updatedItems = await fetchData();

      if (nextStatus) {
        const targetKey = normalizeTorqueKey(item.applied_torque);
        const updatedConflicts = findAppliedTorqueConflicts(updatedItems).filter(
          (c) => c.appliedTorqueKey === targetKey
        );
        if (updatedConflicts.length > 0) {
          setWarningModalConflicts(updatedConflicts);
        }
      }
    } catch (err: any) {
      alert(err.response?.data?.detail || 'Failed to update record status');
    } finally {
      setTogglingRecordId(null);
    }
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm("Are you sure you want to delete this record?")) return;
    try {
      setDeletingId(id);
      await api.delete(`/htw-standard-uncertainty/${id}`);
      setData(prev => prev.filter(s => s.id !== id));
    } catch (err: any) {
      alert(err.response?.data?.detail || 'Failed to delete record');
    } finally {
      setDeletingId(null);
    }
  };

  const formatDate = (dateString: string) => {
    if (!dateString) return 'N/A';
    return new Date(dateString).toLocaleDateString('en-GB');
  };

  const downloadTemplate = async (fileFormat: 'xlsx' | 'csv' = 'xlsx') => {
    try {
      const response = await api.get('/htw-standard-uncertainty/template', {
        params: { file_format: fileFormat },
        responseType: 'blob',
      });

      const blob = new Blob([response.data], {
        type: fileFormat === 'csv'
          ? 'text/csv;charset=utf-8;'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileFormat === 'csv'
        ? 'htw_standard_uncertainty_template.csv'
        : 'htw_standard_uncertainty_template.xlsx';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(err.response?.data?.detail || 'Failed to download template');
    }
  };

  const handleImportClick = () => {
    importInputRef.current?.click();
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportError(null);
    setImporting(true);

    try {
      const formData = new FormData();
      formData.append('file', file);

      await api.post('/htw-standard-uncertainty/import', formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      });

      const updatedItems = await fetchData();
      const updatedConflicts = findAppliedTorqueConflicts(updatedItems);
      if (updatedConflicts.length > 0) {
        setWarningModalConflicts(updatedConflicts);
      }
    } catch (err: any) {
      const detail = err.response?.data?.detail;
      if (typeof detail === 'string') {
        setImportError(detail);
      } else if (Array.isArray(detail)) {
        setImportError(detail.map((d: any) => d.msg || String(d)).join('\n'));
      } else {
        setImportError('Failed to import file');
      }
    } finally {
      setImporting(false);
      e.target.value = '';
    }
  };

  return (
    <div className="animate-fadeIn">
      <div className="flex flex-col md:flex-row md:items-center justify-between mb-6 gap-4">
        <div className="flex items-center">
          <button onClick={onBack} className="mr-4 p-2 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 text-gray-600 shadow-sm transition-colors">
            <ArrowLeft size={20} />
          </button>
          <div>
            <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
              <Activity className="text-blue-600" size={24} />
              Interpolation Ranges
            </h3>
            <p className="text-sm text-gray-500">Manage interpolation uncertainty data points</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => downloadTemplate('xlsx')}
            className="flex items-center px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 shadow-sm transition-colors"
          >
            <Download size={16} className="mr-2" /> Download Template
          </button>

          <button
            type="button"
            onClick={handleImportClick}
            disabled={importing}
            className="flex items-center px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 shadow-sm transition-colors disabled:opacity-70"
          >
            {importing ? <Loader2 size={16} className="mr-2 animate-spin" /> : <Upload size={16} className="mr-2" />}
            Import Excel/CSV
          </button>

          <input
            ref={importInputRef}
            type="file"
            accept=".xlsx,.csv"
            className="hidden"
            onChange={handleImportFile}
          />

          <button onClick={onAddNew} className="flex items-center px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 shadow-sm transition-colors">
            <Plus size={16} className="mr-2" /> Add New Record
          </button>
        </div>
      </div>

      {error && <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {importError && <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700 whitespace-pre-line">{importError}</div>}

      {/* PERSISTENT DUPLICATE APPLIED TORQUE WARNING BANNER */}
      {!loading && conflicts.length > 0 && (
        <div className="mb-6 p-4 sm:p-5 bg-amber-50 border border-amber-300 rounded-xl shadow-sm">
          <div className="flex items-start gap-3">
            <div className="p-2 bg-amber-100 text-amber-700 rounded-lg shrink-0 mt-0.5">
              <AlertTriangle size={20} />
            </div>
            <div className="flex-1 min-w-0">
              <h4 className="text-sm sm:text-base font-bold text-amber-900">
                Calculation Conflict: Duplicate Applied Torque Records Enabled
              </h4>
              <p className="text-xs sm:text-sm text-amber-800 mt-1">
                2 or more records with the same Applied Torque value are currently enabled. This will create a conflict in calculation — please keep only one record enabled per Applied Torque before proceeding.
              </p>

              <div className="mt-3 space-y-2">
                {conflicts.map((conflict) => (
                  <div
                    key={conflict.appliedTorqueKey}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white/90 border border-amber-200 rounded-lg px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-gray-900">
                        Applied Torque: {conflict.appliedTorqueKey}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-semibold">
                        {conflict.activeCount} Active
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {conflict.records.map((rec) => (
                        <button
                          key={rec.id ?? `${rec.torque_nm}-${rec.indicated_torque}`}
                          type="button"
                          onClick={() => jumpToTorqueGroup(rec.torque_nm)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-100/80 hover:bg-amber-200 text-amber-900 font-medium transition-colors"
                          title={`Click to open Torque ${rec.torque_nm} Nm`}
                        >
                          <span>Torque {rec.torque_nm} Nm</span>
                          <span className="text-amber-700 font-mono">
                            (Ind: {formatTorqueDisplay(rec.indicated_torque)})
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <HTWStandardUncertaintySkeleton />
      ) : (
        <div className="space-y-4 mb-20">
          {torqueGroups.length === 0 ? (
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 px-6 py-8 text-center text-gray-500">
              No records found.
            </div>
          ) : (
            torqueGroups.map((group) => {
              const isGroupActive = group.items.length > 0 && group.items.every(item => item.is_active);
              const isGroupMixed = group.items.some(item => item.is_active) && !isGroupActive;
              const isToggling = togglingTorqueNm === group.torque_nm;
              const isExpanded = expandedTorqueNm === group.torque_nm;
              const isGroupBusy = isToggling || group.items.some(
                item => item.id !== undefined && togglingRecordId === item.id
              );
              const groupConflicts = conflictsByTorqueGroup.get(group.torque_nm) || [];
              const hasGroupConflict = groupConflicts.length > 0;

              return (
                <section
                  key={group.torque_nm}
                  id={`torque-section-${group.torque_nm}`}
                  className={`bg-white rounded-xl shadow-sm border overflow-hidden transition-colors ${
                    hasGroupConflict
                      ? 'border-amber-300 ring-1 ring-amber-100'
                      : 'border-gray-200'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 sm:px-6 py-4 bg-gray-50/70">
                    <button
                      type="button"
                      onClick={() => setExpandedTorqueNm(isExpanded ? null : group.torque_nm)}
                      aria-expanded={isExpanded}
                      aria-controls={`torque-group-${group.torque_nm}`}
                      className="flex min-w-0 items-center gap-3 text-left"
                    >
                      {isExpanded
                        ? <ChevronDown size={18} className="shrink-0 text-gray-500" />
                        : <ChevronRight size={18} className="shrink-0 text-gray-500" />}
                      <span className="min-w-0">
                        <span className="block text-base font-bold text-gray-900">
                          Torque {group.torque_nm} Nm
                          <span className="ml-2 text-xs font-medium text-gray-500">
                            {group.items.length} {group.items.length === 1 ? 'record' : 'records'}
                          </span>
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-2">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            isGroupMixed
                              ? 'bg-amber-100 text-amber-700'
                              : isGroupActive
                                ? 'bg-green-100 text-green-700'
                                : 'bg-red-100 text-red-700'
                          }`}>
                            {isGroupMixed ? 'Mixed status' : isGroupActive ? 'Active' : 'Inactive'}
                          </span>

                          {hasGroupConflict && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-700 border border-red-200">
                              <AlertTriangle size={11} />
                              {groupConflicts.length} Duplicate Applied Torque {groupConflicts.length === 1 ? 'Conflict' : 'Conflicts'}
                            </span>
                          )}

                          <span className="text-xs font-normal text-gray-500">
                            Use the group toggle for all rows or each row toggle individually.
                          </span>
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggleGroupStatus(group)}
                      disabled={isGroupBusy}
                      aria-pressed={isGroupActive}
                      className={`inline-flex shrink-0 items-center justify-center px-3 py-2 rounded-lg text-sm font-medium border transition-colors disabled:opacity-60 ${
                        isGroupActive
                          ? 'text-red-700 bg-white border-red-200 hover:bg-red-50'
                          : 'text-green-700 bg-white border-green-200 hover:bg-green-50'
                      }`}
                    >
                      {isToggling
                        ? <Loader2 size={15} className="mr-2 animate-spin" />
                        : isGroupActive
                          ? <PowerOff size={15} className="mr-2" />
                          : <CheckCircle size={15} className="mr-2" />}
                      {isGroupActive ? 'Set group inactive' : 'Set group active'}
                    </button>
                  </div>

                  {isExpanded && (
                    <div id={`torque-group-${group.torque_nm}`} className="overflow-x-auto border-t border-gray-100">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-white border-b border-gray-200 text-xs font-bold text-gray-500 uppercase">
                            <th className="px-6 py-4">Valid Range</th>
                            <th className="px-6 py-4">Applied vs Indicated</th>
                            <th className="px-6 py-4">Error</th>
                            <th className="px-6 py-4">Uncertainty (%)</th>
                            <th className="px-6 py-4">Status</th>
                            <th className="px-6 py-4 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 text-sm">
                          {[...group.items]
                            .sort((a, b) => Number(a.applied_torque) - Number(b.applied_torque))
                            .map((item) => {
                              const rowConflict = item.id !== undefined ? conflictByRecordId.get(item.id) : undefined;
                              const otherTorqueGroups = rowConflict
                                ? rowConflict.records
                                    .filter((r) => r.id !== item.id)
                                    .map((r) => `${r.torque_nm} Nm`)
                                : [];

                              return (
                                <tr
                                  key={item.id}
                                  className={`transition-colors ${
                                    rowConflict
                                      ? 'bg-amber-50/60 hover:bg-amber-50'
                                      : 'hover:bg-blue-50/30'
                                  }`}
                                >
                                  <td className="px-6 py-4">
                                    <div className="flex flex-col text-xs space-y-1">
                                      <span className="text-gray-600 flex items-center gap-1"><Calendar size={10} /> {formatDate(item.valid_from)}</span>
                                      <span className="text-gray-400 text-[10px] pl-4">to</span>
                                      <span className="text-gray-600 flex items-center gap-1"><Calendar size={10} /> {formatDate(item.valid_upto)}</span>
                                    </div>
                                  </td>
                                  <td className="px-6 py-4 text-xs space-y-1">
                                    <div className="flex justify-between w-32"><span className="text-gray-500">App:</span><span className="font-mono font-semibold">{item.applied_torque}</span></div>
                                    <div className="flex justify-between w-32"><span className="text-gray-500">Ind:</span><span className="font-mono">{item.indicated_torque}</span></div>
                                    {rowConflict && (
                                      <div className="pt-1">
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-medium border border-amber-200">
                                          <AlertTriangle size={11} />
                                          {rowConflict.activeCount} active for App {rowConflict.appliedTorqueKey}
                                          {otherTorqueGroups.length > 0 && ` (also in ${otherTorqueGroups.join(', ')})`}
                                        </span>
                                      </div>
                                    )}
                                  </td>
                                  <td className={`px-6 py-4 font-mono font-medium ${
                                    Number(item.error_value) < 0 ? 'text-red-600' : 'text-green-600'
                                  }`}>
                                    {Number(item.error_value) === 0 ? '0' : Number(item.error_value).toFixed(8)}
                                  </td>
                                  <td className="px-6 py-4 font-bold text-gray-700">{item.uncertainty_percent}%</td>
                                  <td className="px-6 py-4">
                                    <button
                                      type="button"
                                      onClick={() => handleToggleRecordStatus(item)}
                                      disabled={isGroupBusy || item.id === undefined}
                                      aria-pressed={item.is_active}
                                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium disabled:opacity-60 ${
                                        item.is_active
                                          ? rowConflict
                                            ? 'bg-amber-100 text-amber-800 ring-1 ring-amber-300 hover:bg-amber-200'
                                            : 'bg-green-100 text-green-700 hover:bg-green-200'
                                          : 'bg-red-100 text-red-700 hover:bg-red-200'
                                      }`}
                                    >
                                      {togglingRecordId === item.id
                                        ? <Loader2 size={12} className="mr-1 animate-spin" />
                                        : item.is_active
                                          ? rowConflict
                                            ? <AlertTriangle size={12} className="mr-1" />
                                            : <CheckCircle size={12} className="mr-1" />
                                          : <PowerOff size={12} className="mr-1" />}
                                      {item.is_active ? (rowConflict ? 'Active (Conflict)' : 'Active') : 'Inactive'}
                                    </button>
                                  </td>
                                  <td className="px-6 py-4 text-right">
                                    <div className="flex items-center justify-end gap-2">
                                      <button onClick={() => onEdit(item)} className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors" title="Edit">
                                        <Edit size={16} />
                                      </button>
                                      <button onClick={() => handleDelete(item.id!)} disabled={deletingId === item.id} className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-50" title="Delete">
                                        {deletingId === item.id ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
      )}

      {warningModalConflicts.length > 0 && createPortal(
        <DuplicateTorqueWarningModal
          conflicts={warningModalConflicts}
          onClose={() => setWarningModalConflicts([])}
          onJumpToTorqueGroup={jumpToTorqueGroup}
        />,
        document.body
      )}
    </div>
  );
}

// ============================================================================
// COMPONENT 2: ADD PAGE (Full Page)
// ============================================================================

interface AddUncertaintyPageProps {
  onCancel: () => void;
  onSuccess: (savedAppliedTorque?: number | string) => void;
}

const AddUncertaintyPage: React.FC<AddUncertaintyPageProps> = ({ onCancel, onSuccess }) => {
  const [formData, setFormData] = useState({
    valid_from: '',
    valid_upto: '',
    torque_nm: '',
    applied_torque: '',
    indicated_torque: '',
    error_value: '',
    uncertainty_percent: ''
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
  const { name, value } = e.target;

  setFormData(prev => {
    const updated = {
      ...prev,
      [name]: value
    };

    if (name === 'applied_torque' || name === 'indicated_torque') {
      const applied = parseFloat(
        name === 'applied_torque' ? value : updated.applied_torque
      );

      const indicated = parseFloat(
        name === 'indicated_torque' ? value : updated.indicated_torque
      );

      updated.error_value =
        Number.isFinite(applied) && Number.isFinite(indicated)
          ? (applied - indicated).toFixed(4)
          : '';
    }

    return updated;
  });
};

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const torqueNm = Number(formData.torque_nm);
      if (!Number.isInteger(torqueNm)) {
        setError('Torque (Nm) must be a whole number.');
        return;
      }

      const appliedTorqueVal = parseFloat(formData.applied_torque);
      const payload = {
        ...formData,
        torque_nm: torqueNm,
        applied_torque: appliedTorqueVal,
        indicated_torque: parseFloat(formData.indicated_torque),
        error_value: parseFloat(formData.error_value),
        uncertainty_percent: parseFloat(formData.uncertainty_percent),
      };

      await api.post('/htw-standard-uncertainty/', payload);
      onSuccess(appliedTorqueVal);
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Failed to save record.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="animate-fadeIn max-w-4xl mx-auto mb-20">
      <div className="mb-6">
        <button
          onClick={onCancel}
          className="flex items-center text-gray-500 hover:text-blue-600 transition-colors font-medium text-sm"
        >
          <ArrowLeft size={16} className="mr-2" /> Back to List
        </button>
      </div>

      <div className="bg-white rounded-xl shadow-lg border border-gray-100 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/50">
          <h3 className="text-xl font-bold text-gray-900 flex items-center">
            <Plus className="w-5 h-5 text-blue-600 mr-2" />
            Add New Standard Uncertainty
          </h3>
        </div>

        {error && (
          <div className="mx-6 mt-4 px-4 py-3 bg-red-50 border border-red-100 text-red-700 rounded-lg text-sm flex items-center">
            <Info size={16} className="mr-2" /> {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-6">
          {/* Dates */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">Valid From <span className="text-red-500">*</span></label>
              <input
                type="date"
                name="valid_from"
                value={formData.valid_from}
                onChange={handleChange}
                required
                className="w-full border border-gray-300 rounded-lg px-4 py-2.5 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">Valid Up To <span className="text-red-500">*</span></label>
              <input
                type="date"
                name="valid_upto"
                value={formData.valid_upto}
                onChange={handleChange}
                required
                className="w-full border border-gray-300 rounded-lg px-4 py-2.5 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-all"
              />
            </div>
          </div>

          <hr className="border-gray-100" />

          {/* Torque Values */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">Torque (Nm) <span className="text-red-500">*</span></label>
              <input
                type="number"
                name="torque_nm"
                value={formData.torque_nm}
                onChange={handleChange}
                required step="1"
                placeholder="e.g. 1500"
                className="w-full border border-gray-300 rounded-lg px-4 py-2.5 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">Applied Torque <span className="text-red-500">*</span></label>
              <input
                type="number"
                name="applied_torque"
                value={formData.applied_torque}
                onChange={handleChange}
                required step="0.0001"
                placeholder="0.0000"
                className="w-full border border-gray-300 rounded-lg px-4 py-2.5 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">Indicated Torque <span className="text-red-500">*</span></label>
              <input
                type="number"
                name="indicated_torque"
                value={formData.indicated_torque}
                onChange={handleChange}
                required step="0.0001"
                placeholder="0.0000"
                className="w-full border border-gray-300 rounded-lg px-4 py-2.5 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
              />
            </div>
            <div>
  <label className="block text-sm font-medium text-gray-700 mb-1">
    Error Value <span className="text-red-500">*</span>
  </label>

  <input
    type="number"
    name="error_value"
    value={formData.error_value}
    readOnly
    required
    step="0.0001"
    placeholder="Automatically calculated"
    className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-gray-100 text-gray-700 cursor-not-allowed font-mono"
  />

  <p className="text-xs text-gray-500 mt-1">
    Automatically calculated: Applied Torque - Indicated Torque
  </p>
</div>
          </div>

          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-1">Uncertainty (%) <span className="text-red-500">*</span></label>
            <input
              type="number"
              name="uncertainty_percent"
              value={formData.uncertainty_percent}
              onChange={handleChange}
              required step="0.0001"
              placeholder="0.0000"
              className="w-full border border-gray-300 rounded-lg px-4 py-2.5 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
            />
          </div>

          <div className="mt-8 flex items-center justify-end gap-3 pt-6 border-t border-gray-100">
            <button type="button" onClick={onCancel} className="px-6 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors">
              Cancel
            </button>
            <button type="submit" disabled={loading} className="flex items-center px-6 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 shadow-sm disabled:opacity-70 transition-all">
              {loading ? <Loader2 size={18} className="mr-2 animate-spin" /> : <Save size={18} className="mr-2" />}
              Save Record
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// ============================================================================
// COMPONENT 3: EDIT MODAL (Popup)
// ============================================================================

interface EditUncertaintyModalProps {
  item: HTWStandardUncertainty;
  onCancel: () => void;
  onSuccess: (savedAppliedTorque?: number | string) => void;
}

const EditUncertaintyModal: React.FC<EditUncertaintyModalProps> = ({ item, onCancel, onSuccess }) => {
  const [formData, setFormData] = useState({
    valid_from: item.valid_from ? item.valid_from.split('T')[0] : '',
    valid_upto: item.valid_upto ? item.valid_upto.split('T')[0] : '',
    torque_nm: item.torque_nm.toString(),
    applied_torque: item.applied_torque.toString(),
    indicated_torque: item.indicated_torque.toString(),
    error_value: item.error_value.toString(),
    uncertainty_percent: item.uncertainty_percent.toString()
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
  const { name, value } = e.target;

  setFormData(prev => {
    const updated = {
      ...prev,
      [name]: value
    };

    // Automatically calculate Error Value
    if (name === 'applied_torque' || name === 'indicated_torque') {
      const applied = parseFloat(
        name === 'applied_torque' ? value : updated.applied_torque
      );

      const indicated = parseFloat(
        name === 'indicated_torque' ? value : updated.indicated_torque
      );

      updated.error_value =
        Number.isFinite(applied) && Number.isFinite(indicated)
          ? (applied - indicated).toFixed(4)
          : '';
    }

    return updated;
  });
};

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const torqueNm = Number(formData.torque_nm);
      if (!Number.isInteger(torqueNm)) {
        setError('Torque (Nm) must be a whole number.');
        return;
      }

      const appliedTorqueVal = parseFloat(formData.applied_torque);
      const payload = {
        ...formData,
        torque_nm: torqueNm,
        applied_torque: appliedTorqueVal,
        indicated_torque: parseFloat(formData.indicated_torque),
        error_value: parseFloat(formData.error_value),
        uncertainty_percent: parseFloat(formData.uncertainty_percent),
      };

      await api.put(`/htw-standard-uncertainty/${item.id}`, payload);
      onSuccess(appliedTorqueVal);
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Failed to update record.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[99999] p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl animate-fadeIn overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
          <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
            <ArrowRightLeft className="text-blue-600" size={20} />
            Edit Uncertainty Record
          </h3>
          <button onClick={onCancel} className="text-gray-400 hover:text-gray-600 transition-colors">
            <X size={20} />
          </button>
        </div>

        {error && (
          <div className="mx-6 mt-4 p-3 bg-red-50 text-red-700 rounded-lg flex items-center gap-2 text-sm">
            <AlertCircle size={16} /> {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Valid From <span className="text-red-500">*</span></label>
              <input type="date" name="valid_from" value={formData.valid_from} onChange={handleChange} required className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Valid Up To <span className="text-red-500">*</span></label>
              <input type="date" name="valid_upto" value={formData.valid_upto} onChange={handleChange} required className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Torque (Nm) <span className="text-red-500">*</span></label>
              <input type="number" name="torque_nm" value={formData.torque_nm} onChange={handleChange} required step="1" className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Applied Torque <span className="text-red-500">*</span></label>
              <input type="number" name="applied_torque" value={formData.applied_torque} onChange={handleChange} required step="0.0001" className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Indicated Torque <span className="text-red-500">*</span></label>
              <input type="number" name="indicated_torque" value={formData.indicated_torque} onChange={handleChange} required step="0.0001" className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono" />
            </div>
            <div>
  <label className="block text-sm font-semibold text-gray-700 mb-1">
    Error Value <span className="text-red-500">*</span>
  </label>

  <input
    type="number"
    name="error_value"
    value={formData.error_value}
    readOnly
    required
    step="0.0001"
    placeholder="Automatically calculated"
    className="w-full border border-gray-300 rounded-lg px-4 py-2.5 bg-gray-100 text-gray-700 cursor-not-allowed font-mono"
  />

  <p className="text-xs text-gray-500 mt-1">
    Automatically calculated: Applied Torque - Indicated Torque
  </p>
</div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Uncertainty (%) <span className="text-red-500">*</span></label>
            <input type="number" name="uncertainty_percent" value={formData.uncertainty_percent} onChange={handleChange} required step="0.0001" className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono" />
          </div>

          <div className="mt-8 flex items-center justify-end gap-3 pt-4 border-t border-gray-100">
            <button type="button" onClick={onCancel} disabled={loading} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors">
              Cancel
            </button>
            <button type="submit" disabled={loading} className="flex items-center gap-2 px-6 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 shadow-sm disabled:opacity-70 transition-all">
              {loading ? <Loader2 size={18} className="mr-2 animate-spin" /> : <Save size={18} className="mr-2" />}
              Update Record
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
