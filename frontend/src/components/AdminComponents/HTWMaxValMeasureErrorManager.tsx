import React, { useState, useEffect, useCallback, FormEvent, useRef } from 'react';
import { createPortal } from 'react-dom'; // 1. Import createPortal
import { 
  Loader2, Plus, ArrowLeft, CheckCircle, 
  PowerOff, Trash2, Edit, AlertCircle, Save, TrendingUp, 
  X, ArrowRightLeft,  
} from 'lucide-react';
import { api } from '../../api/config'; // Adjust path

// --- TYPES ---
export interface HTWMaxValMeasureErr {
  id?: number;
  range_min: number;
  range_max: number;
  un_percent: number;
  batch_id?: number | null;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

interface HTWMaxValMeasureErrPayload {
  range_min: number;
  range_max: number;
  un_percent: number;
  is_active?: boolean;
}

interface HTWMaxValMeasureErrGroup {
  key: string;
  batch_id: number | null;
  items: HTWMaxValMeasureErr[];
}

interface HTWMaxValMeasureErrBatchPayload {
  records: Array<{
    range_min: number;
    range_max: number;
    un_percent: number;
  }>;
}

interface HTWMaxValMeasureErrorManagerProps {
  onBack: () => void;
}

// --- SKELETON COMPONENT ---
const HTWMaxValMeasureErrorSkeleton = () => {
  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden animate-pulse mb-20">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200">
              {[...Array(5)].map((_, i) => (
                <th key={i} className="px-6 py-4">
                  <div className="h-4 w-24 bg-slate-200 rounded"></div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {[...Array(5)].map((_, i) => (
              <tr key={i}>
                <td className="px-6 py-4"><div className="h-5 w-16 bg-slate-200 rounded"></div></td>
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
// MAIN MANAGER COMPONENT
// ============================================================================
export const HTWMaxValMeasureErrorManager: React.FC<HTWMaxValMeasureErrorManagerProps> = ({ onBack }) => {
  // --- STATE ---
  const [viewMode, setViewMode] = useState<'list' | 'add' | 'add-batch'>('list');
  const [data, setData] = useState<HTWMaxValMeasureErr[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // --- EDIT MODAL STATE ---
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<HTWMaxValMeasureErr | null>(null);

  // --- ACTION LOADING STATE ---
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [togglingGroupId, setTogglingGroupId] = useState<number | null>(null);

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

  // --- API FETCH ---
  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await api.get('/htw/max-val-measure-err');
      setData(response.data || []);
    } catch (err: any) {
      console.error(err);
      setError(err.response?.data?.detail || 'Failed to load measurement error data');
    } finally {
      // Artificial delay for smoother skeleton transition
      setTimeout(() => setLoading(false), 300);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const errorGroups = Object.values(
    data.reduce<Record<string, HTWMaxValMeasureErrGroup>>((groups, item) => {
      const batchId = item.batch_id ?? null;
      const key = batchId !== null
        ? `batch:${batchId}`
        : `record:${item.id}`;
      if (!groups[key]) {
        groups[key] = { key, batch_id: batchId, items: [] };
      }
      groups[key].items.push(item);
      return groups;
    }, {})
  );
  const batchGroups = errorGroups
    .filter(group => group.batch_id !== null)
    .sort((a, b) => (a.batch_id || 0) - (b.batch_id || 0));
  const standaloneGroups = errorGroups
    .filter(group => group.batch_id === null)
    .sort((a, b) => {
      const left = a.items[0];
      const right = b.items[0];
      return left.range_min - right.range_min || left.range_max - right.range_max;
    });
  const activeGroupCount = errorGroups.filter(
    group => group.items.some(item => item.is_active)
  ).length;

  // --- HANDLERS ---
  const handleAddNewClick = () => {
    setViewMode('add');
  };

  const handleAddBatchClick = () => {
    setViewMode('add-batch');
  };

  const handleEditClick = (item: HTWMaxValMeasureErr) => {
    setEditingItem(item);
    setIsEditModalOpen(true);
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm("Deactivate this measurement error record?")) return;
    try {
      setDeletingId(id);
      await api.delete(`/htw/max-val-measure-err/${id}`);
      await fetchData();
    } catch (err: any) {
      alert(err.response?.data?.detail || 'Failed to delete record');
    } finally {
      setDeletingId(null);
    }
  };

  const handleToggleGroupStatus = async (group: HTWMaxValMeasureErrGroup) => {
    const recordId = group.items[0]?.id;
    if (!recordId) return;

    const hasActiveRows = group.items.some(item => item.is_active);
    const isGroupSelected = hasActiveRows && activeGroupCount === 1;
    const isFullyActive = group.items.every(item => item.is_active);
    try {
      setTogglingGroupId(recordId);
      await api.put(`/htw/max-val-measure-err/groups/${recordId}/status`, {
        is_active: !(isGroupSelected && isFullyActive),
      });
      await fetchData();
    } catch (err: any) {
      alert(err.response?.data?.detail || 'Failed to update group status');
    } finally {
      setTogglingGroupId(null);
    }
  };

  const handleToggleRecordStatus = async (item: HTWMaxValMeasureErr) => {
    if (!item.id) return;

    const isOnlyActiveGroup = item.is_active && activeGroupCount === 1;
    try {
      setTogglingGroupId(item.id);
      await api.put(`/htw/max-val-measure-err/records/${item.id}/status`, {
        is_active: !isOnlyActiveGroup,
      });
      await fetchData();
    } catch (err: any) {
      alert(err.response?.data?.detail || 'Failed to update record status');
    } finally {
      setTogglingGroupId(null);
    }
  };

  const handleSave = async (payload: HTWMaxValMeasureErrPayload, isEdit: boolean) => {
    setSubmitting(true);
    try {
      if (isEdit && editingItem?.id) {
        await api.put(`/htw/max-val-measure-err/${editingItem.id}`, payload);
        setIsEditModalOpen(false);
        setEditingItem(null);
      } else {
        await api.post('/htw/max-val-measure-err', payload);
        setViewMode('list');
      }
      await fetchData();
    } catch (err: any) {
      throw err;
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveBatch = async (payload: HTWMaxValMeasureErrBatchPayload) => {
    setSubmitting(true);
    try {
      await api.post('/htw/max-val-measure-err/batches', payload);
      setViewMode('list');
      await fetchData();
    } finally {
      setSubmitting(false);
    }
  };

  // --- RENDER ---
  if (viewMode === 'add') {
    return (
      <AddMaxErrorPage 
        onCancel={() => setViewMode('list')} 
        onSave={(payload) => handleSave(payload, false)}
        submitting={submitting}
      />
    );
  }

  if (viewMode === 'add-batch') {
    return (
      <AddMaxErrorBatchPage
        onCancel={() => setViewMode('list')}
        onSave={handleSaveBatch}
        submitting={submitting}
      />
    );
  }

  return (
    <div className="animate-fadeIn">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between mb-6 gap-4">
        <div className="flex items-center">
          <button onClick={onBack} className="mr-4 p-2 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 text-gray-600 shadow-sm transition-colors">
            <ArrowLeft size={20} />
          </button>
          <div>
             <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
               <TrendingUp size={24} className="text-blue-500" />
               Max Measurement Error (Un%)
             </h3>
             <p className="text-sm text-gray-500">Select one batch or standalone record for calculations</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={handleAddBatchClick}
            className="flex items-center px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm transition-colors"
          >
            <Plus size={16} className="mr-2" /> Create Batch
          </button>
          <button
            onClick={handleAddNewClick}
            className="flex items-center px-4 py-2 text-sm font-medium text-white bg-blue-500 rounded-lg hover:bg-blue-600 shadow-sm transition-colors"
          >
            <Plus size={16} className="mr-2" /> Add Limit
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg flex items-center text-red-700 text-sm">
          <AlertCircle size={18} className="mr-2" /> {error}
        </div>
      )}

      {/* List Table */}
      {loading ? (
        <HTWMaxValMeasureErrorSkeleton />
      ) : (
        <div className="space-y-4 mb-20">
          {data.length === 0 ? (
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 px-6 py-8 text-center text-gray-500">
              No records found.
            </div>
          ) : (
            <>
              {batchGroups.map((group) => {
                const hasAnyActiveRows = group.items.some(item => item.is_active);
                const isFullyActive = group.items.every(item => item.is_active);
                const isGroupPartial = hasAnyActiveRows && !isFullyActive;
                const isGroupSelected = hasAnyActiveRows && activeGroupCount === 1;
                const hasMultipleActiveGroups = activeGroupCount > 1;
                const groupId = group.items[0]?.id;
                const isToggling = group.items.some(
                  item => item.id !== undefined && togglingGroupId === item.id
                );

                return (
                  <section key={group.key} className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-6 py-4 border-b border-gray-100 bg-gray-50/70">
                      <div>
                        <h4 className="text-base font-bold text-gray-900">
                          Batch #{group.batch_id}
                          <span className="ml-2 text-xs font-medium text-gray-500">
                            {group.items.length} {group.items.length === 1 ? 'record' : 'records'}
                          </span>
                        </h4>
                        <div className="mt-1 flex items-center gap-2">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            isGroupPartial || (hasMultipleActiveGroups && hasAnyActiveRows)
                              ? 'bg-amber-100 text-amber-700'
                              : hasAnyActiveRows
                                ? 'bg-green-100 text-green-700'
                                : 'bg-red-100 text-red-700'
                          }`}>
                            {hasMultipleActiveGroups && hasAnyActiveRows
                              ? isGroupPartial
                                ? 'Multiple active groups · partial'
                                : 'Multiple active groups'
                              : isGroupPartial
                                ? 'Partially active'
                                : hasAnyActiveRows
                                  ? 'Active'
                                  : 'Inactive'}
                          </span>
                          <span className="text-xs text-gray-500">
                            Batch status applies to every row; row toggles can adjust individual records.
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleToggleGroupStatus(group)}
                        disabled={isToggling || groupId === undefined}
                        aria-pressed={isGroupSelected}
                        className={`inline-flex items-center justify-center px-3 py-2 rounded-lg text-sm font-medium border transition-colors disabled:opacity-60 ${
                          isGroupSelected
                            ? 'text-red-700 bg-white border-red-200 hover:bg-red-50'
                            : 'text-green-700 bg-white border-green-200 hover:bg-green-50'
                        }`}
                      >
                        {isToggling
                          ? <Loader2 size={15} className="mr-2 animate-spin" />
                          : isGroupSelected
                            ? <PowerOff size={15} className="mr-2" />
                            : <CheckCircle size={15} className="mr-2" />}
                        {isGroupSelected && isFullyActive
                          ? 'Deactivate batch'
                          : isGroupSelected
                            ? 'Activate remaining records'
                            : 'Select this batch'}
                      </button>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-white border-b border-gray-200 text-xs font-bold text-gray-500 uppercase">
                            <th className="px-6 py-4">Min Range</th>
                            <th className="px-6 py-4">Max Range</th>
                            <th className="px-6 py-4">Max Error (Un %)</th>
                            <th className="px-6 py-4">Status</th>
                            <th className="px-6 py-4 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 text-sm">
                          {group.items.map((item) => (
                            <tr key={item.id} className="hover:bg-blue-50/30 transition-colors">
                              <td className="px-6 py-4 font-mono font-medium text-gray-700">{item.range_min}</td>
                              <td className="px-6 py-4 font-mono font-medium text-gray-700">{item.range_max}</td>
                              <td className="px-6 py-4 font-bold text-blue-600">{item.un_percent}%</td>
                              <td className="px-6 py-4">
                                <button
                                  type="button"
                                  onClick={() => handleToggleRecordStatus(item)}
                                  disabled={isToggling || togglingGroupId === item.id}
                                  aria-pressed={item.is_active && activeGroupCount === 1}
                                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium disabled:opacity-60 ${
                                    item.is_active && activeGroupCount === 1
                                      ? 'bg-green-100 text-green-700'
                                      : item.is_active
                                        ? 'bg-amber-100 text-amber-700'
                                        : 'bg-red-100 text-red-700'
                                  }`}
                                >
                                  {togglingGroupId === item.id
                                    ? <Loader2 size={12} className="mr-1 animate-spin" />
                                    : item.is_active
                                      ? <CheckCircle size={12} className="mr-1" />
                                      : <PowerOff size={12} className="mr-1" />}
                                  {item.is_active && activeGroupCount > 1
                                    ? 'Select'
                                    : item.is_active
                                      ? 'Active'
                                      : 'Activate'}
                                </button>
                              </td>
                              <td className="px-6 py-4 text-right">
                                <div className="flex items-center justify-end gap-2">
                                  <button onClick={() => handleEditClick(item)} className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors" title="Edit">
                                    <Edit size={16} />
                                  </button>
                                  <button onClick={() => handleDelete(item.id!)} disabled={deletingId === item.id} className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-50" title="Deactivate record">
                                    {deletingId === item.id ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })}

              {standaloneGroups.length > 0 && (
                <section className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                  <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/70">
                    <h4 className="text-base font-bold text-gray-900">Standalone Records</h4>
                    <p className="text-xs text-gray-500">
                      Records without a batch ID keep the original row-by-row layout.
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-white border-b border-gray-200 text-xs font-bold text-gray-500 uppercase">
                          <th className="px-6 py-4">Min Range</th>
                          <th className="px-6 py-4">Max Range</th>
                          <th className="px-6 py-4">Max Error (Un %)</th>
                          <th className="px-6 py-4">Status</th>
                          <th className="px-6 py-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 text-sm">
                        {standaloneGroups.map((group) => {
                          const item = group.items[0];
                          const isGroupSelected = item.is_active && activeGroupCount === 1;
                          const hasMultipleActiveGroups = activeGroupCount > 1;
                          const isToggling = item.id !== undefined && togglingGroupId === item.id;

                          return (
                            <tr key={item.id} className="hover:bg-blue-50/30 transition-colors">
                              <td className="px-6 py-4 font-mono font-medium text-gray-700">{item.range_min}</td>
                              <td className="px-6 py-4 font-mono font-medium text-gray-700">{item.range_max}</td>
                              <td className="px-6 py-4 font-bold text-blue-600">{item.un_percent}%</td>
                              <td className="px-6 py-4">
                                <button
                                  type="button"
                                  onClick={() => handleToggleRecordStatus(item)}
                                  disabled={isToggling || item.id === undefined}
                                  aria-pressed={isGroupSelected}
                                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium disabled:opacity-60 ${
                                    isGroupSelected
                                      ? 'bg-green-100 text-green-700'
                                      : item.is_active && hasMultipleActiveGroups
                                        ? 'bg-amber-100 text-amber-700'
                                        : 'bg-red-100 text-red-700'
                                  }`}
                                >
                                  {isToggling
                                    ? <Loader2 size={12} className="mr-1 animate-spin" />
                                    : isGroupSelected
                                      ? <CheckCircle size={12} className="mr-1" />
                                      : item.is_active
                                        ? <CheckCircle size={12} className="mr-1" />
                                        : <PowerOff size={12} className="mr-1" />}
                                  {isGroupSelected
                                    ? 'Active'
                                    : item.is_active && hasMultipleActiveGroups
                                      ? 'Select'
                                      : 'Activate'}
                                </button>
                              </td>
                              <td className="px-6 py-4 text-right">
                                <div className="flex items-center justify-end gap-2">
                                  <button onClick={() => handleEditClick(item)} className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors" title="Edit">
                                    <Edit size={16} />
                                  </button>
                                  <button onClick={() => handleDelete(item.id!)} disabled={deletingId === item.id} className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-50" title="Deactivate record">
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
                </section>
              )}
            </>
          )}
        </div>
      )}

      {/* 2. USED PORTAL FOR EDIT MODAL */}
      {isEditModalOpen && editingItem && createPortal(
        <EditMaxErrorModal 
          item={editingItem}
          onCancel={() => setIsEditModalOpen(false)}
          onSave={(payload) => handleSave(payload, true)}
          submitting={submitting}
        />,
        document.body
      )}
    </div>
  );
};

// ============================================================================
// COMPONENT 1: ADD PAGE (Full Page View)
// ============================================================================
interface AddPageProps {
  onCancel: () => void;
  onSave: (payload: HTWMaxValMeasureErrPayload) => Promise<void>;
  submitting: boolean;
}

const AddMaxErrorPage: React.FC<AddPageProps> = ({ onCancel, onSave, submitting }) => {
  const [formData, setFormData] = useState({
    range_min: '',
    range_max: '',
    un_percent: ''
  });
  const [error, setError] = useState<string | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value
    }));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    
    const min = parseFloat(formData.range_min);
    const max = parseFloat(formData.range_max);
    const un = parseFloat(formData.un_percent);

    if (isNaN(min) || isNaN(max) || isNaN(un)) {
      setError("Please enter valid numeric values.");
      return;
    }
    if (min >= max) {
      setError("Range Minimum must be less than Range Maximum.");
      return;
    }

    try {
      await onSave({
        range_min: min,
        range_max: max,
        un_percent: un,
        is_active: true
      });
    } catch (err: any) {
      setError(err.response?.data?.detail || "Failed to save");
    }
  };

  return (
    <div className="max-w-xl mx-auto animate-fadeIn mb-20">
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
            <Plus className="w-5 h-5 text-blue-500 mr-2" />
            Add Max Error Limit
          </h3>
        </div>

        {error && (
          <div className="mx-6 mt-4 px-4 py-3 bg-red-50 border border-red-100 text-red-700 rounded-lg text-sm flex items-center">
            <AlertCircle size={16} className="mr-2" /> {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-6">
          <div className="grid grid-cols-2 gap-5">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Range Min <span className="text-red-500">*</span></label>
              <input
                type="number"
                name="range_min"
                value={formData.range_min}
                onChange={handleChange}
                required
                step="0.0001"
                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Range Max<span className="text-red-500">*</span></label>
              <input
                type="number"
                name="range_max"
                value={formData.range_max}
                onChange={handleChange}
                required
                step="0.0001"
                className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Max Error (Un %) <span className="text-red-500">*</span></label>
            <div className="relative">
              <input
                type="number"
                name="un_percent"
                value={formData.un_percent}
                onChange={handleChange}
                required
                step="0.0001"
                className="w-full pl-4 pr-10 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
              />
              <span className="absolute right-4 top-2.5 text-gray-400 font-bold">%</span>
            </div>
          </div>

          <div className="pt-4 flex items-center justify-end gap-3 border-t border-gray-100">
            <button type="button" onClick={onCancel} className="px-6 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors">
              Cancel
            </button>
            <button type="submit" disabled={submitting} className="flex items-center px-6 py-2.5 text-sm font-medium text-white bg-blue-500 rounded-lg hover:bg-blue-600 shadow-sm disabled:opacity-70 transition-all">
              {submitting ? <Loader2 className="animate-spin mr-2" size={18} /> : <Save className="mr-2" size={18} />}
              Save Limit
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// ============================================================================
// COMPONENT 2: CREATE BATCH (multiple records sharing a database-generated ID)
// ============================================================================
interface BatchDraftRow {
  key: number;
  range_min: string;
  range_max: string;
  un_percent: string;
}

interface AddBatchPageProps {
  onCancel: () => void;
  onSave: (payload: HTWMaxValMeasureErrBatchPayload) => Promise<void>;
  submitting: boolean;
}

const AddMaxErrorBatchPage: React.FC<AddBatchPageProps> = ({
  onCancel,
  onSave,
  submitting,
}) => {
  const rowKeyRef = useRef(1);
  const [rows, setRows] = useState<BatchDraftRow[]>([
    { key: rowKeyRef.current++, range_min: '', range_max: '', un_percent: '' },
  ]);
  const [error, setError] = useState<string | null>(null);

  const handleRowChange = (
    key: number,
    field: 'range_min' | 'range_max' | 'un_percent',
    value: string,
  ) => {
    setRows(current =>
      current.map(row => row.key === key ? { ...row, [field]: value } : row)
    );
  };

  const handleAddRow = () => {
    const key = rowKeyRef.current++;
    setRows(current => [
      ...current,
      { key, range_min: '', range_max: '', un_percent: '' },
    ]);
  };

  const handleRemoveRow = (key: number) => {
    setRows(current => current.length > 1
      ? current.filter(row => row.key !== key)
      : current
    );
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    const records = rows.map(row => ({
      range_min: Number(row.range_min),
      range_max: Number(row.range_max),
      un_percent: Number(row.un_percent),
    }));

    if (records.some(record =>
      !Number.isFinite(record.range_min)
      || !Number.isFinite(record.range_max)
      || !Number.isFinite(record.un_percent)
    )) {
      setError('Enter valid numeric values for every row.');
      return;
    }
    if (records.some(record => record.range_min >= record.range_max)) {
      setError('Each range minimum must be less than its maximum.');
      return;
    }

    const sortedRanges = [...records].sort((a, b) => a.range_min - b.range_min);
    if (sortedRanges.some((record, index) =>
      index > 0 && record.range_min <= sortedRanges[index - 1].range_max
    )) {
      setError('Ranges in the same batch cannot overlap.');
      return;
    }

    try {
      await onSave({ records });
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Failed to create batch');
    }
  };

  return (
    <div className="max-w-5xl mx-auto animate-fadeIn mb-20">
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
            <Plus className="w-5 h-5 text-indigo-600 mr-2" />
            Create Max Error Batch
          </h3>
          <p className="mt-1 text-sm text-gray-500">
            One batch ID is generated automatically when the batch is saved. The new batch becomes active.
          </p>
        </div>

        {error && (
          <div className="mx-6 mt-4 px-4 py-3 bg-red-50 border border-red-100 text-red-700 rounded-lg text-sm flex items-center">
            <AlertCircle size={16} className="mr-2" /> {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <h4 className="font-semibold text-gray-800">Batch records</h4>
            <button
              type="button"
              onClick={handleAddRow}
              className="flex items-center px-3 py-2 text-sm font-medium text-indigo-700 bg-indigo-50 rounded-lg hover:bg-indigo-100"
            >
              <Plus size={15} className="mr-1" /> Add range row
            </button>
          </div>

          {rows.map((row, index) => (
            <div key={row.key} className="p-4 border border-gray-200 rounded-lg bg-gray-50/50">
              <div className="flex items-center justify-between mb-3">
                <span className="text-sm font-semibold text-gray-700">Record {index + 1}</span>
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleRemoveRow(row.key)}
                    className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded"
                    title="Remove row"
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Range Min</label>
                  <input
                    type="number"
                    value={row.range_min}
                    onChange={event => handleRowChange(row.key, 'range_min', event.target.value)}
                    required
                    step="0.0001"
                    className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Range Max</label>
                  <input
                    type="number"
                    value={row.range_max}
                    onChange={event => handleRowChange(row.key, 'range_max', event.target.value)}
                    required
                    step="0.0001"
                    className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Max Error (Un %)</label>
                  <input
                    type="number"
                    value={row.un_percent}
                    onChange={event => handleRowChange(row.key, 'un_percent', event.target.value)}
                    required
                    step="0.0001"
                    className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none font-mono"
                  />
                </div>
              </div>
            </div>
          ))}

          <div className="pt-4 flex items-center justify-end gap-3 border-t border-gray-100">
            <button
              type="button"
              onClick={onCancel}
              className="px-5 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center px-5 py-2.5 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-70"
            >
              {submitting
                ? <Loader2 size={17} className="mr-2 animate-spin" />
                : <Save size={17} className="mr-2" />}
              Save Batch
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// ============================================================================
// COMPONENT 3: EDIT MODAL (Popup Overlay)
// ============================================================================
interface EditModalProps {
  item: HTWMaxValMeasureErr;
  onCancel: () => void;
  onSave: (payload: HTWMaxValMeasureErrPayload) => Promise<void>;
  submitting: boolean;
}

const EditMaxErrorModal: React.FC<EditModalProps> = ({ item, onCancel, onSave, submitting }) => {
  const [formData, setFormData] = useState({
    range_min: item.range_min.toString(),
    range_max: item.range_max.toString(),
    un_percent: item.un_percent.toString()
  });
  const [error, setError] = useState<string | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value
    }));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    
    const min = parseFloat(formData.range_min);
    const max = parseFloat(formData.range_max);
    const un = parseFloat(formData.un_percent);

    if (isNaN(min) || isNaN(max) || isNaN(un)) {
      setError("Please enter valid numeric values.");
      return;
    }
    if (min >= max) {
      setError("Range Minimum must be less than Range Maximum.");
      return;
    }

    try {
      await onSave({
        range_min: min,
        range_max: max,
        un_percent: un
      });
    } catch (err: any) {
      setError(err.response?.data?.detail || "Failed to update");
    }
  };

  return (
    // Z-INDEX set high, although Portal moves it to body level
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[99999] p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl animate-fadeIn overflow-hidden">
        
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
          <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
            <ArrowRightLeft className="text-blue-500" size={20} />
            Edit Max Error Limit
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

        <form onSubmit={handleSubmit} className="p-6">
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-5">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Range Min <span className="text-red-500">*</span></label>
                <input
                  type="number"
                  name="range_min"
                  value={formData.range_min}
                  onChange={handleChange}
                  required
                  step="0.0001"
                  className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Range Max <span className="text-red-500">*</span></label>
                <input
                  type="number"
                  name="range_max"
                  value={formData.range_max}
                  onChange={handleChange}
                  required
                  step="0.0001"
                  className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Max Error (Un %)<span className="text-red-500">*</span></label>
              <div className="relative">
                <input
                  type="number"
                  name="un_percent"
                  value={formData.un_percent}
                  onChange={handleChange}
                  required
                  step="0.0001"
                  className="w-full pl-4 pr-10 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none font-mono"
                />
                <span className="absolute right-4 top-2.5 text-gray-400 font-bold">%</span>
              </div>
            </div>

          </div>

          <div className="mt-8 flex items-center justify-end gap-3 pt-6 border-t border-gray-100">
            <button type="button" onClick={onCancel} disabled={submitting} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors">
              Cancel
            </button>
            <button type="submit" disabled={submitting} className="flex items-center px-6 py-2 text-sm font-medium text-white bg-blue-500 rounded-lg hover:bg-blue-600 shadow-sm disabled:opacity-70 transition-all">
              {submitting ? <Loader2 size={18} className="mr-2 animate-spin" /> : <Save size={18} className="mr-2" />}
              Update Limit
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
