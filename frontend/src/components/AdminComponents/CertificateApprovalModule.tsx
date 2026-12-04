import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { 
  Award, Eye, CheckCircle, Send, Loader2, X, FileText, Search, ArrowLeft, 
  Download, RotateCcw, ChevronRight, Package, ChevronDown, ChevronUp, Printer,
  ChevronLeft
} from 'lucide-react';
import toast from 'react-hot-toast';
import { api, ENDPOINTS } from '../../api/config';
import { CustomerCertificatePrintView } from '../CustomerCertificatePrintView';

// --- Types ---

interface Certificate {
  certificate_id: number;
  job_id: number;
  inward_id: number | null;
  inward_eqp_id: number | null;
  certificate_no: string;
  date_of_calibration: string;
  ulr_no: string | null;
  field_of_parameter: string | null;
  recommended_cal_due_date: string | null;
  authorised_signatory: string | null;
  status: string;
  created_at: string | null;
  srf_no?: string | null;
  nepl_id?: string | null;
  material_description?: string | null;
}

interface SrfGroupEquipment {
  inward_eqp_id: number;
  nepl_id: string;
  material_description: string;
  make?: string;
  model?: string;
  serial_no?: string;
  job_id: number;
  job_status: string;
  calibration_date: string | null;
  certificate: Certificate | null;
  // Dispatch batch that owns this equipment. The backend already sends these
  // (see _build_dispatch_meta_map in certificate_service.py). Read-only here:
  // this view never changes which batch an item belongs to.
  dispatch_id?: number | null;
  batch_no?: number | null;
  dispatched_to_customer_id?: number | null;
  dispatched_to_label?: string | null;
}

interface SrfGroup {
  inward_id: number;
  srf_no: string;
  customer_details?: string;
  customer_dc_no?: string;
  customer_dc_date?: string;
  total_equipment_count?: number;
  equipments: SrfGroupEquipment[];
  filteredCerts: Certificate[]; // Added for rendering mapping
}

const SECTION_KEYS = {
  PENDING: 'CREATED',
  READY: 'APPROVED',
  ISSUED: 'ISSUED',
} as const;

type SectionKey = (typeof SECTION_KEYS)[keyof typeof SECTION_KEYS];

const SECTION_LABELS: Record<SectionKey, string> = {
  [SECTION_KEYS.PENDING]: 'Pending Approval',
  [SECTION_KEYS.READY]: 'Ready to Issue',
  [SECTION_KEYS.ISSUED]: 'Issued',
};

const SECTION_COLORS: Record<SectionKey, string> = {
  [SECTION_KEYS.PENDING]: 'text-blue-600 border-blue-500',
  [SECTION_KEYS.READY]: 'text-emerald-600 border-emerald-500',
  [SECTION_KEYS.ISSUED]: 'text-green-600 border-green-500',
};


// ---------------------------------------------------------------------------
// Drill-down helpers (additive, pure)
//
// These only re-shape the payload the endpoint ALREADY returns. Every equipment
// row carries dispatch_id / batch_no / dispatched_to_label, so grouping by batch
// needs no new request, no new endpoint and no change to filtering, pagination
// or the approval actions below.
// ---------------------------------------------------------------------------

/** One certificate, with the equipment row and SRF it came from. */
interface DrillRow {
  eq: SrfGroupEquipment;
  cert: Certificate;
  srf_no: string;
}

interface NeplBucket {
  key: string;
  base: string;
  rows: DrillRow[];
}

/**
 * A group on page 1. The batch grouping produces one bucket per dispatch batch,
 * the SRF grouping one per SRF; pages 1 and 2 are the same components for both.
 */
interface DrillBucket {
  key: string;
  /** Heading, e.g. "SRF No: NEPL26015" or "Amazon - Bangalore \u2022 Batch 1". */
  label: string;
  /** Normalised key the page-1 search also matches (srf_no / "Batch 2" / "Not batched"). */
  token: string;
  hint: string;
  srfs: string[];
  nepls: NeplBucket[];
  certs: Certificate[];
}

/** "26001-2" -> "26001". An id with no numeric suffix is its own family. */
const neplBase = (nepl?: string | null): string => {
  const v = (nepl || '').trim();
  if (!v) return '(no NEPL id)';
  const m = v.match(/^(.*)-\d+$/);
  return m && m[1] ? m[1] : v;
};

/** Sort records inside a group: NEPL family first, then the -N suffix. */
const compareDrillRows = (a: DrillRow, b: DrillRow): number => {
  const byBase = neplBase(a.eq.nepl_id).localeCompare(neplBase(b.eq.nepl_id), undefined, { numeric: true });
  if (byBase !== 0) return byBase;
  return (a.eq.nepl_id || '').localeCompare(b.eq.nepl_id || '', undefined, { numeric: true });
};

/** Batch: batched first (by customer, then batch no), "not batched" last. */
const compareBatchBuckets = (a: DrillBucket, b: DrillBucket): number => {
  const aBatched = !a.key.startsWith('own:');
  const bBatched = !b.key.startsWith('own:');
  if (aBatched !== bBatched) return aBatched ? -1 : 1;
  const byLabel = a.label.localeCompare(b.label, undefined, { numeric: true });
  if (byLabel !== 0) return byLabel;
  return a.key.localeCompare(b.key);
};

/** SRF: plain numeric-aware order on the SRF number. */
const compareSrfBuckets = (a: DrillBucket, b: DrillBucket): number =>
  a.label.localeCompare(b.label, undefined, { numeric: true });

/** Collect the rows of a group of equipment rows, skipping those with no certificate. */
const toDrillRows = (g: SrfGroup, srf: string): DrillRow[] => {
  const out: DrillRow[] = [];
  for (const eq of g.equipments || []) {
    const cert = eq.certificate;
    if (!cert) continue; // same rule the flat view uses: a row exists once a certificate does
    out.push({ eq, cert, srf_no: srf });
  }
  return out;
};

/** Fold rows into buckets, then into NEPL families inside each bucket. */
const foldIntoBuckets = (
  rows: DrillRow[],
  bucketOf: (row: DrillRow) => { key: string; label: string; token: string; hint: string },
  sorter: (a: DrillBucket, b: DrillBucket) => number
): DrillBucket[] => {
  const buckets = new Map<string, DrillBucket>();
  const families = new Map<string, Map<string, NeplBucket>>();

  for (const row of rows) {
    const id = bucketOf(row);
    let bucket = buckets.get(id.key);
    if (!bucket) {
      bucket = { key: id.key, label: id.label, token: id.token, hint: id.hint, srfs: [], nepls: [], certs: [] };
      buckets.set(id.key, bucket);
      families.set(id.key, new Map());
    }
    if (!bucket.srfs.includes(row.srf_no)) bucket.srfs.push(row.srf_no);
    bucket.certs.push(row.cert);

    const base = neplBase(row.eq.nepl_id);
    const perBucket = families.get(id.key) as Map<string, NeplBucket>;
    let family = perBucket.get(base);
    if (!family) {
      family = { key: `${id.key}::${base}`, base, rows: [] };
      perBucket.set(base, family);
    }
    family.rows.push(row);
  }

  const out: DrillBucket[] = [];
  buckets.forEach((bucket, key) => {
    const perBucket = families.get(key) as Map<string, NeplBucket>;
    bucket.nepls = Array.from(perBucket.values()).sort((a, b) =>
      a.base.localeCompare(b.base, undefined, { numeric: true })
    );
    out.push(bucket);
  });
  return out.sort(sorter);
};

/**
 * Batch grouping. Equipment that is calibrated but not yet in a dispatch batch
 * is grouped under the inward's own customer, so a certificate can never
 * disappear from this screen just because nobody has batched the tool yet.
 */
const groupByBatch = (groups: SrfGroup[]): DrillBucket[] => {
  const rows: DrillRow[] = [];
  const ownCustomer = new Map<string, string>(); // srf -> inward's customer
  for (const g of groups) {
    const srf = g.srf_no || `Inward #${g.inward_id}`;
    ownCustomer.set(srf, (g.customer_details || '').trim() || 'Unknown customer');
    rows.push(...toDrillRows(g, srf));
  }

  return foldIntoBuckets(
    rows,
    (row) => {
      const batched = row.eq.dispatch_id !== null && row.eq.dispatch_id !== undefined;
      const own = ownCustomer.get(row.srf_no) || 'Unknown customer';
      const dest = (row.eq.dispatched_to_label || '').trim() || own;
      if (!batched) {
        return {
          key: `own:${own.toLowerCase()}`,
          label: `${own} \u2022 Not in a batch yet`,
          token: 'Not batched',
          hint: 'Calibrated and awaiting a dispatch batch \u2014 still needs approval here',
        };
      }
      const no = row.eq.batch_no ?? '?';
      return {
        key: `d:${row.eq.dispatch_id}`,
        label: `${dest} \u2022 Batch ${no}`,
        token: `Batch ${no}`,
        hint: `Batch ${no} dispatched to ${dest}`,
      };
    },
    compareBatchBuckets
  );
};

/**
 * SRF grouping: one bucket per SRF, exactly the set the flat view shows, just
 * reached through a list page instead of an accordion.
 */
const groupBySrf = (groups: SrfGroup[]): DrillBucket[] => {
  const rows: DrillRow[] = [];
  const customerOf = new Map<string, string>();
  for (const g of groups) {
    const srf = g.srf_no || `Inward #${g.inward_id}`;
    customerOf.set(srf, (g.customer_details || '').trim() || 'Unknown customer');
    rows.push(...toDrillRows(g, srf));
  }

  return foldIntoBuckets(
    rows,
    (row) => {
      const customer = customerOf.get(row.srf_no) || 'Unknown customer';
      return {
        key: `srf:${row.srf_no}`,
        label: `SRF No: ${row.srf_no}`,
        token: row.srf_no,
        hint: customer,
      };
    },
    compareSrfBuckets
  );
};

// --- Skeleton ---

const CertificateListSkeleton = () => (
  <div className="space-y-4">
    {[1, 2, 3, 4, 5].map((i) => (
      <div key={i} className="flex items-center justify-between p-5 bg-white border border-gray-200 rounded-xl animate-pulse">
        <div className="flex items-start gap-4 w-full">
          <div className="mt-1 h-10 w-10 bg-gray-200 rounded-full flex-shrink-0" />
          <div className="w-full">
            <div className="flex items-center gap-3 mb-2">
              <div className="h-6 w-40 bg-gray-300 rounded" />
              <div className="h-5 w-24 bg-gray-200 rounded-full" />
            </div>
            <div className="h-4 w-56 bg-gray-200 rounded" />
          </div>
        </div>
      </div>
    ))}
  </div>
);

// --- Main Component ---

export const CertificateApprovalModule: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();

  // Navigation / View State
  const [activeTab, setActiveTab] = useState<SectionKey>(() => {
    const s = searchParams.get('section');
    if (s === 'ready' || s === 'issued') return s === 'ready' ? SECTION_KEYS.READY : SECTION_KEYS.ISSUED;
    return SECTION_KEYS.PENDING;
  });

  // Smooth Server-Side Pagination & Search State
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [currentPage, setCurrentPage] = useState(1); 
  const [limit, setLimit] = useState(100);
  const [totalCount, setTotalCount] = useState(0); // Store server's total count

  const [isLoading, setIsLoading] = useState(true);
  const [isFetchingData, setIsFetchingData] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Data State
  const [displayedGroups, setDisplayedGroups] = useState<SrfGroup[]>([]);
  const [expandedSrfs, setExpandedSrfs] = useState<Set<string>>(new Set());

  // Drill-down navigation (additive). Both groupings browse through the same two
  // pages - a list, then one group's records - instead of expanding in place.
  // 'srf' is the default, so the screen opens on the SRF list. 'legacy' is not
  // offered in the UI; it only keeps the original accordion markup compiled and
  // reachable if it is ever wanted back.
  const [groupBy, setGroupBy] = useState<'srf' | 'batch' | 'legacy'>('srf');
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [listSearch, setListSearch] = useState('');
  const [listPage, setListPage] = useState(1);
  const [listPageSize, setListPageSize] = useState(10);
  const [recordSearch, setRecordSearch] = useState('');
  const [recordNepl, setRecordNepl] = useState<string>('all');
  const [recordPage, setRecordPage] = useState(1);
  const [recordPageSize, setRecordPageSize] = useState(10);

  // Modals & Action State
  const [showApproveModal, setShowApproveModal] = useState(false);
  const [showReworkModal, setShowReworkModal] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [downloadCertData, setDownloadCertData] = useState<{ id: number; no: string | null } | null>(null);
  const [includeLetterhead, setIncludeLetterhead] = useState(true);
  
  const [selectedCertificate, setSelectedCertificate] = useState<Certificate | null>(null);
  const [authorisedSignatory, setAuthorisedSignatory] = useState('');
  const [reworkComment, setReworkComment] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [previewData, setPreviewData] = useState<any>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Bulk Actions
  const [selectedForBulkDownload, setSelectedForBulkDownload] = useState<Set<number>>(new Set());
  const [bulkDownloading, setBulkDownloading] = useState(false);
  const [showBulkDownloadModal, setShowBulkDownloadModal] = useState(false);
  const [bulkIncludeLetterhead, setBulkIncludeLetterhead] = useState(true);
  const [selectedForApproval, setSelectedForApproval] = useState<Set<number>>(new Set());
  const [showApproveAllModal, setShowApproveAllModal] = useState(false);
  const [approveAllCerts, setApproveAllCerts] = useState<Certificate[]>([]);

  // 1. Debounce Search to prevent freezing the UI or spamming the server
  useEffect(() => {
    const timer = setTimeout(() => {
      if (debouncedSearch !== searchTerm) {
        setDebouncedSearch(searchTerm);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [searchTerm, debouncedSearch]);

  // Reset page to 1 when any filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, debouncedSearch, startDate, endDate, limit]);

  // Switching tab or changing the global filters changes the whole record set,
  // so drop back to the list page; a stale detail page would show the wrong rows.
  useEffect(() => {
    setSelectedGroupKey(null);
    setListPage(1);
    setRecordPage(1);
    setRecordSearch('');
    setRecordNepl('all');
  }, [activeTab, debouncedSearch, startDate, endDate, limit]);
  useEffect(() => { setListPage(1); }, [listSearch, listPageSize]);
  useEffect(() => { setRecordPage(1); }, [recordSearch, recordNepl, recordPageSize]);

  // 2. High-Speed Server-Side Fetch Function
  const fetchData = useCallback(async () => {
    try {
      setIsFetchingData(true);
      setError(null);
      
      const params: any = { 
        skip: (currentPage - 1) * limit,
        limit: limit,
        status: activeTab, // Server directly handles tab filtering
      };

      if (debouncedSearch) params.search = debouncedSearch;
      if (startDate) params.start_date = startDate;
      if (endDate) params.end_date = endDate;

      const res = await api.get<any>(ENDPOINTS.CERTIFICATES.SRF_GROUPS, { params });
      
      // Ensure smooth mapping to match UI requirements
      const rawData = res.data?.items ? res.data.items : (Array.isArray(res.data) ? res.data : []);
      const totalRecords = res.data?.total_count || 0;

      // Map out certificates for easy UI access (Backend already did the strict filtering)
      const mappedGroups = rawData.map((group: any) => ({
        ...group,
        filteredCerts: (group.equipments || [])
          .map((eq: any) => eq.certificate)
          .filter((c: any) => c !== null)
      }));
      
      setDisplayedGroups(mappedGroups);
      setTotalCount(totalRecords);
      setExpandedSrfs(new Set(mappedGroups.map((g: any) => g.srf_no)));
    } catch (err: any) {
      console.error("Failed to fetch data:", err);
      setError(err.response?.data?.detail || "Failed to load records.");
    } finally {
      setIsFetchingData(false);
      setIsLoading(false);
    }
  }, [currentPage, limit, activeTab, debouncedSearch, startDate, endDate]);

  // Fetch data cleanly whenever dependencies change
  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const hasActiveFilters = !!searchTerm || !!startDate || !!endDate;
  
  // Calculate ACCURATE pagination states
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  const startRecord = totalCount === 0 ? 0 : ((currentPage - 1) * limit) + 1;
  const endRecord = Math.min(currentPage * limit, totalCount);

  const formatDate = (d?: string | null) => {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  const resetFilters = () => {
    setSearchTerm('');
    setStartDate('');
    setEndDate('');
  };

  const toggleSrf = (key: string) => {
    setExpandedSrfs((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  // --- Actions ---

  const handleOpenApprove = (cert: Certificate) => {
    setSelectedCertificate(cert);
    setAuthorisedSignatory(cert.authorised_signatory || 'Ramesh Ramakrishna');
    setShowApproveModal(true);
  };

  const handleOpenRework = (cert: Certificate) => {
    setSelectedCertificate(cert);
    setReworkComment('');
    setShowReworkModal(true);
  };

  const handleApprove = async () => {
    if (!selectedCertificate || !authorisedSignatory.trim()) { toast.error('Enter Authorised Signatory name.'); return; }
    setIsSubmitting(true);
    try {
      await api.post(ENDPOINTS.CERTIFICATES.APPROVE(selectedCertificate.certificate_id), { authorised_signatory: authorisedSignatory.trim() });
      setShowApproveModal(false); setSelectedCertificate(null); setAuthorisedSignatory('');
      toast.success("Certificate Approved");
      fetchData();
    } catch (err: any) { toast.error(err.response?.data?.detail || 'Failed to approve.'); } finally { setIsSubmitting(false); }
  };

  const handleRework = async () => {
    if (!selectedCertificate || !reworkComment.trim()) { toast.error('Enter a rework comment.'); return; }
    setIsSubmitting(true);
    try {
      await api.post(ENDPOINTS.CERTIFICATES.REWORK(selectedCertificate.certificate_id), { rework_comment: reworkComment.trim() });
      setShowReworkModal(false); setSelectedCertificate(null); setReworkComment('');
      toast.success("Sent for Rework");
      fetchData();
    } catch (err: any) { toast.error(err.response?.data?.detail || 'Failed to send for rework.'); } finally { setIsSubmitting(false); }
  };

  const handleIssue = async (cert: Certificate) => {
    if (!confirm('Issue this certificate? It will become visible in Customer Portal.')) return;
    setIsSubmitting(true);
    try {
      await api.post(ENDPOINTS.CERTIFICATES.ISSUE(cert.certificate_id));
      toast.success("Certificate Issued");
      fetchData();
    } catch (err: any) { toast.error(err.response?.data?.detail || 'Failed to issue.'); } finally { setIsSubmitting(false); }
  };

  const handleApproveSelectedForSrf = (certs: Certificate[]) => {
    const toApprove = certs.filter((c) => selectedForApproval.has(c.certificate_id));
    if (toApprove.length === 0) return;
    setApproveAllCerts(toApprove);
    setAuthorisedSignatory(toApprove[0]?.authorised_signatory || 'Ramesh Ramakrishna');
    setShowApproveAllModal(true);
  };

  const handleApproveAllForSrf = (certs: Certificate[]) => {
    setApproveAllCerts(certs);
    setAuthorisedSignatory(certs[0]?.authorised_signatory || 'Ramesh Ramakrishna');
    setShowApproveAllModal(true);
  };

  const handleConfirmApproveAll = async () => {
    if (!authorisedSignatory.trim() || approveAllCerts.length === 0) return;
    setIsSubmitting(true);
    try {
      for (const cert of approveAllCerts) {
        await api.post(ENDPOINTS.CERTIFICATES.APPROVE(cert.certificate_id), { authorised_signatory: authorisedSignatory.trim() });
      }
      setShowApproveAllModal(false); setApproveAllCerts([]); setAuthorisedSignatory('');
      toast.success("Certificates Approved");
      fetchData();
    } catch (err: any) { toast.error(err.response?.data?.detail || 'Failed to approve.'); } finally { setIsSubmitting(false); }
  };

  const handleIssueAllForSrf = async (certs: Certificate[]) => {
    if (certs.length === 0) return;
    if (!confirm(`Issue all ${certs.length} certificate(s) in this SRF?`)) return;
    setIsSubmitting(true);
    try {
      for (const cert of certs) {
        await api.post(ENDPOINTS.CERTIFICATES.ISSUE(cert.certificate_id));
      }
      toast.success("Certificates Issued");
      fetchData();
    } catch (err: any) { toast.error(err.response?.data?.detail || 'Failed to issue.'); } finally { setIsSubmitting(false); }
  };

  const toggleApprovalSelection = (certId: number) => {
    setSelectedForApproval((prev) => { const next = new Set(prev); if (next.has(certId)) next.delete(certId); else next.add(certId); return next; });
  };
  const toggleSrfApprovalSelection = (certs: Certificate[]) => {
    const ids = certs.map((c) => c.certificate_id);
    const allSelected = ids.every((id) => selectedForApproval.has(id));
    setSelectedForApproval((prev) => { const next = new Set(prev); if (allSelected) ids.forEach((id) => next.delete(id)); else ids.forEach((id) => next.add(id)); return next; });
  };

  const isBulkDownloadTab = activeTab === SECTION_KEYS.READY || activeTab === SECTION_KEYS.ISSUED;
  // Select all based ONLY on currently paginated (visible) rows
  const bulkCertIds = displayedGroups.flatMap((g) => g.filteredCerts.map((c) => c.certificate_id));

  const toggleBulkSelection = (certId: number) => {
    setSelectedForBulkDownload((prev) => { const next = new Set(prev); if (next.has(certId)) next.delete(certId); else next.add(certId); return next; });
  };
  const toggleSrfSelection = (certs: Certificate[]) => {
    const ids = certs.map((c) => c.certificate_id);
    const allSelected = ids.every((id) => selectedForBulkDownload.has(id));
    setSelectedForBulkDownload((prev) => { const next = new Set(prev); if (allSelected) ids.forEach((id) => next.delete(id)); else ids.forEach((id) => next.add(id)); return next; });
  };
  const toggleBulkSelectAll = () => {
    if (bulkCertIds.length === 0) return;
    const allSelected = bulkCertIds.every((id) => selectedForBulkDownload.has(id));
    if (allSelected) setSelectedForBulkDownload(new Set()); else setSelectedForBulkDownload(new Set(bulkCertIds));
  };

  const handleInitiateDownload = (cert: Certificate) => {
    setDownloadCertData({ id: cert.certificate_id, no: cert.certificate_no });
    setIncludeLetterhead(true); setShowDownloadModal(true);
  };
  const handleConfirmDownload = async () => {
    if (!downloadCertData) return;
    const noHeaderFooter = !includeLetterhead;
    try {
      const url = `${ENDPOINTS.CERTIFICATES.DOWNLOAD_PDF(downloadCertData.id)}${noHeaderFooter ? '?no_header_footer=true' : ''}`;
      const res = await api.get(url, { responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const filename = res.headers?.['content-disposition']?.match(/filename="?([^";\n]+)"?/)?.[1] || `certificate_${downloadCertData.no || downloadCertData.id}.pdf`.replace(/\//g, '-');
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = filename; link.click(); URL.revokeObjectURL(link.href);
      setShowDownloadModal(false); setDownloadCertData(null);
    } catch (err: any) { toast.error(err.response?.data?.detail || 'Failed to download PDF.'); }
  };

  const handleBulkDownloadClick = () => {
    if (selectedForBulkDownload.size === 0) return;
    setBulkIncludeLetterhead(includeLetterhead); setShowBulkDownloadModal(true);
  };
  const handleConfirmBulkDownload = async () => {
    setBulkDownloading(true);
    try {
      const res = await api.post(ENDPOINTS.CERTIFICATES.DOWNLOAD_BULK_PDF, { certificate_ids: Array.from(selectedForBulkDownload), no_header_footer: !bulkIncludeLetterhead }, { responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'application/zip' });
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'certificates.zip'; link.click(); URL.revokeObjectURL(link.href);
      setShowBulkDownloadModal(false);
      toast.success(`Downloaded ${selectedForBulkDownload.size} certificates.`);
    } catch (err: any) { toast.error(err.response?.data instanceof Blob ? 'Bulk download failed.' : err.response?.data?.detail || 'Bulk download failed.'); } finally { setBulkDownloading(false); }
  };

  const handleOpenPreview = async (cert: Certificate) => {
    setSelectedCertificate(cert); setShowPreviewModal(true); setPreviewLoading(true); setPreviewData(null);
    try {
      const res = await api.get(ENDPOINTS.CERTIFICATES.PREVIEW(cert.certificate_id));
      setPreviewData(res.data);
    } catch (err) { } finally { setPreviewLoading(false); }
  };

  const handleBackToDashboard = () => { setSearchParams({ section: 'dashboard' }); };

  const renderCertificateCard = (
    cert: Certificate,
    type: 'approve' | 'issue' | 'issued',
    bulk?: { selected: boolean; onToggle: () => void }
  ) => (
    <div
      key={cert.certificate_id}
      className="w-full min-w-0 p-4 sm:p-5 bg-white hover:bg-blue-50 border border-gray-200 rounded-xl transition-all duration-200 group shadow-sm"
    >
      <div className="flex items-start gap-3 min-w-0">
        {bulk && (
          <div className="flex-shrink-0 pt-1" onClick={(e) => e.stopPropagation()}>
            <label className="flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={bulk.selected}
                onChange={bulk.onToggle}
                className="w-4 h-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500"
              />
            </label>
          </div>
        )}

        <div className="flex items-start gap-3 flex-1 min-w-0">
          <div className="mt-1 flex-shrink-0">
            <div className="p-2 rounded-full bg-blue-100 text-blue-600">
              <FileText size={20} />
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2 flex-wrap">
              <p className="font-semibold text-base sm:text-lg text-gray-800 break-words">
                {cert.certificate_no || `CERT-${cert.certificate_id}`}
              </p>

              {cert.srf_no && (
                <span className="max-w-full text-xs sm:text-sm text-gray-500 font-mono bg-gray-100 px-2 py-0.5 rounded border border-gray-200 break-all">
                  SRF: {cert.srf_no}
                </span>
              )}
            </div>

            <p className="text-sm text-gray-600 mt-1 break-words leading-relaxed">
              {cert.material_description && (
                <span className="block text-gray-700 font-medium break-words">
                  {cert.nepl_id} - {cert.material_description}
                </span>
              )}
              <span className="break-words">Job #{cert.job_id} • Cal: {formatDate(cert.date_of_calibration)}</span>
              {cert.ulr_no && (
                <>
                  {' • '}
                  ULR:{' '}
                  <span className="font-mono text-indigo-700 break-all">
                    {cert.ulr_no}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 sm:justify-end">
        <button
          onClick={() => handleOpenPreview(cert)}
          className="p-2 text-gray-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
          title="Preview"
        >
          <Eye className="h-4 w-4" />
        </button>

        <button
          onClick={() => handleInitiateDownload(cert)}
          className="p-2 text-gray-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
          title="Download PDF"
        >
          <Download className="h-4 w-4" />
        </button>

        {type === 'approve' && (
          <>
            <button
              onClick={() => handleOpenRework(cert)}
              disabled={isSubmitting}
              className="inline-flex w-full sm:w-auto items-center justify-center gap-2 px-4 py-2 bg-amber-100 text-amber-800 border border-amber-200 text-sm font-medium rounded-lg hover:bg-amber-200 disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4" />
              Rework
            </button>

            <button
              onClick={() => handleOpenApprove(cert)}
              disabled={isSubmitting}
              className="inline-flex w-full sm:w-auto items-center justify-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 shadow-sm"
            >
              {isSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle className="h-4 w-4" />
              )}
              Approve
            </button>
          </>
        )}

        {type === 'issue' && (
          <button
            onClick={() => handleIssue(cert)}
            disabled={isSubmitting}
            className="inline-flex w-full sm:w-auto items-center justify-center gap-2 px-4 py-2 bg-emerald-600 text-white text-sm font-medium rounded-lg hover:bg-emerald-700 disabled:opacity-50 shadow-sm"
          >
            {isSubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            Issue
          </button>
        )}

        {type === 'issued' && (
          <ChevronRight className="h-5 w-5 text-gray-400 group-hover:text-blue-600 transition-colors" />
        )}
      </div>
    </div>
  );


  // --- Drill-down (Batch and SRF share these two pages) -------------------
  // Everything below is derived from `displayedGroups`; fetching, filtering and
  // every approval handler are untouched.
  const drillBuckets = useMemo(
    () => (groupBy === 'srf' ? groupBySrf(displayedGroups) : groupByBatch(displayedGroups)),
    [groupBy, displayedGroups]
  );

  const filteredBuckets = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    if (!q) return drillBuckets;
    return drillBuckets.filter(
      (b) =>
        b.label.toLowerCase().includes(q) ||
        b.token.toLowerCase().includes(q) ||
        b.hint.toLowerCase().includes(q) ||
        b.srfs.some((s) => s.toLowerCase().includes(q)) ||
        b.nepls.some((n) => n.base.toLowerCase().includes(q)) ||
        b.certs.some((c) => (c.certificate_no || '').toLowerCase().includes(q))
    );
  }, [drillBuckets, listSearch]);

  const listPageCount = Math.max(1, Math.ceil(filteredBuckets.length / listPageSize));
  const safeListPage = Math.min(listPage, listPageCount);
  const pagedBuckets = filteredBuckets.slice(
    (safeListPage - 1) * listPageSize,
    safeListPage * listPageSize
  );

  const activeBucket = selectedGroupKey
    ? drillBuckets.find((b) => b.key === selectedGroupKey) || null
    : null;

  const bucketRecords = useMemo(() => {
    if (!activeBucket) return [] as DrillRow[];
    const q = recordSearch.trim().toLowerCase();
    return activeBucket.nepls
      .filter((n) => recordNepl === 'all' || n.base === recordNepl)
      .reduce<DrillRow[]>((acc, n) => acc.concat(n.rows), [])
      .filter((r) => {
        if (!q) return true;
        return (
          (r.eq.nepl_id || '').toLowerCase().includes(q) ||
          (r.cert.certificate_no || '').toLowerCase().includes(q) ||
          (r.cert.ulr_no || '').toLowerCase().includes(q) ||
          (r.eq.material_description || '').toLowerCase().includes(q)
        );
      })
      .sort(compareDrillRows);
  }, [activeBucket, recordSearch, recordNepl]);

  const recordPageCount = Math.max(1, Math.ceil(bucketRecords.length / recordPageSize));
  const safeRecordPage = Math.min(recordPage, recordPageCount);
  const pagedRecords = bucketRecords.slice(
    (safeRecordPage - 1) * recordPageSize,
    safeRecordPage * recordPageSize
  );

  const openGroup = (key: string) => {
    setSelectedGroupKey(key);
    setRecordPage(1);
    setRecordSearch('');
    setRecordNepl('all');
  };
  const backToList = () => {
    setSelectedGroupKey(null);
    setRecordPage(1);
    setRecordSearch('');
    setRecordNepl('all');
  };

  /** Select / deselect a set of certificates (group-level or page-level). */
  const toggleScopeSelection = (certs: Certificate[], target: 'approval' | 'bulk') => {
    const ids = certs.map((c) => c.certificate_id);
    if (ids.length === 0) return;
    const current = target === 'approval' ? selectedForApproval : selectedForBulkDownload;
    const apply = target === 'approval' ? setSelectedForApproval : setSelectedForBulkDownload;
    const allSelected = ids.every((id) => current.has(id));
    apply((prev) => {
      const next = new Set(prev);
      if (allSelected) ids.forEach((id) => next.delete(id));
      else ids.forEach((id) => next.add(id));
      return next;
    });
  };

  /** Shared pager for both pages. */
  const DrillPager: React.FC<{
    page: number; pageCount: number; total: number; pageSize: number;
    noun: string; onPage: (p: number) => void; onPageSize: (n: number) => void;
  }> = ({ page, pageCount, total, pageSize, noun, onPage, onPageSize }) => (
    <div className="flex flex-col items-stretch justify-between gap-3 border-t border-gray-200 bg-gray-50 px-4 py-3 sm:flex-row sm:items-center">
      <div className="flex items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-gray-500">Per page</span>
        <select
          value={pageSize}
          onChange={(e) => onPageSize(Number(e.target.value))}
          className="cursor-pointer rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm font-bold text-gray-700 shadow-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500"
        >
          {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <span className="text-sm text-gray-600">
          {total} {noun}{total !== 1 ? 's' : ''}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={page <= 1 || isFetchingData}
          onClick={() => onPage(Math.max(1, page - 1))}
          className="flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-bold text-gray-600 transition-colors hover:text-indigo-600 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft size={16} /> Prev
        </button>
        <span className="min-w-[92px] text-center text-sm font-bold text-gray-700">
          Page {page} <span className="font-medium text-gray-400">of {pageCount}</span>
        </span>
        <button
          type="button"
          disabled={page >= pageCount || isFetchingData}
          onClick={() => onPage(Math.min(pageCount, page + 1))}
          className="flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-bold text-gray-600 transition-colors hover:text-indigo-600 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Next <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );

  /** The action buttons for one record - the same handlers the flat view uses. */
  const renderRowActions = (cert: Certificate, actionType: 'approve' | 'issue' | 'issued') => (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <button
        onClick={() => handleOpenPreview(cert)}
        className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-blue-50 hover:text-blue-600"
        title="Preview"
      >
        <Eye className="h-4 w-4" />
      </button>
      <button
        onClick={() => handleInitiateDownload(cert)}
        className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-emerald-50 hover:text-emerald-600"
        title="Download PDF"
      >
        <Download className="h-4 w-4" />
      </button>
      {actionType === 'approve' && (
        <>
          <button
            onClick={() => handleOpenRework(cert)}
            disabled={isSubmitting}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-200 bg-amber-100 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-200 disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Rework
          </button>
          <button
            onClick={() => handleOpenApprove(cert)}
            disabled={isSubmitting}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
          >
            <CheckCircle className="h-3.5 w-3.5" /> Approve
          </button>
        </>
      )}
      {actionType === 'issue' && (
        <button
          onClick={() => handleIssue(cert)}
          disabled={isSubmitting}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" /> Issue
        </button>
      )}
      {actionType === 'issued' && (
        <span className="px-2 text-xs font-bold uppercase tracking-wider text-green-600">Issued</span>
      )}
    </div>
  );

  const isSrfMode = groupBy === 'srf';
  const listNoun = isSrfMode ? 'SRF' : 'batch';
  const listTitle = isSrfMode ? 'SRF List' : 'Batch List';

  // PAGE 1 - the list
  const renderListPage = () => (
    <div className="overflow-hidden rounded-xl border border-gray-200 shadow-sm">
      <div className="flex flex-col gap-3 border-b border-gray-200 bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-bold text-gray-900">{listTitle}</h3>
          <p className="text-sm text-gray-500">
            Select {isSrfMode ? 'an SRF' : 'a batch'} to open its certificates under {SECTION_LABELS[activeTab]}.
          </p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={listSearch}
            onChange={(e) => setListSearch(e.target.value)}
            placeholder={isSrfMode ? 'Search SRF, customer, NEPL...' : 'Search batch, customer, SRF, NEPL...'}
            className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-10 pr-3 text-sm shadow-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {filteredBuckets.length === 0 ? (
        <div className="py-20 text-center text-gray-500">
          <Package className="mx-auto mb-4 h-14 w-14 text-gray-300" />
          <h3 className="text-lg font-bold text-gray-800">No {isSrfMode ? 'SRFs' : 'Batches'} Found</h3>
          <p className="mt-1 text-sm">Nothing matches your search under {SECTION_LABELS[activeTab]}.</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-gray-50 text-xs font-bold uppercase tracking-wider text-gray-500">
              <tr>
                {isSrfMode ? (
                  <>
                    <th className="px-4 py-3">SRF No</th>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3 text-center">Certificates</th>
                    <th className="px-4 py-3">NEPL IDs</th>
                    <th className="px-4 py-3 text-right">Open</th>
                  </>
                ) : (
                  <>
                    <th className="px-4 py-3">Batch</th>
                    <th className="px-4 py-3">Dispatched to</th>
                    <th className="px-4 py-3 text-center">Certificates</th>
                    <th className="px-4 py-3">NEPL IDs</th>
                    <th className="px-4 py-3">SRFs</th>
                    <th className="px-4 py-3 text-right">Open</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 bg-white">
              {pagedBuckets.map((b) => (
                <tr
                  key={b.key}
                  onClick={() => openGroup(b.key)}
                  className="cursor-pointer transition-colors hover:bg-blue-50"
                >
                  <td className="px-4 py-3">
                    {isSrfMode ? (
                      <div className="flex items-center gap-2">
                        <span className="rounded-md bg-indigo-100 p-1.5 text-indigo-600"><Package className="h-4 w-4" /></span>
                        <span className="font-bold text-gray-900">{b.token}</span>
                      </div>
                    ) : (
                      <span className={`rounded-md px-2 py-1 text-xs font-bold ${b.key.startsWith('d:') ? 'bg-indigo-100 text-indigo-700' : 'bg-amber-100 text-amber-700'}`}>
                        {b.token}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-medium text-gray-800">
                    {isSrfMode ? b.hint : b.label.split(' \u2022 ')[0]}
                  </td>
                  <td className="px-4 py-3 text-center font-bold text-gray-900">{b.certs.length}</td>
                  <td className="max-w-[220px] px-4 py-3 text-gray-600">
                    <span className="break-words">
                      {b.nepls.slice(0, 3).map((n) => n.base).join(', ')}
                      {b.nepls.length > 3 && ` +${b.nepls.length - 3} more`}
                    </span>
                  </td>
                  {!isSrfMode && (
                    <td className="max-w-[180px] px-4 py-3 text-gray-600">
                      <span className="break-words">{b.srfs.join(', ')}</span>
                    </td>
                  )}
                  <td className="px-4 py-3 text-right">
                    <span className="inline-flex items-center gap-1 font-bold text-indigo-600">
                      View <ChevronRight className="h-4 w-4" />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {filteredBuckets.length > 0 && (
        <DrillPager
          page={safeListPage}
          pageCount={listPageCount}
          total={filteredBuckets.length}
          pageSize={listPageSize}
          noun={listNoun}
          onPage={setListPage}
          onPageSize={setListPageSize}
        />
      )}
    </div>
  );

  // PAGE 2 - the records of one group
  const renderDetailPage = (bucket: DrillBucket) => {
    const actionType: 'approve' | 'issue' | 'issued' =
      activeTab === SECTION_KEYS.PENDING ? 'approve' : activeTab === SECTION_KEYS.READY ? 'issue' : 'issued';
    const selectionTarget: 'approval' | 'bulk' =
      activeTab === SECTION_KEYS.PENDING ? 'approval' : 'bulk';
    const selection = selectionTarget === 'approval' ? selectedForApproval : selectedForBulkDownload;
    const pageCerts = pagedRecords.map((r) => r.cert);
    const allPageSelected = pageCerts.length > 0 && pageCerts.every((c) => selection.has(c.certificate_id));
    const groupNoun = isSrfMode ? 'SRF' : 'batch';

    return (
      <div className="overflow-hidden rounded-xl border border-gray-200 shadow-sm">
        {/* Breadcrumbs + back */}
        <div className="flex flex-col gap-3 border-b border-gray-200 bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <nav className="flex flex-wrap items-center gap-1.5 text-sm text-gray-500" aria-label="Breadcrumb">
              <button type="button" onClick={backToList} className="font-medium text-indigo-600 hover:underline">
                {listTitle}
              </button>
              <ChevronRight className="h-4 w-4 text-gray-400" />
              <span className="font-bold text-gray-900">{bucket.label}</span>
            </nav>
            <p className="mt-1 break-words text-sm text-gray-500">{bucket.hint}</p>
          </div>
          <button
            type="button"
            onClick={backToList}
            className="inline-flex flex-shrink-0 items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-bold text-gray-700 shadow-sm transition-colors hover:bg-gray-50"
          >
            <ArrowLeft size={16} /> Back to {isSrfMode ? 'SRFs' : 'batches'}
          </button>
        </div>

        {/* Summary + bulk actions for this group */}
        <div className="flex flex-col gap-3 border-b border-gray-200 bg-white p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="rounded-lg bg-indigo-50 px-3 py-1.5 font-bold text-indigo-700">
              {bucket.certs.length} certificate{bucket.certs.length !== 1 ? 's' : ''}
            </span>
            <span className="rounded-lg bg-gray-100 px-3 py-1.5 font-bold text-gray-700">
              {bucket.nepls.length} NEPL id{bucket.nepls.length !== 1 ? 's' : ''}
            </span>
            {!isSrfMode && (
              <span className="rounded-lg bg-gray-100 px-3 py-1.5 font-bold text-gray-700">
                {bucket.srfs.length} SRF{bucket.srfs.length !== 1 ? 's' : ''}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activeTab === SECTION_KEYS.PENDING && (
              <button
                type="button"
                onClick={() => handleApproveAllForSrf(bucket.certs)}
                disabled={isSubmitting || bucket.certs.length === 0}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
              >
                {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                Approve all in {groupNoun}
              </button>
            )}
            {activeTab === SECTION_KEYS.READY && (
              <button
                type="button"
                onClick={() => handleIssueAllForSrf(bucket.certs)}
                disabled={isSubmitting || bucket.certs.length === 0}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
              >
                {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Issue all in {groupNoun}
              </button>
            )}
          </div>
        </div>

        {/* Record filters */}
        <div className="flex flex-col gap-3 border-b border-gray-200 bg-gray-50/60 p-4 sm:flex-row sm:items-center">
          <div className="relative w-full sm:max-w-xs">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={recordSearch}
              onChange={(e) => setRecordSearch(e.target.value)}
              placeholder="Search NEPL, certificate no, ULR..."
              className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-10 pr-3 text-sm shadow-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500"
            />
          </div>
          {bucket.nepls.length > 1 && (
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-500">NEPL id</span>
              <select
                value={recordNepl}
                onChange={(e) => setRecordNepl(e.target.value)}
                className="cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-bold text-gray-700 shadow-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500"
              >
                <option value="all">All ({bucket.nepls.length})</option>
                {bucket.nepls.map((n) => (
                  <option key={n.base} value={n.base}>{n.base} ({n.rows.length})</option>
                ))}
              </select>
            </div>
          )}
          {isBulkDownloadTab && pageCerts.length > 0 && (
            <label className="flex cursor-pointer items-center gap-2 sm:ml-auto">
              <input
                type="checkbox"
                checked={allPageSelected}
                onChange={() => toggleScopeSelection(pageCerts, selectionTarget)}
                className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span className="text-sm font-bold text-gray-700">Select this page</span>
            </label>
          )}
        </div>

        {/* Record table */}
        {bucketRecords.length === 0 ? (
          <div className="py-20 text-center text-gray-500">
            <FileText className="mx-auto mb-4 h-14 w-14 text-gray-300" />
            <h3 className="text-lg font-bold text-gray-800">No Records Found</h3>
            <p className="mt-1 text-sm">No certificate here matches your filters.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-sm">
              <thead className="bg-gray-50 text-xs font-bold uppercase tracking-wider text-gray-500">
                <tr>
                  {selectionTarget === 'bulk' && <th className="w-10 px-4 py-3" />}
                  <th className="px-4 py-3">NEPL ID</th>
                  <th className="px-4 py-3">Certificate No</th>
                  <th className="px-4 py-3">ULR No</th>
                  <th className="px-4 py-3">Instrument</th>
                  <th className="px-4 py-3">Cal Date</th>
                  {!isSrfMode && <th className="px-4 py-3">SRF</th>}
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 bg-white">
                {pagedRecords.map((r) => (
                  <tr key={r.cert.certificate_id} className="transition-colors hover:bg-blue-50">
                    {selectionTarget === 'bulk' && (
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          checked={selection.has(r.cert.certificate_id)}
                          onChange={() => toggleBulkSelection(r.cert.certificate_id)}
                          className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                      </td>
                    )}
                    <td className="px-4 py-3">
                      <span className="font-mono font-bold text-gray-900">{r.eq.nepl_id}</span>
                      <span className="ml-2 text-xs text-gray-400">{neplBase(r.eq.nepl_id)}</span>
                    </td>
                    <td className="px-4 py-3 font-medium text-gray-800">
                      {r.cert.certificate_no || `CERT-${r.cert.certificate_id}`}
                    </td>
                    <td className="px-4 py-3 font-mono text-indigo-700">{r.cert.ulr_no || '\u2014'}</td>
                    <td className="max-w-[220px] px-4 py-3 text-gray-600">
                      <span className="break-words">{r.eq.material_description || '\u2014'}</span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-gray-600">
                      {formatDate(r.cert.date_of_calibration)}
                    </td>
                    {!isSrfMode && <td className="px-4 py-3 text-gray-600">{r.srf_no}</td>}
                    <td className="px-4 py-3">{renderRowActions(r.cert, actionType)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {bucketRecords.length > 0 && (
          <DrillPager
            page={safeRecordPage}
            pageCount={recordPageCount}
            total={bucketRecords.length}
            pageSize={recordPageSize}
            noun="record"
            onPage={setRecordPage}
            onPageSize={setRecordPageSize}
          />
        )}
      </div>
    );
  };

  /** Entry point: the list, or the detail page of one group. */
  const renderDrillPages = () => {
    if (drillBuckets.length === 0) {
      return (
        <div className="py-24 text-center text-gray-500">
          <Package className="mx-auto mb-4 h-16 w-16 text-gray-300" />
          <h3 className="text-xl font-bold text-gray-800">
            No {isSrfMode ? 'SRFs' : 'Batches'} Found
          </h3>
          <p className="mx-auto mt-2 max-w-md text-gray-500">
            There are no certificates under <span className="font-semibold text-gray-700">{SECTION_LABELS[activeTab]}</span>.
          </p>
        </div>
      );
    }
    // If a refetch dropped the open group (e.g. everything got approved and the
    // tab moved on), fall back to the list instead of showing a blank page.
    return activeBucket ? renderDetailPage(activeBucket) : renderListPage();
  };

  // Pagination Controls
  const PaginationControls = () => (
    <div className="flex justify-center w-full sm:w-auto">
      <div className="flex items-center justify-center gap-1.5 sm:gap-2 bg-gray-50 p-1.5 rounded-xl border border-gray-200 shadow-sm">
        <button
          disabled={currentPage === 1 || isFetchingData}
          onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
          className="flex items-center gap-1 px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-bold text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 hover:text-indigo-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronLeft size={16} /> Prev
        </button>

        <div className="px-2.5 sm:px-4 py-1.5 text-xs sm:text-sm font-bold text-gray-700 min-w-[88px] sm:min-w-[100px] text-center">
          Page {currentPage} <span className="text-gray-400 font-medium">of {totalPages}</span>
        </div>

        <button
          disabled={currentPage >= totalPages || isFetchingData || totalCount === 0}
          onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
          className="flex items-center gap-1 px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-bold text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 hover:text-indigo-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          Next <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );

  return (
<div className="min-h-screen w-full min-w-0 bg-gray-50 py-4 px-3 sm:py-6 sm:px-6 lg:px-8">      <div className="w-full max-w-6xl mx-auto bg-white rounded-2xl shadow-sm border border-gray-200 min-w-0 overflow-hidden">
        
        {/* Header */}
<div className="flex flex-col gap-4 p-4 border-b border-gray-200 sm:flex-row sm:items-center sm:justify-between sm:p-6 md:p-8">          <div className="flex items-start gap-3 sm:items-center sm:gap-4 min-w-0">
            <div className="flex-shrink-0 bg-blue-50 p-3 rounded-xl border border-blue-100 shadow-sm"><Award className="h-8 w-8 text-blue-600" /></div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 tracking-tight break-words">Certificate Approval</h1>
              <p className="text-sm text-gray-500 mt-1">Approve, rework, or issue calibration certificates.</p>
            </div>
          </div>
          <button type="button" onClick={handleBackToDashboard} className="w-full sm:w-auto flex-shrink-0 flex items-center justify-center space-x-2 px-4 py-2.5 bg-white border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 hover:text-gray-900 font-medium text-sm transition-all shadow-sm">
            <ArrowLeft size={16} /><span>Back to Dashboard</span>
          </button>
        </div>

        {/* Tabs & Bulk Action */}
<div className="px-3 pt-3 flex flex-col items-stretch gap-3 border-b border-gray-200 sm:px-6 sm:pt-6 md:flex-row md:items-center md:justify-between">          <div className="flex flex-wrap gap-1 w-full md:w-auto">
            {([SECTION_KEYS.PENDING, SECTION_KEYS.READY, SECTION_KEYS.ISSUED] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => { setSelectedForBulkDownload(new Set()); setSelectedForApproval(new Set()); setActiveTab(tab); }}
                className={`px-3 sm:px-5 py-3 font-semibold text-xs sm:text-sm rounded-t-lg border-b-2 transition-all duration-200 ${activeTab === tab ? `${SECTION_COLORS[tab]} bg-gray-50` : 'text-gray-500 border-transparent hover:text-blue-600 hover:bg-gray-50'}`}
              >
                {SECTION_LABELS[tab]}
              </button>
            ))}
          </div>
          {/* Grouping switch (additive). Both modes browse the same two pages. */}
          <div className="flex w-full items-center gap-2 mb-2 md:w-auto">
            <span className="text-xs font-bold uppercase tracking-wider text-gray-500">Group by</span>
            <div className="flex overflow-hidden rounded-lg border border-gray-300 bg-white shadow-sm">
              {([
                ['srf', 'SRF'],
                ['batch', 'Batch'],
              ] as const).map(([mode, text]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => { setGroupBy(mode); setSelectedGroupKey(null); }}
                  className={`px-3 py-2 text-xs sm:text-sm font-bold transition-colors ${
                    groupBy === mode ? 'bg-indigo-600 text-white' : 'text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
          {isBulkDownloadTab && (
            <button onClick={handleBulkDownloadClick} disabled={bulkDownloading || selectedForBulkDownload.size === 0} className="w-full md:w-auto mb-2 flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-green-600 text-white hover:bg-green-700 disabled:opacity-50 disabled:pointer-events-none shadow-sm whitespace-nowrap">
              {bulkDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Download selected ({selectedForBulkDownload.size}) as ZIP
            </button>
          )}
        </div>

        {/* Filters & Pagination Top */}
<div className="p-4 sm:p-6 bg-gray-50/50 border-b border-gray-100 flex flex-col gap-4 min-w-0">
  <div className="flex flex-col items-stretch gap-4 md:flex-row md:items-end">

    {/* Search */}
    <div className="w-full min-w-0 md:flex-1">
      <label className="block text-sm font-bold text-gray-700 mb-1">
        Search
      </label>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />

        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="Search by certificate no, ULR, SRF, job ID..."
          className="w-full min-w-0 pl-10 pr-4 py-2.5 bg-white border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none shadow-sm"
        />
      </div>
    </div>

    {/* Dates */}
    <div className="w-full md:w-auto grid grid-cols-1 gap-3 sm:grid-cols-2 md:flex md:gap-3">

      <div className="w-full min-w-0 md:w-auto">
        <label className="block text-sm font-bold text-gray-700 mb-1">
          Start Date
        </label>

        <input
          type="date"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
          className="w-full min-w-0 px-4 py-2.5 bg-white border border-gray-300 text-sm rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none shadow-sm"
        />
      </div>

      <div className="w-full min-w-0 md:w-auto">
        <label className="block text-sm font-bold text-gray-700 mb-1">
          End Date
        </label>

        <input
          type="date"
          value={endDate}
          onChange={(e) => setEndDate(e.target.value)}
          className="w-full min-w-0 px-4 py-2.5 bg-white border border-gray-300 text-sm rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none shadow-sm"
        />
      </div>

    </div>

            <div className="flex w-full flex-wrap items-center gap-2 pb-1 md:w-auto min-w-0">
              {isBulkDownloadTab && totalCount > 0 && (
<label className="flex w-full items-center gap-2 cursor-pointer bg-white border border-gray-300 px-3 py-2 rounded-lg shadow-sm sm:w-auto min-w-0">                  <input type="checkbox" checked={bulkCertIds.length > 0 && bulkCertIds.every((id) => selectedForBulkDownload.has(id))} onChange={toggleBulkSelectAll} className="w-4 h-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500" />
                  <span className="text-sm font-bold text-gray-700 break-words">Select all visible</span>
                </label>
              )}
              {hasActiveFilters && <button onClick={resetFilters} className="px-4 py-2 text-sm font-bold text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 flex items-center gap-2 shadow-sm"><X className="h-4 w-4" /> Clear</button>}
            </div>
          </div>
          
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 pt-2 border-t border-gray-200 mt-2">
            <div className="flex items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
              <span className="text-xs text-gray-500 font-bold uppercase tracking-wider hidden sm:inline">Records / Page:</span>
              <select value={limit} onChange={(e) => { setLimit(Number(e.target.value)); }} className="border border-gray-300 rounded-lg text-sm px-3 py-2 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white cursor-pointer font-bold text-gray-700 shadow-sm outline-none">
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
            <PaginationControls />
          </div>
        </div>

        {/* List Section */}
<div className="p-3 sm:p-6 bg-white min-h-[400px] min-w-0">          {error && <div className="mb-6 p-4 bg-red-50 text-red-600 rounded-lg border border-red-200">{error}</div>}

          {isLoading || isFetchingData ? (
            <CertificateListSkeleton />
          ) : displayedGroups.length > 0 ? (
            groupBy === 'legacy' ? (
            <div className="space-y-4">
              {displayedGroups.map((group) => {
                const srfKey = group.srf_no;
                const certs = group.filteredCerts;
                const isExpanded = expandedSrfs.has(srfKey);
                const actionType = activeTab === SECTION_KEYS.PENDING ? 'approve' : activeTab === SECTION_KEYS.READY ? 'issue' : 'issued';
                
                return (
                  <div key={srfKey} className="border border-gray-200 rounded-xl overflow-hidden shadow-sm">
                    <div className="w-full min-w-0 flex flex-col gap-3 p-4 bg-gray-50 border-b border-gray-200 hover:bg-gray-100 transition-colors sm:flex-row sm:items-center">
                      {(isBulkDownloadTab || activeTab === SECTION_KEYS.PENDING) && (
                        <div className="flex-shrink-0 ml-0 sm:ml-1" onClick={(e) => e.stopPropagation()}>
                          <label className="flex items-center cursor-pointer">
                            <input
                              type="checkbox"
                              checked={activeTab === SECTION_KEYS.PENDING ? certs.length > 0 && certs.every((c) => selectedForApproval.has(c.certificate_id)) : certs.length > 0 && certs.every((c) => selectedForBulkDownload.has(c.certificate_id))}
                              onChange={() => activeTab === SECTION_KEYS.PENDING ? toggleSrfApprovalSelection(certs) : toggleSrfSelection(certs)}
                              className="w-4 h-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500"
                            />
                          </label>
                        </div>
                      )}
                      <button type="button" onClick={() => toggleSrf(srfKey)} className="w-full sm:flex-1 flex items-center justify-between text-left min-w-0">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="p-2 rounded-lg bg-indigo-100 text-indigo-600"><Package className="h-5 w-5" /></div>
                          <div className="min-w-0">
                            <p className="font-bold text-base sm:text-lg text-gray-900 break-words">SRF No: {srfKey}</p>
                            <p className="text-sm text-gray-500 font-medium">{certs.length} certificate{certs.length !== 1 ? 's' : ''}</p>
                          </div>
                        </div>
                        {isExpanded ? <ChevronUp className="h-5 w-5 text-gray-500 flex-shrink-0" /> : <ChevronDown className="h-5 w-5 text-gray-500 flex-shrink-0" />}
                      </button>
                      {activeTab === SECTION_KEYS.PENDING && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); const sel = certs.filter((c) => selectedForApproval.has(c.certificate_id)); if (sel.length > 0) handleApproveSelectedForSrf(certs); else handleApproveAllForSrf(certs); }}
                          disabled={isSubmitting}
                          className="w-full sm:w-auto flex-shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-bold rounded-lg hover:bg-blue-700 disabled:opacity-50 shadow-sm"
                        >
                          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                          {certs.some((c) => selectedForApproval.has(c.certificate_id)) ? `Approve selected (${certs.filter((c) => selectedForApproval.has(c.certificate_id)).length})` : 'Approve all'}
                        </button>
                      )}
                      {activeTab === SECTION_KEYS.READY && (
                        <button type="button" onClick={(e) => { e.stopPropagation(); handleIssueAllForSrf(certs); }} disabled={isSubmitting} className="w-full sm:w-auto flex-shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2 bg-emerald-600 text-white text-sm font-bold rounded-lg hover:bg-emerald-700 disabled:opacity-50 shadow-sm">
                          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Issue all
                        </button>
                      )}
                    </div>
                    {isExpanded && (
                      <div className="p-3 sm:p-4 bg-gray-50/30 space-y-3 min-w-0">
                        {certs.map((cert) => renderCertificateCard(cert, actionType, activeTab === SECTION_KEYS.PENDING ? { selected: selectedForApproval.has(cert.certificate_id), onToggle: () => toggleApprovalSelection(cert.certificate_id) } : isBulkDownloadTab ? { selected: selectedForBulkDownload.has(cert.certificate_id), onToggle: () => toggleBulkSelection(cert.certificate_id) } : undefined))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            ) : renderDrillPages()
          ) : (
            <div className="text-center text-gray-500 py-24">
              <FileText className="h-16 w-16 mx-auto text-gray-300 mb-4" />
              <h3 className="text-xl font-bold text-gray-800">No Certificates Found</h3>
              <p className="text-gray-500 mt-2 max-w-md mx-auto">There are no matching certificates under <span className="font-semibold text-gray-700">{SECTION_LABELS[activeTab]}</span>.</p>
            </div>
          )}
        </div>
        
        {/* Pagination Bottom */}
        {totalCount > 0 && (
          <div className="px-4 sm:px-6 py-4 border-t border-gray-200 bg-gray-50 flex flex-col sm:flex-row items-center justify-between gap-4 rounded-b-2xl">
             <span className="text-sm text-gray-600 font-medium text-center sm:text-left">
               Showing <span className="font-bold">{startRecord}</span> to <span className="font-bold">{endRecord}</span> of <span className="font-bold">{totalCount}</span> SRFs
             </span>
             <PaginationControls />
          </div>
        )}
      </div>

      {/* --- MODALS --- */}

      {/* Approve all (SRF) Modal */}
      {showApproveAllModal && approveAllCerts.length > 0 && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full animate-in zoom-in-95">
            <div className="flex items-center justify-between p-6 border-b">
              <h2 className="text-xl font-bold text-gray-900">Approve all in SRF</h2>
              <button onClick={() => { setShowApproveAllModal(false); setApproveAllCerts([]); }} className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-sm text-gray-600">Approve all <strong>{approveAllCerts.length}</strong> certificate(s) in this SRF with the same authorised signatory.</p>
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">Authorised Signatory *</label>
                <input type="text" value={authorisedSignatory} onChange={(e) => setAuthorisedSignatory(e.target.value)} placeholder="e.g. John Doe" className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none" />
              </div>
              <div className="flex gap-3 pt-4">
                <button onClick={() => { setShowApproveAllModal(false); setApproveAllCerts([]); }} className="flex-1 py-2.5 border border-gray-200 text-gray-700 font-bold rounded-lg hover:bg-gray-50">Cancel</button>
                <button onClick={handleConfirmApproveAll} disabled={isSubmitting || !authorisedSignatory.trim()} className="flex-1 py-2.5 bg-blue-600 text-white font-bold rounded-lg hover:bg-blue-700 disabled:opacity-50 flex items-center justify-center gap-2">
                  {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />} Approve ({approveAllCerts.length})
                </button>
              </div>
            </div>
          </div>
        </div>, document.body
      )}

      {/* Approve Modal */}
      {showApproveModal && selectedCertificate && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full animate-in zoom-in-95">
            <div className="flex items-center justify-between p-6 border-b">
              <h2 className="text-xl font-bold text-gray-900">Approve Certificate</h2>
              <button onClick={() => { setShowApproveModal(false); setSelectedCertificate(null); setAuthorisedSignatory(''); }} className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-sm text-gray-600">Certificate <span className="font-mono font-bold">{selectedCertificate.certificate_no}</span></p>
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">Authorised Signatory *</label>
                <input type="text" value={authorisedSignatory} onChange={(e) => setAuthorisedSignatory(e.target.value)} placeholder="e.g. John Doe" className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none" />
              </div>
              <div className="flex gap-3 pt-4">
                <button onClick={() => { setShowApproveModal(false); setSelectedCertificate(null); setAuthorisedSignatory(''); }} className="flex-1 py-2.5 border border-gray-200 text-gray-700 font-bold rounded-lg hover:bg-gray-50">Cancel</button>
                <button onClick={handleApprove} disabled={isSubmitting || !authorisedSignatory.trim()} className="flex-1 py-2.5 bg-blue-600 text-white font-bold rounded-lg hover:bg-blue-700 disabled:opacity-50 flex items-center justify-center gap-2">
                  {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />} Approve
                </button>
              </div>
            </div>
          </div>
        </div>, document.body
      )}

      {/* Rework Modal */}
      {showReworkModal && selectedCertificate && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full animate-in zoom-in-95">
            <div className="flex items-center justify-between p-6 border-b">
              <h2 className="text-xl font-bold text-gray-900">Send for Rework</h2>
              <button onClick={() => { setShowReworkModal(false); setSelectedCertificate(null); setReworkComment(''); }} className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-sm text-gray-600">Certificate <span className="font-mono font-bold">{selectedCertificate.certificate_no}</span></p>
              <div>
                <label className="block text-sm font-bold text-gray-700 mb-1">Rework Comment *</label>
                <textarea value={reworkComment} onChange={(e) => setReworkComment(e.target.value)} placeholder="Please detail the requested changes..." rows={4} className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-amber-500 resize-none outline-none" />
              </div>
              <div className="flex gap-3 pt-4">
                <button onClick={() => { setShowReworkModal(false); setSelectedCertificate(null); setReworkComment(''); }} className="flex-1 py-2.5 border border-gray-200 text-gray-700 font-bold rounded-lg hover:bg-gray-50">Cancel</button>
                <button onClick={handleRework} disabled={isSubmitting || !reworkComment.trim()} className="flex-1 py-2.5 bg-amber-600 text-white font-bold rounded-lg hover:bg-amber-700 disabled:opacity-50 flex items-center justify-center gap-2">
                  {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />} Send Rework
                </button>
              </div>
            </div>
          </div>
        </div>, document.body
      )}

      {/* Download Modals */}
      {showDownloadModal && downloadCertData && createPortal(
        <div className="fixed inset-0 z-[10001] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-xl max-w-sm w-full p-6 animate-in zoom-in-95">
            <h3 className="text-lg font-bold text-gray-900 mb-4">Download Certificate</h3>
            <p className="text-sm text-gray-500 mb-6">Choose how you want to export certificate <strong>{downloadCertData.no || downloadCertData.id}</strong>.</p>
            <label className="flex items-center gap-3 p-4 border border-gray-200 rounded-lg cursor-pointer hover:bg-gray-50 transition-colors mb-6">
              <div className="relative flex items-center">
                <input type="checkbox" className="w-5 h-5 text-blue-600 border-gray-300 rounded focus:ring-blue-500" checked={includeLetterhead} onChange={(e) => setIncludeLetterhead(e.target.checked)} />
              </div>
              <div className="flex-1">
                <span className="font-bold text-gray-900 block">Include Letterhead</span>
                <span className="text-xs text-gray-500">Header logo and footer details</span>
              </div>
              <Printer className="h-5 w-5 text-gray-400" />
            </label>
<div className="flex w-full flex-col gap-3 sm:flex-row">              <button onClick={() => { setShowDownloadModal(false); setDownloadCertData(null); }} className="flex-1 py-2.5 text-gray-700 font-bold bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors">Cancel</button>
              <button onClick={handleConfirmDownload} className="flex-1 py-2.5 text-white font-bold bg-green-600 hover:bg-green-700 rounded-lg transition-colors flex items-center justify-center gap-2">
                <Download className="h-4 w-4" /> Download
              </button>
            </div>
          </div>
        </div>, document.body
      )}

      {showBulkDownloadModal && createPortal(
        <div className="fixed inset-0 z-[10001] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-xl max-w-sm w-full p-6 animate-in zoom-in-95">
            <h3 className="text-lg font-bold text-gray-900 mb-4">Download as ZIP</h3>
            <p className="text-sm text-gray-500 mb-6">Download <strong>{selectedForBulkDownload.size}</strong> certificate(s) as a ZIP file.</p>
            <label className="flex items-center gap-3 p-4 border border-gray-200 rounded-lg cursor-pointer hover:bg-gray-50 transition-colors mb-6">
              <div className="relative flex items-center">
                <input type="checkbox" className="w-5 h-5 text-blue-600 border-gray-300 rounded focus:ring-blue-500" checked={bulkIncludeLetterhead} onChange={(e) => setBulkIncludeLetterhead(e.target.checked)} />
              </div>
              <div className="flex-1">
                <span className="font-bold text-gray-900 block">Include Letterhead</span>
                <span className="text-xs text-gray-500">Header logo and footer details</span>
              </div>
              <Printer className="h-5 w-5 text-gray-400" />
            </label>
            <div className="flex gap-3">
              <button onClick={() => setShowBulkDownloadModal(false)} className="flex-1 py-2.5 text-gray-700 font-bold bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors">Cancel</button>
              <button onClick={handleConfirmBulkDownload} disabled={bulkDownloading} className="flex-1 py-2.5 text-white font-bold bg-green-600 hover:bg-green-700 rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50">
                {bulkDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Download
              </button>
            </div>
          </div>
        </div>, document.body
      )}

      {/* Preview Modal */}
      {showPreviewModal && selectedCertificate && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-start justify-center bg-black/50 p-4 pt-8 overflow-y-auto backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[calc(100vh-4rem)] overflow-hidden flex flex-col flex-shrink-0 my-4 animate-in zoom-in-95">
            <div className="flex-shrink-0 flex items-center justify-between p-4 border-b bg-gray-50">
              <button onClick={() => { setShowPreviewModal(false); setSelectedCertificate(null); setPreviewData(null); }} className="inline-flex items-center gap-2 px-4 py-2 text-gray-600 hover:text-gray-900 hover:bg-gray-200 rounded-lg transition-colors font-bold">
                <ArrowLeft className="h-5 w-5" /> Back
              </button>
              <h3 className="text-lg font-bold text-gray-900">Certificate Preview</h3>
              <div className="flex items-center gap-2">
                <button onClick={() => handleInitiateDownload(selectedCertificate)} className="inline-flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 font-bold text-sm shadow-sm">
                  <Download className="h-4 w-4" /> Download PDF
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto bg-slate-100 p-4 min-h-0">
              {previewLoading ? (
                <div className="flex flex-col items-center justify-center py-24"><Loader2 className="h-12 w-12 animate-spin text-blue-600 mb-4" /><p className="text-gray-600 font-medium">Loading certificate...</p></div>
              ) : previewData?.template_data ? (
                <CustomerCertificatePrintView data={previewData.template_data} />
              ) : (
                <div className="text-center py-24 text-gray-500 font-medium">Failed to load preview.</div>
              )}
            </div>
          </div>
        </div>, document.body
      )}
    </div>
  );
};