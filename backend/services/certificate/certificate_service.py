from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Optional, Dict, Any, List, Set, Tuple
import secrets
import logging  # Added for debugging
import math
from sqlalchemy import text, or_  # Added or_
from sqlalchemy.orm import Session, joinedload, selectinload
from fastapi import HTTPException
from sqlalchemy import func

from backend.models.certificate.certificate import HTWCertificate
from backend import models as backend_models
from backend.services.certificate.certificate_assets_helper import get_certificate_asset_urls
from backend.models.htw.htw_job import HTWJob
from backend.models.htw.htw_job_standard_snapshot import HTWJobStandardSnapshot
from backend.models.inward import Inward
from backend.models.inward_equipments import InwardEquipment
from backend.models.htw.htw_uncertainty_budget import HTWUncertaintyBudget
from backend.models.htw.htw_pressure_gauge_resolution import HTWPressureGaugeResolution
from backend.services.htw import htw_repeatability_services as repeat_services
from backend.services.htw.htw_const_coverage_factor_service import get_active_coverage_factor_k
from backend.models.external_upload import ExternalUpload
from backend.models.lab_scope import LabScope
from backend.models.equipment_flow_config import EquipmentFlowConfig
from backend.models.certificate.certificate_config import CertificateDetails
from backend.models.htw.htw_repeatability import HTWRepeatability
from backend.models.customers import Customer
from backend.models.dispatch_batch import DispatchBatch, DispatchBatchItem
from backend.services.certificate import certificate_dispatch as dispatch_helper

# Set up logger
logger = logging.getLogger(__name__)
 
def _derive_certificate_no(nepl_id: str) -> str:
    """Derive certificate_no from NEPL ID. e.g. '25200-4' -> 'NEPL / C / 25200-4'"""
    if not nepl_id:
        return ""
    return f"NEPL / C / {nepl_id}"
 
 
def job_status_allows_certificate_generation(job_status: Optional[str]) -> bool:
    """True when calibration workflow is finished (in-tolerance, OOT, or generic Completed)."""
    s = (job_status or "").strip().lower()
    return s in ("calibrated", "completed - oot", "completed")
 
 
def _build_equipment_dict(equipment: InwardEquipment) -> Dict[str, Any]:
    """Convert InwardEquipment ORM to dict for mapping."""
    srf_eqp = equipment.srf_equipment if hasattr(equipment, "srf_equipment") else None
    unit = equipment.unit or (srf_eqp.unit if srf_eqp and srf_eqp.unit else "") or "Nm"
    mode_of_cal = (srf_eqp.mode_of_calibration if srf_eqp and srf_eqp.mode_of_calibration else "") or ""
    return {
        "inward_eqp_id": equipment.inward_eqp_id,
        "nepl_id": equipment.nepl_id or "",
        "material_description": equipment.material_description or "",
        "make": equipment.make or "",
        "model": equipment.model or "",
        "range": equipment.range or "",
        "unit": unit,
        "serial_no": equipment.serial_no or "",
        "calibration_by": equipment.calibration_by or "",
        "mode_of_calibration": mode_of_cal,
    }
 
 
def _build_standards_list(db: Session, job_id: int) -> List[Dict[str, Any]]:
    """Fetch standards from htw_job_standard_snapshot and return list of dicts."""
    standards = (
        db.query(HTWJobStandardSnapshot)
        .filter(HTWJobStandardSnapshot.job_id == job_id)
        .order_by(HTWJobStandardSnapshot.standard_order.asc())
        .all()
    )
    return [
        {
            "standard_order": s.standard_order,
            "nomenclature": s.nomenclature or "",
            "manufacturer": s.manufacturer or "",
            "model_serial_no": s.model_serial_no or "",
            "certificate_no": s.certificate_no or "",
            "traceable_to_lab": s.traceable_to_lab or "",
            "calibration_valid_upto": s.calibration_valid_upto,
            "uncertainty": float(s.uncertainty) if s.uncertainty is not None else None,
            "uncertainty_unit": s.uncertainty_unit or "",
        }
        for s in standards
    ]
 
 
def _map_standards_to_template(standards: List[Dict[str, Any]]) -> Dict[str, str]:
    """Map standards list to certificate template field names."""
    result = {}
    for i, std in enumerate(standards, start=1):
        prefix = f"standard{i}_"
        result[f"{prefix}nomenclature"] = std.get("nomenclature", "")
        result[f"{prefix}manufacturer"] = std.get("manufacturer", "")
        result[f"{prefix}model"] = std.get("model_serial_no", "")
        unc = std.get("uncertainty")
        unc_u = std.get("uncertainty_unit", "")
        result[f"{prefix}uncertainty"] = f"{unc} {unc_u}".strip() if unc is not None else ""
        result[f"{prefix}cert_no"] = std.get("certificate_no", "")
        valid = std.get("calibration_valid_upto")
        result[f"{prefix}valid_upto"] = valid.strftime("%d-%m-%Y") if valid else ""
        result[f"{prefix}traceability"] = std.get("traceable_to_lab", "")
    for i in range(1, 4):
        for key in ["nomenclature", "manufacturer", "model", "uncertainty", "cert_no", "valid_upto", "traceability"]:
            k = f"standard{i}_{key}"
            if k not in result:
                result[k] = ""
    return result
 
 
def _map_equipment_to_template(equipment: Dict[str, Any], customer: Any, inward: Inward) -> Dict[str, str]:
    """Map equipment + customer + inward to certificate template fields."""
    device_make_model = ""
    if equipment.get("make") and equipment.get("model"):
        device_make_model = f"{equipment['make']} / {equipment['model']}"
    elif equipment.get("make"):
        device_make_model = equipment["make"]
    elif equipment.get("model"):
        device_make_model = equipment["model"]
 
    # Fetching certificate Issue Name & Address directly from the connected SRF Table
    if inward and getattr(inward, "srf", None):
        customer_name = inward.srf.certificate_issue_name or (customer.customer_details if customer else "")
        # Used exact spelling "certificate_issue_adress" from your Srf model definition
        customer_address = inward.srf.certificate_issue_adress or (customer.bill_to_address if customer else "")
    else:
        customer_name = customer.customer_details if customer else ""
        customer_address = customer.bill_to_address if customer else ""
 
    ref_dc_no = inward.customer_dc_no or ""
    ref_date = inward.customer_dc_date or ""
    if ref_date:
        if hasattr(ref_date, "strftime"):
            ref_date = ref_date.strftime("%d-%m-%Y")
        else:
            # Normalize ISO date strings such as "2026-08-12"
            # to the certificate format "12-08-2026".
            ref_date_str = str(ref_date).strip()
            try:
                ref_date = datetime.fromisoformat(ref_date_str).strftime("%d-%m-%Y")
            except ValueError:
                try:
                    ref_date = date.fromisoformat(ref_date_str[:10]).strftime("%d-%m-%Y")
                except ValueError:
                    ref_date = ref_date_str
 
    # Manufacturer-specified primary unit for the tool (e.g. Nm, lbf·ft, kgf·m).
    units = equipment.get("unit", "") or "Nm"
    cal_mode = equipment.get("mode_of_calibration", "") or ""
    return {
        "device_nomenclature": equipment.get("material_description", ""),
        "device_make_model": device_make_model,
        "si_no": equipment.get("serial_no", ""),
        "nepl_id": equipment.get("nepl_id", ""),
        "torque_range": equipment.get("range", ""),
        "place_of_calibration": equipment.get("calibration_by", ""),
        "units_of_measurement": units,
        # Exposed separately so all Calibration Result tables can use the same dynamic unit
        # instead of hardcoding "Nm" in the templates.
        "torque_unit": units,
        "calibration_mode": cal_mode,
        "customer_name": customer_name,
        "customer_address": customer_address,
        "reference_dc_no": ref_dc_no,
        "reference_no_date": ref_date,
        # Date of Receipt comes from the linked inward record,
# not the PDF generation date.
        "receipt_date": (
            inward.material_inward_date.strftime("%d-%m-%Y")
            if inward and inward.material_inward_date
            else ""
        ),
    }
 
 
def _jsonb_numeric_leaf(value: Any) -> Any:
    """Convert one JSONB item to a numeric value, preserving missing values as blank."""
    if value is None or value == "":
        return ""
    if isinstance(value, bool):
        return ""
    if isinstance(value, dict):
        # JSONB rows may store the number under a descriptive key.
        for key in (
            "relative_measurement_error",
            "value",
            "error",
            "deviation",
            "percentage",
            "percent",
        ):
            if key in value:
                return _jsonb_numeric_leaf(value[key])
        return ""
    if isinstance(value, (list, tuple)):
        # A nested list is not expected for a single reading. Avoid displaying a
        # misleading representation if an unexpected shape is stored.
        return ""
    try:
        number = float(value)
        return number if math.isfinite(number) else ""
    except (TypeError, ValueError, OverflowError):
        return ""


def _jsonb_numeric_values(value: Any) -> List[Any]:
    """Normalize JSONB relative-error data to an ordered list aligned with readings.

    Supported shapes include a JSON array, a dictionary containing a named array,
    or an index-keyed dictionary. The database value is used as-is; values are not
    recalculated from the repeatability readings.
    """
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        return [_jsonb_numeric_leaf(item) for item in value]
    if isinstance(value, dict):
        for key in (
            "relative_measurement_error",
            "values",
            "data",
            "readings",
            "items",
            "errors",
        ):
            if key in value:
                return _jsonb_numeric_values(value[key])

        # Preserve numeric index order for structures such as {"0": ..., "1": ...}.
        items = list(value.items())
        if items and all(str(key).isdigit() for key, _ in items):
            items.sort(key=lambda item: int(str(item[0])))
        output: List[Any] = []
        for _, item in items:
            if isinstance(item, (list, tuple)):
                output.extend(_jsonb_numeric_values(item))
            elif isinstance(item, dict):
                output.append(_jsonb_numeric_leaf(item))
            else:
                output.append(_jsonb_numeric_leaf(item))
        return output
    return [_jsonb_numeric_leaf(value)]


def _safe_float(value: Any) -> Optional[float]:
    """Return a finite float or None for values that cannot be compared safely."""
    if value is None or value == "":
        return None
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (TypeError, ValueError, OverflowError):
        return None


def _record_value(record: Any, name: str) -> Any:
    """Read a field from either an ORM instance or a SQLAlchemy RowMapping."""
    if record is None:
        return None
    try:
        return record[name]
    except (KeyError, TypeError, IndexError):
        return getattr(record, name, None)


def _resolve_repeatability_step_percent(
    result: Dict[str, Any],
    repeatability_rows: List[HTWRepeatability],
) -> Optional[float]:
    """Find the stored step_percent for one service result without relying on row order."""
    explicit_step = _safe_float(result.get("step_percent"))
    if explicit_step is not None:
        return round(explicit_step, 2)

    target = _safe_float(result.get("set_torque"))
    pressure = _safe_float(result.get("set_pressure"))

    def matching_rows(use_target: bool, use_pressure: bool) -> List[HTWRepeatability]:
        matched: List[HTWRepeatability] = []
        for row in repeatability_rows:
            checks = []
            row_target = _safe_float(getattr(row, "set_torque_ts", None))
            row_pressure = _safe_float(getattr(row, "set_pressure_ps", None))

            if use_target and target is not None and row_target is not None:
                checks.append(math.isclose(target, row_target, rel_tol=1e-4, abs_tol=0.05))
            if use_pressure and pressure is not None and row_pressure is not None:
                checks.append(math.isclose(pressure, row_pressure, rel_tol=1e-4, abs_tol=0.05))

            if checks and all(checks):
                matched.append(row)
        return matched

    # Prefer matching on both saved setpoints, then use one unique setpoint match.
    candidate_sets = []
    if target is not None and pressure is not None:
        candidate_sets.append(matching_rows(use_target=True, use_pressure=True))
    if target is not None:
        candidate_sets.append(matching_rows(use_target=True, use_pressure=False))
    if pressure is not None:
        candidate_sets.append(matching_rows(use_target=False, use_pressure=True))

    for candidates in candidate_sets:
        if len(candidates) == 1 and candidates[0].step_percent is not None:
            return round(float(candidates[0].step_percent), 2)
    return None


def _map_repeatability(
    results: List[Dict],
    resolution_lookup: Dict[float, Any] = None,
    repeatability_rows: List[HTWRepeatability] = None,
) -> List[Dict]:
    """Map repeatability rows while sourcing relative error and BRE from saved DB values."""
    import math

    resolution_lookup = resolution_lookup or {}
    repeatability_rows = repeatability_rows or []
    out = []

    for r in results:
        readings = r.get("stored_readings", [])
        if not readings:
            continue
        readings_float = [float(x) for x in readings if x is not None]
        if not readings_float:
            continue

        # Match to the saved resolution record via its step percentage. No reading-order
        # fallback is used, because that could attach another calibration step's values.
        step_pct = _resolve_repeatability_step_percent(r, repeatability_rows)
        resolution = resolution_lookup.get(round(step_pct, 2)) if step_pct is not None else None

        relative_errors = _jsonb_numeric_values(
            _record_value(resolution, "relative_measurement_error")
        ) if resolution else []

        mean = sum(readings_float) / len(readings_float)
        bre_db = _safe_float(
            _record_value(resolution, "variation_due_to_repeatability")
        ) if resolution else None

        # BRE is the persisted variation_due_to_repeatability. Preserve the certificate's
        # percentage column by expressing that stored value relative to the reading mean.
        if bre_db is None:
            bre_value: Any = ""
            bre_pct: Any = ""
        else:
            bre_value = bre_db
            bre_pct = round(abs(bre_db / mean * 100), 2) if mean else 0.0

        out.append({
            "pressure": round(float(r.get("set_pressure", 0) or 0), 2),
            "target": round(float(r.get("set_torque", 0) or 0), 0),
            "precision_target": _safe_float(r.get("set_torque")),
            "readings": readings_float,
            "relative_measurement_errors": relative_errors,
            "repeatability": bre_value,
            "repeatability_pct": bre_pct,
            "step_percent": step_pct,
        })

    out.sort(key=lambda x: x["pressure"])
    return out

def _map_reproducibility(data: Dict) -> List[Dict]:
    if not data or data.get("status") != "success":
        return []
    target = float(data.get("set_torque_20", 0) or 0)
    err = float(data.get("error_due_to_reproducibility", 0) or 0)
    pct = (err / target * 100) if target else 0
    seqs = data.get("sequences", [])
    sm = {s.get("sequence_no"): float(s.get("mean_xr", 0) or 0) for s in seqs}
    return [{
        "target": round(target, 0),
        "precision_target": target,
        "series1": sm.get(1, 0),
        "series2": sm.get(2, 0),
        "series3": sm.get(3, 0),
        "series4": sm.get(4, 0),
        "error": err,
        "error_pct": round(pct, 2),
    }]
 
 
def _map_output_drive(data: Dict) -> List[Dict]:
    if not data or data.get("status") not in ("success", "no_data"):
        return []
    target = float(data.get("set_torque", 0) or 0)
    err = float(data.get("error_value", 0) or 0)
    pct = (err / target * 100) if target else 0
    pos_map = {p.get("position_deg"): float(p.get("mean_value", 0) or 0) for p in data.get("positions", [])}
    return [{
        "target": round(target, 0),
        "precision_target": target,
        "pos0": pos_map.get(0, 0),
        "pos90": pos_map.get(90, 0),
        "pos180": pos_map.get(180, 0),
        "pos270": pos_map.get(270, 0),
        "error": err,
        "error_pct": round(pct, 2),
    }]
 
 
def _map_drive_interface(data: Dict) -> List[Dict]:
    if not data or data.get("status") not in ("success", "no_data"):
        return []
    target = float(data.get("set_torque", 0) or 0)
    err = float(data.get("error_value", 0) or 0)
    pct = (err / target * 100) if target else 0
    pos_map = {p.get("position_deg"): float(p.get("mean_value", 0) or 0) for p in data.get("positions", [])}
    return [{
        "target": round(target, 0),
        "precision_target": target,
        "series1": pos_map.get(0, 0),
        "series2": pos_map.get(90, 0),
        "series3": pos_map.get(180, 0),
        "series4": pos_map.get(270, 0),
        "error": err,
        "error_pct": round(pct, 2),
    }]
 
 
def _map_loading_point(data: Dict) -> List[Dict]:
    if not data or data.get("status") not in ("success", "no_data"):
        return []
    target = float(data.get("set_torque", 0) or 0)
    err = float(data.get("error_due_to_loading_point", 0) or data.get("error_value", 0) or 0)
    pos_map = {p.get("loading_position_mm"): float(p.get("mean_value", 0) or 0) for p in data.get("positions", [])}
    if err == 0 and -10 in pos_map and 10 in pos_map:
        err = abs(pos_map[-10] - pos_map[10])
    pct = (err / target * 100) if target else 0
    return [{
        "torque": round(target, 0),
        "precision_target": target,
        "position1": "-10mm",
        "mean1": pos_map.get(-10, 0),
        "position2": "+10mm",
        "mean2": pos_map.get(10, 0),
        "error": err,
        "error_pct": round(pct, 2),
    }]
 
 
def _map_uncertainty_budget(
    budgets: List,
    rep_lookup: Dict[float, float] = None,
    deviation_percent_lookup: Dict[float, Optional[float]] = None,
) -> List[Dict]:
    """Map uncertainty-budget rows, sourcing the mean error from HTWRepeatability.deviation_percent."""
    if rep_lookup is None:
        rep_lookup = {}
    if deviation_percent_lookup is None:
        deviation_percent_lookup = {}

    out: List[Dict[str, Any]] = []
    permissible_deviation_pct = 4.0

    # Include every saved uncertainty-budget step. Some jobs can have 4, 5, or more
    # calibration steps, so never truncate this list to a fixed number of rows.
    for b in budgets:
        # Calibration Value Xa
        calibration_val = float(b.set_torque_ts) if b.set_torque_ts is not None else 0.0

        # Match each uncertainty row to repeatability data by the persisted step percentage.
        step_pct = (
            float(b.step_percent)
            if getattr(b, "step_percent", None) is not None
            else 0.0
        )
        step_key = round(step_pct, 2)

        # Average Value of Xa remains sourced from HTWRepeatability.corrected_mean.
        average_val = rep_lookup.get(step_key, 0.0)

        # IMPORTANT: Section F's "Mean Value of the error in %" must come from
        # HTWRepeatability.deviation_percent, not HTWUncertaintyBudget.mean_measurement_error.
        mean_err_pct = _safe_float(deviation_percent_lookup.get(step_key))
        if mean_err_pct is None:
            # Do not silently substitute a different field or present missing data as zero.
            error_pct_value: Any = ""
            mean_measurement_error_value: Any = ""
            result = ""
        else:
            error_pct_value = round(mean_err_pct, 4)
            mean_measurement_error_value = round(mean_err_pct, 4)
            result = "Pass" if abs(mean_err_pct) <= permissible_deviation_pct else "Fail"

        cmc_of_reading = _safe_float(getattr(b, "cmc_of_reading", None))
        expanded_uncertainty = _safe_float(getattr(b, "expanded_uncertainty", None))
        uncertainty_candidates = [
            value
            for value in (cmc_of_reading, expanded_uncertainty)
            if value is not None
        ]
        uncertainty_w = round(max(uncertainty_candidates), 4) if uncertainty_candidates else 0.0

        out.append({
            "calibration": round(calibration_val, 0),
            "precision_target": calibration_val,
            "average": float(average_val or 0),
            "error_pct": error_pct_value,
            "uncertainty_w": uncertainty_w,
            # Keep this key for the updated HTML template while retaining compatibility
            # with any template that still reads error_pct.
            "mean_measurement_error": mean_measurement_error_value,
            "max_error": round(float(b.max_device_error or 0), 4),
            "uncertainty_w_prime": round(float(b.final_wl or 0), 4),
            "permissible_deviation_iso_6789": "\u00b14",
            "result": result,
        })

    # Do not pad to a fixed row count. Return only real database-backed steps.
    return out
 
 
def _resolution_decimal_places(resolution: Any) -> Optional[int]:
    """Return the number of decimal places implied by a master-standard resolution."""
    if resolution is None or resolution == "":
        return None
    try:
        value = Decimal(str(resolution))
    except (InvalidOperation, TypeError, ValueError):
        return None
    if not value.is_finite() or value <= 0:
        return None
    return max(0, -value.normalize().as_tuple().exponent)


def _attach_master_standard_precision(db: Session, template_data: Dict[str, Any]) -> None:
    """Attach precision from the master standard linked to the matching nomenclature range.

    The nomenclature-range table is the source of truth for assigning torque values
    to master standards. Ambiguous overlapping range rows with different resolutions
    are not silently prioritized; they are logged and retain the existing two-decimal
    formatting until the range configuration is unambiguous.
    """
    nomenclature_ranges = (
        db.query(backend_models.HTWNomenclatureRange)
        .filter(backend_models.HTWNomenclatureRange.is_active == True)
        .all()
    )

    ranges = []
    for nomenclature_range in nomenclature_ranges:
        standard = getattr(nomenclature_range, "master_standard", None)
        if standard is None or not getattr(standard, "is_active", False):
            continue

        minimum = _safe_float(getattr(nomenclature_range, "range_min", None))
        maximum = _safe_float(getattr(nomenclature_range, "range_max", None))
        places = _resolution_decimal_places(getattr(standard, "resolution", None))
        if minimum is None or maximum is None or places is None or minimum > maximum:
            continue
        ranges.append((minimum, maximum, places, getattr(standard, "nomenclature", "")))

    def precision_for(target: Any) -> int:
        target_value = _safe_float(target)
        if target_value is None:
            return 2

        matches = [
            (places, nomenclature)
            for minimum, maximum, places, nomenclature in ranges
            if minimum <= target_value <= maximum
        ]
        if not matches:
            return 2

        matching_precisions = {places for places, _ in matches}
        if len(matching_precisions) == 1:
            return matching_precisions.pop()

        logger.warning(
            "Multiple active nomenclature ranges with different master-standard "
            "resolutions match torque %s; leaving certificate formatting at 2 decimals. "
            "Matched standards: %s",
            target_value,
            [nomenclature for _, nomenclature in matches],
        )
        return 2

    row_specs = (
        ("repeatability_data", "target"),
        ("reproducability_data", "target"),
        ("geometric_data", "target"),
        ("interface_data", "target"),
        ("loading_data", "torque"),
        ("uncertainty_data", "calibration"),
    )
    for collection_name, target_key in row_specs:
        for row in template_data.get(collection_name, []):
            precision_target = row.get("precision_target")
            if precision_target is None:
                precision_target = row.get(target_key)
            row["display_decimals"] = precision_for(precision_target)


def build_template_data(
    db: Session,
    job_id: int,
    certificate: Optional[HTWCertificate] = None,
    *,
    base_url: str | None = None,
    use_data_uris: bool = False,
) -> Dict[str, Any]:
    """
    Build full certificate template data from job and related tables.

    base_url:
        API base URL for preview.
        Example: http://localhost:8000

    use_data_uris:
        If True, embed images as data URIs for PDF generation.
        If False, use API URLs.
    """

    # ------------------------------------------------------------------
    # JOB
    # ------------------------------------------------------------------

    job = (
        db.query(HTWJob)
        .options(
            joinedload(HTWJob.equipment_rel)
            .joinedload(InwardEquipment.inward)
            .joinedload(Inward.customer),

            # Include srf join so `inward.srf.certificate_issue_name` does not trigger a lazy load
            joinedload(HTWJob.equipment_rel)
            .joinedload(InwardEquipment.inward)
            .joinedload(Inward.srf),

            joinedload(HTWJob.equipment_rel)
            .joinedload(InwardEquipment.srf_equipment),

            joinedload(HTWJob.inward_rel)
            .joinedload(Inward.customer),
            
            # Include srf join for inward_rel too
            joinedload(HTWJob.inward_rel)
            .joinedload(Inward.srf),
        )
        .filter(
            HTWJob.job_id == job_id
        )
        .first()
    )

    if not job:
        raise HTTPException(
            status_code=404,
            detail="Job not found",
        )

    equipment = job.equipment_rel
    inward = job.inward_rel

    customer = (
        inward.customer
        if inward
        else (
            equipment.inward.customer
            if equipment
            and equipment.inward
            else None
        )
    )

    if not equipment or not inward:
        raise HTTPException(
            status_code=400,
            detail="Job has no linked equipment or inward",
        )

    # RESOLUTION
    # ------------------------------------------------------------------
 
    resolution_value = (
        str(job.res_pressure)
        if job.res_pressure is not None
        else ""
    )
 
    resolution_unit = (
        (job.res_pressure_unit or "").strip()
    )
 
 

    # ------------------------------------------------------------------
    # EQUIPMENT / STANDARDS
    # ------------------------------------------------------------------

    eqp_dict = _build_equipment_dict(
        equipment
    )

    standards = _build_standards_list(
        db,
        job_id,
    )

    std_map = _map_standards_to_template(
        standards
    )

    eqp_map = _map_equipment_to_template(
        eqp_dict,
        customer,
        inward,
    )

    # Certificate-level override of the printed customer block. When the equipment
    # belongs to a dispatch batch these were seeded from the DESTINATION branch, so
    # the certificate is addressed to the branch that receives the tools.
    dispatch_helper.apply_template_overrides(eqp_map, certificate)
    # ------------------------------------------------------------------
    # CERTIFICATE DATES / NUMBER
    # ------------------------------------------------------------------

    cal_date = job.date

    cal_date_str = (
        cal_date.strftime("%d-%m-%Y")
        if cal_date
        else ""
    )

    cert_no = (
        certificate.certificate_no
        if certificate
        else _derive_certificate_no(
            eqp_dict.get("nepl_id", "")
        )
    )

    rec_cal_due = (
        certificate.recommended_cal_due_date
        if certificate
        else (
            cal_date + timedelta(days=365)
            if cal_date
            else None
        )
    )

    rec_cal_str = (
        rec_cal_due.strftime("%d-%m-%Y")
        if rec_cal_due
        else ""
    )

    # ------------------------------------------------------------------
    # CERTIFICATE DETAILS
    # ------------------------------------------------------------------
    #
    # This fetches the configurable certificate text from
    # certificate_details.
    #
    # IMPORTANT:
    # Currently this uses the first active/configured record.
    # If you later associate a certificate/job with a specific
    # certificate_details_id, replace this query with that relation.
    # ------------------------------------------------------------------

    certificate_details = (
        db.query(CertificateDetails)
        .order_by(
            CertificateDetails.certificate_details_id
        )
        .first()
    )

    if certificate_details:

        calibration_procedure = (
            certificate_details.calibration_procedure
            or ""
        )

        statement_below_signature = (
            certificate_details.statement_below_signature
            or []
        )

    else:

        calibration_procedure = ""

        statement_below_signature = []

    # ------------------------------------------------------------------
    # NORMALIZE STATEMENTS
    # ------------------------------------------------------------------
    #
    # Ensures JSONB data is always a list and sorted by "order".
    # This also protects the Jinja template from malformed data.
    # ------------------------------------------------------------------

    if not isinstance(
        statement_below_signature,
        list,
    ):
        statement_below_signature = []

    normalized_statements = []

    for item in statement_below_signature:

        if not isinstance(item, dict):
            continue

        text_value = item.get("text")

        if not text_value:
            continue

        normalized_statements.append(
            {
                "order": item.get(
                    "order",
                    0,
                ),
                "text": str(
                    text_value
                ),
            }
        )

    normalized_statements.sort(
        key=lambda item: (
            item.get("order", 0)
            if isinstance(
                item.get("order", 0),
                (int, float),
            )
            else 0
        )
    )

    # ------------------------------------------------------------------
    # TEMPLATE DATA
    # ------------------------------------------------------------------

    template_data = {

        "certificate_code": "",

        "certificate_no": cert_no,

        "calibration_date": cal_date_str,

        "nepl_id": eqp_dict.get(
            "nepl_id",
            "",
        ),

        "cal_due_date": rec_cal_str,

        "ulr_no": (
            certificate.ulr_no
            if certificate
            else ""
        ),

        # Use the timestamp recorded when the admin issued the certificate.
        # Do not substitute today's date for certificates without an issue timestamp.
        "issue_date": (
            certificate.issued_at.strftime("%d-%m-%Y")
            if certificate and certificate.issued_at
            else ""
        ),

        "field_of_parameter": (
            certificate.field_of_parameter
            if certificate
            else ""
        ),

        "item_status": (
            (
                certificate.item_status
                or "Satisfactory"
            )
            if certificate
            else "Satisfactory"
        ),

        # --------------------------------------------------------------
        # DEVICE
        # --------------------------------------------------------------

        "pressure_gauge_resolution": (
            resolution_value
        ),

        "pressure_gauge_unit": (
            resolution_unit
        ),

        "torque_range": (
            f"{job.range_min}-{job.range_max}"
            if (
                job.range_min is not None
                and job.range_max is not None
            )
            else eqp_dict.get(
                "range",
                "",
            )
        ),
        
        # ---> NEW: Add torque range unit fetched from Job or fallback to Equipment Unit
        "torque_range_unit": (
            (job.range_unit).strip()
            if getattr(job, "range_unit", None)
            else eqp_dict.get("unit", "").strip()
        ),

        # --------------------------------------------------------------
        # DYNAMIC CERTIFICATE CONFIGURATION
        # --------------------------------------------------------------

        "calibration_procedure": (
            calibration_procedure
        ),

        "statement_below_signature": (
            normalized_statements
        ),

        # --------------------------------------------------------------
        # EQUIPMENT
        # --------------------------------------------------------------

        **eqp_map,

        "device_type": (
            getattr(
                job,
                "type",
                None,
            )
            or "indicating"
        ).strip(),

        "device_classification": (
            getattr(
                job,
                "classification",
                None,
            )
            or "Type I Class C"
        ).strip(),

        # --------------------------------------------------------------
        # STANDARDS
        # --------------------------------------------------------------

        **std_map,

        # --------------------------------------------------------------
        # CALIBRATION RESULTS
        # --------------------------------------------------------------

        "repeatability_data": [],

        "reproducability_data": [],

        "geometric_data": [],

        "interface_data": [],

        "loading_data": [],

        "uncertainty_data": [],

        # --------------------------------------------------------------
        # ENVIRONMENT
        # --------------------------------------------------------------

        "temperature": "",

        "humidity": "",

        # --------------------------------------------------------------
        # SIGNATORY
        # --------------------------------------------------------------

        "authorised_signatory": (
            (
                certificate.authorised_signatory
                if certificate
                else None
            )
            or "Ramesh Ramakrishna"
        ),

        # --------------------------------------------------------------
        # UNCERTAINTY
        # --------------------------------------------------------------

        "coverage_factor_k": (
            get_active_coverage_factor_k(db)
            or 2
        ),

        # --------------------------------------------------------------
        # LAB
        # --------------------------------------------------------------

        "lab_unique_number": "",

        # --------------------------------------------------------------
        # STATEMENT OF CONFORMITY
        # --------------------------------------------------------------

        "show_statement_of_conformity_columns": (
            bool(
                getattr(
                    inward.srf,
                    "statement_of_conformity",
                    False,
                )
            )
            if inward and inward.srf
            else False
        ),

        # --------------------------------------------------------------
        # ASSETS / IMAGES
        # --------------------------------------------------------------

        **get_certificate_asset_urls(
            base_url=base_url,
            use_data_uris=use_data_uris,
        ),
    }

    # ------------------------------------------------------------------
    # REPEATABILITY / SAVED RESOLUTION VALUES
    # ------------------------------------------------------------------

    # Use saved rows from both tables to associate each displayed repeatability step
    # with the matching htw_un_resolution step_percent.
    repeatability_headers = (
        db.query(HTWRepeatability)
        .filter(HTWRepeatability.job_id == job_id)
        .all()
    )
    resolution_rows = db.execute(
        text(
            """
            SELECT id, step_percent, relative_measurement_error,
                   variation_due_to_repeatability
            FROM htw_un_resolution
            WHERE job_id = :job_id
            ORDER BY step_percent ASC, id DESC
            """
        ),
        {"job_id": job_id},
    ).mappings().all()
    resolution_lookup: Dict[float, Any] = {}
    for resolution_row in resolution_rows:
        if resolution_row["step_percent"] is None:
            continue
        resolution_key = round(float(resolution_row["step_percent"]), 2)
        # If duplicate step rows exist, retain the newest (largest id) record.
        resolution_lookup.setdefault(resolution_key, resolution_row)

    rep_data = (
        repeat_services
        .get_stored_repeatability(
            db,
            job_id,
        )
    )

    if (
        rep_data.get("status")
        == "success"
        and rep_data.get("results")
    ):

        template_data[
            "repeatability_data"
        ] = _map_repeatability(
            rep_data["results"],
            resolution_lookup,
            repeatability_headers,
        )

    # ------------------------------------------------------------------
    # REPRODUCIBILITY
    # ------------------------------------------------------------------

    repro_data = (
        repeat_services
        .get_stored_reproducibility(
            db,
            job_id,
        )
    )

    template_data[
        "reproducability_data"
    ] = _map_reproducibility(
        repro_data
    )

    # ------------------------------------------------------------------
    # OUTPUT DRIVE
    # ------------------------------------------------------------------

    out_drive = (
        repeat_services
        .get_stored_output_drive(
            db,
            job_id,
        )
    )

    template_data[
        "geometric_data"
    ] = _map_output_drive(
        out_drive
    )

    # ------------------------------------------------------------------
    # DRIVE INTERFACE
    # ------------------------------------------------------------------

    drive_int = (
        repeat_services
        .get_stored_drive_interface(
            db,
            job_id,
        )
    )

    template_data[
        "interface_data"
    ] = _map_drive_interface(
        drive_int
    )

    # ------------------------------------------------------------------
    # LOADING POINT
    # ------------------------------------------------------------------

    load_pt = (
        repeat_services
        .get_stored_loading_point(
            db,
            job_id,
        )
    )

    template_data[
        "loading_data"
    ] = _map_loading_point(
        load_pt
    )

    # ------------------------------------------------------------------
    # UNCERTAINTY BUDGET
    # ------------------------------------------------------------------

    budgets = (
        db.query(HTWUncertaintyBudget)
        .filter(HTWUncertaintyBudget.job_id == job_id)
        .order_by(HTWUncertaintyBudget.step_percent)
        .all()
    )

    # Map repeatability values by step_percent. The Section F mean error is specifically
    # sourced from HTWRepeatability.deviation_percent; corrected_mean remains the Average Xa.
    rep_lookup = {
        round(float(r.step_percent), 2): float(r.corrected_mean or 0)
        for r in repeatability_headers
        if r.step_percent is not None
    }
    deviation_percent_lookup = {
        round(float(r.step_percent), 2): _safe_float(r.deviation_percent)
        for r in repeatability_headers
        if r.step_percent is not None
    }

    template_data["uncertainty_data"] = _map_uncertainty_budget(
        budgets,
        rep_lookup,
        deviation_percent_lookup,
    )

    # Calibration result cells in Nm use the resolution of the active master
    # standard whose configured torque range covers that row's torque value.
    _attach_master_standard_precision(db, template_data)

    # ------------------------------------------------------------------
    # SAVED ISO 6789 CONFORMITY VALUES
    # ------------------------------------------------------------------

    if certificate:

        saved_perm = getattr(
            certificate,
            "permissible_deviation_iso_6789",
            None,
        )

        saved_results = getattr(
            certificate,
            "iso_6789_results",
            None,
        )

        if (
            isinstance(
                saved_perm,
                list,
            )
            and isinstance(
                saved_results,
                list,
            )
        ):

            for idx, row in enumerate(
                template_data.get(
                    "uncertainty_data",
                    [],
                )
            ):

                if (
                    idx < len(saved_perm)
                    and saved_perm[idx]
                    is not None
                ):

                    perm_value = (
                        saved_perm[idx]
                    )

                    if isinstance(
                        perm_value,
                        str,
                    ):

                        perm_value = (
                            perm_value.replace(
                                "+-",
                                "\u00b1",
                            )
                        )

                    row[
                        "permissible_deviation_iso_6789"
                    ] = perm_value

                if (
                    idx < len(saved_results)
                    and saved_results[idx]
                    is not None
                ):

                    row["result"] = (
                        saved_results[idx]
                    )

    # ------------------------------------------------------------------
    # LAB SCOPE
    # ------------------------------------------------------------------

    try:

        row = db.execute(
            text(
                """
                SELECT lab_unique_number
                FROM lab_scope
                WHERE is_active = true
                LIMIT 1
                """
            )
        ).first()

        if row and row[0]:

            template_data[
                "lab_unique_number"
            ] = str(row[0])

    except Exception:

        db.rollback()

        # Certificate rendering should continue
        # even if lab_scope schema differs.
        pass

    # ------------------------------------------------------------------
    # ENVIRONMENT DATA
    # ------------------------------------------------------------------

    try:

        from backend.services.htw.htw_job_environment_service import (
            HTWJobEnvironmentService,
        )

        env_svc = (
            HTWJobEnvironmentService(db)
        )

        pre = (
            env_svc
            ._get_by_job_and_stage(
                job_id,
                "PRE",
            )
        )

        post = (
            env_svc
            ._get_by_job_and_stage(
                job_id,
                "POST",
            )
        )

        temps = []
        hums = []

        if pre:

            temps.append(
                float(
                    pre.ambient_temperature
                    or 0
                )
            )

            hums.append(
                float(
                    pre.relative_humidity
                    or 0
                )
            )

        if post:

            temps.append(
                float(
                    post.ambient_temperature
                    or 0
                )
            )

            hums.append(
                float(
                    post.relative_humidity
                    or 0
                )
            )

        if temps:

            template_data[
                "temperature"
            ] = (
                f"{sum(temps) / len(temps):.1f}"
            )

        if hums:

            template_data[
                "humidity"
            ] = (
                f"{int(round(sum(hums) / len(hums)))}"
            )

    except Exception:

        # Environment data is optional.
        pass

    return template_data

 
# --- Certificate CRUD and workflow ---
 
def generate_certificate(db: Session, job_id: int, created_by: Optional[int] = None) -> HTWCertificate:
    """
    Step 1–2: Generate certificate (DRAFT).
    Creates htw_certificate with auto-filled data and AUTO-GENERATED ULR.
    """
    job = db.query(HTWJob).options(
    joinedload(HTWJob.equipment_rel),
    joinedload(HTWJob.inward_rel).joinedload(Inward.srf),
    joinedload(HTWJob.inward_rel).joinedload(Inward.customer),
    ).filter(HTWJob.job_id == job_id).first()
 
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
 
    job_status = (job.job_status or "").strip()
    if not job_status_allows_certificate_generation(job_status):
        raise HTTPException(status_code=400, detail=f"Job status {job_status} not allowed.")
 
    equipment = job.equipment_rel
    if not equipment:
        raise HTTPException(status_code=400, detail="Job has no equipment")

    inward = job.inward_rel
    srf = getattr(inward, "srf", None)
    customer = getattr(inward, "customer", None)

    # Which dispatch batch - and therefore which customer - owns this certificate.
    # Derived from the equipment's active batch, the same mapping the WCC and the
    # Final Inspection Report use. It is NOT a user choice: letting the engineer pick
    # a different batch could send a certificate to another branch than the WCC/FIR
    # of the very same tools.
    resolved_dispatch_id = dispatch_helper.resolve_dispatch_id(db, job.inward_eqp_id)

    # Mapped -> print the DESTINATION branch. Unmapped -> SRF, then the origin customer.
    seed_name, seed_addr = dispatch_helper.build_issue_seed(
        db, resolved_dispatch_id, origin_srf=srf, origin_customer=customer
    )
    
    # ---------------------------------------------------------
    # ULR GENERATION LOGIC (START)
    # ---------------------------------------------------------
    # 1. Get Prefix from active lab scope and trim hyphens
    scope_rec = db.query(LabScope).filter(LabScope.is_active == True).first()
    if not scope_rec or not scope_rec.lab_unique_number:
        raise HTTPException(status_code=400, detail="No active Lab Accreditation Number found in Lab Scope settings.")
    
    prefix = scope_rec.lab_unique_number.replace("-", "").strip().upper()
    year_code = str(date.today().year)[-2:]
    loc_code = "0"
    scope_flag = "F"

    # 2. Find the highest existing ULR for this year to increment
    # We use with_for_update() to lock these rows during the transaction 
    # so another system can't grab the same "highest" number.
    search_pattern = f"{prefix}{year_code}{loc_code}%"
    last_cert_with_ulr = db.query(HTWCertificate).filter(
        HTWCertificate.ulr_no.like(search_pattern)
    ).order_by(HTWCertificate.ulr_no.desc()).with_for_update().first()

    next_serial = 1
    if last_cert_with_ulr and last_cert_with_ulr.ulr_no:
        try:
            # Extract serial from CC4466240 [00000001] F 
            # (chars index 9 to 17)
            last_serial_val = int(last_cert_with_ulr.ulr_no[9:17])
            next_serial = last_serial_val + 1
        except (ValueError, IndexError):
            next_serial = 1

    generated_ulr = f"{prefix}{year_code}{loc_code}{next_serial:08d}{scope_flag}"
    # ---------------------------------------------------------
    # ULR GENERATION LOGIC (END)
    # ---------------------------------------------------------

    existing = db.query(HTWCertificate).filter(HTWCertificate.job_id == job_id).first()
 
    budgets = db.query(HTWUncertaintyBudget).filter(HTWUncertaintyBudget.job_id == job_id).order_by(HTWUncertaintyBudget.step_percent).all()
    
    # Keep the saved repeatability values aligned to uncertainty rows by step_percent.
    # corrected_mean supplies Average Xa; deviation_percent supplies Section F mean error (%).
    repeatabilities = db.query(HTWRepeatability).filter(HTWRepeatability.job_id == job_id).all()
    rep_lookup = {
        round(float(r.step_percent), 2): float(r.corrected_mean or 0)
        for r in repeatabilities
        if r.step_percent is not None
    }
    deviation_percent_lookup = {
        round(float(r.step_percent), 2): _safe_float(r.deviation_percent)
        for r in repeatabilities
        if r.step_percent is not None
    }

    mapped_uncertainty_rows = _map_uncertainty_budget(
        budgets,
        rep_lookup,
        deviation_percent_lookup,
    )
    permissible_arr = [row.get("permissible_deviation_iso_6789") for row in mapped_uncertainty_rows]
    results_arr = [row.get("result") for row in mapped_uncertainty_rows]
 
    if existing:
        if existing.status == "DRAFT":
            # If draft exists but somehow has no ULR, assign it now
            if not existing.ulr_no:
                existing.ulr_no = generated_ulr
            if not (existing.certificate_issue_name or "").strip():
                existing.certificate_issue_name = seed_name
            if not (existing.certificate_issue_adress or "").strip():
                existing.certificate_issue_adress = seed_addr
            # Snapshot the derived mapping on drafts created before it existed.
            if not existing.dispatch_id and resolved_dispatch_id:
                existing.dispatch_id = resolved_dispatch_id
            
            if getattr(existing, "permissible_deviation_iso_6789", None) is None or getattr(existing, "iso_6789_results", None) is None:
                existing.permissible_deviation_iso_6789 = permissible_arr
                existing.iso_6789_results = results_arr
            db.commit()
            db.refresh(existing)
            return existing
        raise HTTPException(status_code=400, detail=f"Certificate already exists with status {existing.status}")
 
    cert_no = _derive_certificate_no(equipment.nepl_id or "")
    cal_date = job.date or date.today()
    default_due = cal_date + timedelta(days=364)
 
    cert = HTWCertificate(
        job_id=job_id,
        inward_id=job.inward_id,
        inward_eqp_id=job.inward_eqp_id,
        certificate_no=cert_no,
        date_of_calibration=cal_date,
        ulr_no=generated_ulr, # Assigned automatically here
        field_of_parameter="Torque", # Set default parameter
        recommended_cal_due_date=default_due,
        item_status="Satisfactory",
        authorised_signatory=None,
        certificate_issue_name=seed_name,
        certificate_issue_adress=seed_addr,
        dispatch_id=resolved_dispatch_id,
        status="DRAFT",
        created_by=created_by,
        permissible_deviation_iso_6789=permissible_arr,
        iso_6789_results=results_arr,
    )
    db.add(cert)
    db.commit()
    db.refresh(cert)
    return cert
 
def update_certificate(db: Session, certificate_id: int, payload: Dict[str, Any]) -> HTWCertificate:
    """
    Step 3: Engineer/Admin updates mandatory fields.
    Only DRAFT or CREATED can be updated.
    """
    cert = db.query(HTWCertificate).filter(HTWCertificate.certificate_id == certificate_id).first()
    if not cert:
        raise HTTPException(status_code=404, detail="Certificate not found")
    if cert.status not in ("DRAFT", "CREATED", "REWORK"):
        raise HTTPException(status_code=400, detail=f"Cannot update certificate in status {cert.status}")
 
    if "ulr_no" in payload and payload["ulr_no"] is not None:
        cert.ulr_no = payload["ulr_no"]
    if "field_of_parameter" in payload and payload["field_of_parameter"] is not None:
        cert.field_of_parameter = payload["field_of_parameter"]
    if "recommended_cal_due_date" in payload and payload["recommended_cal_due_date"] is not None:
        cert.recommended_cal_due_date = payload["recommended_cal_due_date"]
    if "item_status" in payload and payload["item_status"] is not None:
        cert.item_status = payload["item_status"]
    if "certificate_issue_name" in payload:
        cert.certificate_issue_name = (payload["certificate_issue_name"] or "").strip() or None
    if "certificate_issue_adress" in payload:
        cert.certificate_issue_adress = (payload["certificate_issue_adress"] or "").strip() or None
    if cert.status == "CREATED" and "authorised_signatory" in payload and payload["authorised_signatory"] is not None:
        cert.authorised_signatory = payload["authorised_signatory"]
 
    db.commit()
    db.refresh(cert)
    return cert
 
 
def submit_for_approval(db: Session, certificate_id: int) -> HTWCertificate:
    """
    Step 4: Engineer submits for approval. DRAFT -> CREATED.
    """
    cert = db.query(HTWCertificate).filter(HTWCertificate.certificate_id == certificate_id).first()
    if not cert:
        raise HTTPException(status_code=404, detail="Certificate not found")
    if cert.status != "DRAFT":
        raise HTTPException(status_code=400, detail=f"Only DRAFT certificates can be submitted. Current: {cert.status}")
 
    if not cert.ulr_no or not cert.field_of_parameter or not cert.recommended_cal_due_date:
        raise HTTPException(status_code=400, detail="ulr_no, field_of_parameter and recommended_cal_due_date are required before submit")
 
    cert.status = "CREATED"
    db.commit()
    db.refresh(cert)
    return cert
 
 
def approve_certificate(db: Session, certificate_id: int, authorised_signatory: str, approved_by: Optional[int] = None) -> HTWCertificate:
    """
    Step 5–6: Admin approves. CREATED -> APPROVED.
    """
    cert = db.query(HTWCertificate).filter(HTWCertificate.certificate_id == certificate_id).first()
    if not cert:
        raise HTTPException(status_code=404, detail="Certificate not found")
    if cert.status != "CREATED":
        raise HTTPException(status_code=400, detail=f"Only CREATED certificates can be approved. Current: {cert.status}")
 
    cert.status = "APPROVED"
    cert.authorised_signatory = authorised_signatory
    cert.approved_by = approved_by
    cert.approved_at = datetime.utcnow()
    db.commit()
    db.refresh(cert)
    return cert
 
 
def rework_certificate(db: Session, certificate_id: int, rework_comment: str, approved_by: Optional[int] = None) -> HTWCertificate:
    """
    Admin sends certificate back for rework. CREATED -> REWORK.
    """
    cert = db.query(HTWCertificate).filter(HTWCertificate.certificate_id == certificate_id).first()
    if not cert:
        raise HTTPException(status_code=404, detail="Certificate not found")
    if cert.status != "CREATED":
        raise HTTPException(status_code=400, detail=f"Only CREATED certificates can be sent for rework. Current: {cert.status}")
    if not rework_comment or not rework_comment.strip():
        raise HTTPException(status_code=400, detail="Rework comment is required")
 
    cert.status = "REWORK"
    cert.admin_rework_comment = rework_comment.strip()
    cert.approved_by = approved_by
    cert.approved_at = None
    db.commit()
    db.refresh(cert)
    return cert
 
 
def resubmit_for_approval(db: Session, certificate_id: int) -> HTWCertificate:
    """
    Engineer resubmits after rework. REWORK -> CREATED.
    """
    cert = db.query(HTWCertificate).filter(HTWCertificate.certificate_id == certificate_id).first()
    if not cert:
        raise HTTPException(status_code=404, detail="Certificate not found")
    if cert.status != "REWORK":
        raise HTTPException(status_code=400, detail=f"Only REWORK certificates can be resubmitted. Current: {cert.status}")
 
    if not cert.ulr_no or not cert.field_of_parameter or not cert.recommended_cal_due_date:
        raise HTTPException(status_code=400, detail="ulr_no, field_of_parameter and recommended_cal_due_date are required before resubmit")
 
    cert.status = "CREATED"
    cert.admin_rework_comment = None
    db.commit()
    db.refresh(cert)
    return cert
 
 
def issue_certificate(db: Session, certificate_id: int) -> HTWCertificate:
    """
    Step 7: Issue certificate. APPROVED -> ISSUED.
    """
    cert = db.query(HTWCertificate).filter(HTWCertificate.certificate_id == certificate_id).first()
    if not cert:
        raise HTTPException(status_code=404, detail="Certificate not found")
    if cert.status != "APPROVED":
        raise HTTPException(status_code=400, detail=f"Only APPROVED certificates can be issued. Current: {cert.status}")
 
    cert.status = "ISSUED"
    cert.issued_at = datetime.utcnow()
    db.commit()
    db.refresh(cert)
    return cert
 
 
def get_certificate_by_id(db: Session, certificate_id: int) -> Optional[HTWCertificate]:
    return db.query(HTWCertificate).filter(HTWCertificate.certificate_id == certificate_id).first()
 
 
def _ensure_qr_eligible(cert: HTWCertificate) -> None:
    if cert.status not in ("APPROVED", "ISSUED"):
        raise HTTPException(
            status_code=400,
            detail=f"QR can only be generated for APPROVED or ISSUED certificates. Current: {cert.status}",
        )
 
 
def upsert_certificate_qr(db: Session, certificate_id: int, qr_image_base64: str) -> HTWCertificate:
    cert = get_certificate_by_id(db, certificate_id)
    if not cert:
        raise HTTPException(status_code=404, detail="Certificate not found")
    _ensure_qr_eligible(cert)
    # Keep QR static once generated for a certificate/equipment.
    # Subsequent requests return existing QR without modifying token/image/timestamp.
    if cert.qr_image_base64:
        if not cert.qr_token:
            cert.qr_token = secrets.token_urlsafe(24)
            db.commit()
            db.refresh(cert)
        return cert
    if not qr_image_base64 or not qr_image_base64.strip():
        raise HTTPException(status_code=400, detail="QR image payload is required")
    if not cert.qr_token:
        cert.qr_token = secrets.token_urlsafe(24)
    cert.qr_image_base64 = qr_image_base64.strip()
    cert.qr_generated_at = datetime.utcnow()
    db.commit()
    db.refresh(cert)
    return cert
 
 
def bulk_upsert_certificate_qr(db: Session, items: List[Dict[str, Any]]) -> List[HTWCertificate]:
    out: List[HTWCertificate] = []
    for item in items:
        out.append(upsert_certificate_qr(db, item["certificate_id"], item["qr_image_base64"]))
    return out
 
 
def get_certificate_by_qr_token(db: Session, qr_token: str) -> Optional[HTWCertificate]:
    return db.query(HTWCertificate).filter(HTWCertificate.qr_token == qr_token).first()
 
 
def get_calibration_status(cert: HTWCertificate) -> str:
    if not cert.recommended_cal_due_date:
        return "Due date not available"
    today = date.today()
    if cert.recommended_cal_due_date < today:
        return "Calibration overdue"
    return "Calibration valid"
 
 
def _sanitize_filename_part(value: str) -> str:
    """Replace characters invalid in filenames with underscore; collapse spaces."""
    if not value or not isinstance(value, str):
        return "Unknown"
    invalid = r'/\:*?"<>|'
    s = value.strip()
    for c in invalid:
        s = s.replace(c, "_")
    s = "_".join(s.split())  # collapse whitespace to single underscore
    return s or "Unknown"
 
 
def get_certificate_pdf_filename(db: Session, certificate_id: int) -> str:
    """
    Return PDF filename as EquipmentType_Model_SerialNumber.pdf using the certificate's equipment.
    Falls back to certificate_no or cert_{id} if equipment is missing.
    """
    cert = get_certificate_by_id(db, certificate_id)
    if not cert:
        return f"cert_{certificate_id}.pdf"
    job = (
        db.query(HTWJob)
        .options(joinedload(HTWJob.equipment_rel))
        .filter(HTWJob.job_id == cert.job_id)
        .first()
    )
    if job and job.equipment_rel:
        eq = job.equipment_rel
        equipment_type = _sanitize_filename_part(eq.material_description)
        model = _sanitize_filename_part(eq.model)
        serial = _sanitize_filename_part(eq.serial_no)
        return f"{equipment_type}_{model}_{serial}.pdf"
    safe = (cert.certificate_no or f"cert_{certificate_id}").replace("/", "-").replace("\\", "-")
    return f"{safe}.pdf"
 
 
def list_certificates(
    db: Session,
    job_id: Optional[int] = None,
    inward_id: Optional[int] = None,
    status: Optional[str] = None,
) -> List[HTWCertificate]:
    # We use joinedload to ensure the 'inward' and 'equipment' relationships 
    # are fetched in a single SQL query.
    # Note: Ensure HTWCertificate has a relationship named 'inward_rel' or 'inward'
    q = db.query(HTWCertificate).options(
        joinedload(HTWCertificate.inward_rel),    # This allows us to get srf_no
        joinedload(HTWCertificate.inward_eqp_rel) # This allows us to get nepl_id/material
    )
    
    if job_id:
        q = q.filter(HTWCertificate.job_id == job_id)
    if inward_id:
        q = q.filter(HTWCertificate.inward_id == inward_id)
    if status:
        q = q.filter(HTWCertificate.status == status)
        
    return q.order_by(HTWCertificate.created_at.desc()).all()
 
 
def list_certificates_with_context(
    db: Session,
    job_id: Optional[int] = None,
    inward_id: Optional[int] = None,
    status: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """List certificates with srf_no, nepl_id, material_description for SRF grouping."""
    certs = list_certificates(db, job_id=job_id, inward_id=inward_id, status=status)
    result = []
    for c in certs:
        srf_no = None
        nepl_id = None
        material_description = None
        if c.inward_id:
            inward = db.query(Inward).filter(Inward.inward_id == c.inward_id).first()
            if inward:
                srf_no = str(inward.srf_no) if inward.srf_no else None
        if c.inward_eqp_id:
            eq = db.query(InwardEquipment).filter(InwardEquipment.inward_eqp_id == c.inward_eqp_id).first()
            if eq:
                nepl_id = eq.nepl_id
                material_description = eq.material_description
        result.append({
            "certificate_id": c.certificate_id,
            "job_id": c.job_id,
            "inward_id": c.inward_id,
            "inward_eqp_id": c.inward_eqp_id,
            "certificate_no": c.certificate_no,
            "date_of_calibration": c.date_of_calibration,
            "ulr_no": c.ulr_no,
            "field_of_parameter": c.field_of_parameter,
            "recommended_cal_due_date": c.recommended_cal_due_date,
            "item_status": c.item_status or "Satisfactory",
            "authorised_signatory": c.authorised_signatory,
            "status": c.status,
            "created_by": c.created_by,
            "created_at": c.created_at,
            "approved_by": c.approved_by,
            "approved_at": c.approved_at,
            "issued_at": c.issued_at,
            "srf_no": srf_no,
            "nepl_id": nepl_id,
            "material_description": material_description,
        })
    return result
 
 
def list_certificates_for_customer(db: Session, customer_id: int) -> List[HTWCertificate]:
    """List ISSUED certificates a customer may see.

    Dispatch-aware: a branch gets the certificates of the batches dispatched to it,
    and the branch that sent the inward out gets every certificate of that inward.
    Certificates with no batch keep going to the origin customer, so pre-release data
    is unaffected.
    """
    return (
        db.query(HTWCertificate)
        .join(Inward, HTWCertificate.inward_id == Inward.inward_id)
        .filter(dispatch_helper.certificate_visibility_condition(db, customer_id))
        .filter(HTWCertificate.status == "ISSUED")
        .order_by(HTWCertificate.created_at.desc())
        .all()
    )
 
 
def get_certificate_for_customer(db: Session, certificate_id: int, customer_id: int) -> Optional[HTWCertificate]:
    """Get a certificate by ID only if this customer may see it and it is ISSUED."""
    cert = (
        db.query(HTWCertificate)
        .join(Inward, HTWCertificate.inward_id == Inward.inward_id)
        .filter(HTWCertificate.certificate_id == certificate_id)
        .filter(dispatch_helper.certificate_visibility_condition(db, customer_id))
        .filter(HTWCertificate.status == "ISSUED")
        .first()
    )
    return cert
 
 
def _build_dispatch_meta_map(db: Session, eqp_ids: List[int]) -> Dict[int, Dict[str, Any]]:
    """inward_eqp_id -> the active dispatch batch that owns it.

    One query for every equipment on the page, so the certificate list can show the
    destination branch without an N+1.
    """
    if not eqp_ids:
        return {}
    rows = (
        db.query(
            DispatchBatchItem.inward_eqp_id,
            DispatchBatch.dispatch_id,
            DispatchBatch.batch_no,
            DispatchBatch.dispatched_to_customer_id,
        )
        .join(DispatchBatch, DispatchBatch.dispatch_id == DispatchBatchItem.dispatch_id)
        .filter(
            DispatchBatchItem.inward_eqp_id.in_(eqp_ids),
            DispatchBatchItem.is_active.is_(True),
            DispatchBatch.status != "CANCELLED",
        )
        .all()
    )
    if not rows:
        return {}

    customer_ids = {r[3] for r in rows if r[3]}
    customers = (
        db.query(Customer).filter(Customer.customer_id.in_(customer_ids)).all()
        if customer_ids
        else []
    )
    customer_map = {c.customer_id: c for c in customers}

    out: Dict[int, Dict[str, Any]] = {}
    for eqp_id, dispatch_id, batch_no, dest_id in rows:
        dest = customer_map.get(dest_id)
        location = (getattr(dest, "location_name", None) or "").strip() if dest else ""
        name = (getattr(dest, "customer_details", None) or "").strip() if dest else ""
        out[eqp_id] = {
            "dispatch_id": dispatch_id,
            "batch_no": batch_no,
            "dispatched_to_customer_id": dest_id,
            "dispatched_to_name": name,
            "dispatched_to_label": f"{name} - {location}" if location else name,
        }
    return out


def list_srf_groups_with_eligible_equipment(
    db: Session,
    skip: int = 0,
    limit: int = 100,
    search: Optional[str] = None,
    inward_id: Optional[int] = None,
    status: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    is_htw: Optional[bool] = None
) -> Dict[str, Any]:
    """
    List SRFs (inwards) with equipments eligible for certificate.
    ENTERPRISE OPTIMIZED: Strict DB-Level Filtering and Pagination.
    """
    
    # 1. Pre-fetch valid equipment types from config to prevent slow JOINs
    flow_configs = db.query(EquipmentFlowConfig.equipment_type).filter(EquipmentFlowConfig.is_active == True).all()
    valid_types = [c[0].strip().lower() for c in flow_configs if c[0]]

    if not valid_types:
        return {"total_count": 0, "items": []}

    eligible_statuses = ["calibrated", "completed - oot", "completed"]

    # 2. FAST BASE QUERY: Join all necessary tables to filter properly
    base_query = db.query(Inward.inward_id).join(
        InwardEquipment, Inward.inward_id == InwardEquipment.inward_id
    ).join(
        HTWJob, InwardEquipment.inward_eqp_id == HTWJob.inward_eqp_id
    ).outerjoin(
        HTWCertificate, HTWJob.job_id == HTWCertificate.job_id
    ).filter(
        Inward.is_draft.is_(False),
        func.lower(func.trim(HTWJob.job_status)).in_(eligible_statuses),
        func.lower(func.trim(InwardEquipment.material_description)).in_(valid_types)
    )

    # Apply strict database filters
    if inward_id:
        base_query = base_query.filter(Inward.inward_id == inward_id)

    if status:
        base_query = base_query.filter(HTWCertificate.status == status)

    if start_date:
        base_query = base_query.filter(HTWCertificate.date_of_calibration >= start_date)
        
    if end_date:
        base_query = base_query.filter(HTWCertificate.date_of_calibration <= f"{end_date} 23:59:59")

    if search:
        search_term = f"%{search}%"
        base_query = base_query.filter(
            or_(
                Inward.srf_no.ilike(search_term),
                Inward.customer_details.ilike(search_term),
                Inward.customer_dc_no.ilike(search_term),
                InwardEquipment.nepl_id.ilike(search_term),
                HTWCertificate.certificate_no.ilike(search_term),
                HTWCertificate.ulr_no.ilike(search_term)
            )
        )

    # 3. GET EXACT TOTAL COUNT (Extremely fast distinct count)
    total_count = base_query.distinct().count()

    if total_count == 0:
        return {"total_count": 0, "items": []}

    # 4. GET PAGINATED INWARD IDs
    paginated_ids_query = (
        base_query.distinct()
        .order_by(Inward.inward_id.desc())
        .offset(skip)
        .limit(limit)
    )
    paginated_inward_ids = [row[0] for row in paginated_ids_query.all()]

    if not paginated_inward_ids:
        return {"total_count": total_count, "items": []}

    # 5. FETCH RICH DATA ONLY FOR THE PAGINATED IDs (Eliminates N+1)
    inwards = (
        db.query(Inward)
        .options(selectinload(Inward.equipments))
        .filter(Inward.inward_id.in_(paginated_inward_ids))
        .order_by(Inward.inward_id.desc())
        .all()
    )

    eqp_ids = []
    for inward in inwards:
        if inward.equipments:
            eqp_ids.extend([eq.inward_eqp_id for eq in inward.equipments])

    jobs = db.query(HTWJob).filter(HTWJob.inward_eqp_id.in_(eqp_ids)).all()
    job_by_eqp = {j.inward_eqp_id: j for j in jobs}
    job_ids = [j.job_id for j in jobs]

    certs = db.query(HTWCertificate).filter(HTWCertificate.job_id.in_(job_ids)).all() if job_ids else []
    cert_by_job = {c.job_id: c for c in certs}

    # Destination branch of every equipment that already sits in a dispatch batch.
    dispatch_meta = _build_dispatch_meta_map(db, eqp_ids)

    # 6. ASSEMBLE THE JSON PAYLOAD (Re-enforce filters to prune siblings)
    result = []
    for i in inwards:
        eligible = []
        for eq in (i.equipments or []):
            eq_desc = (eq.material_description or "").strip().lower()
            if eq_desc not in valid_types:
                continue

            job = job_by_eqp.get(eq.inward_eqp_id)
            if not job:
                continue
            
            job_status_lower = (job.job_status or "").strip().lower()
            if job_status_lower not in eligible_statuses:
                continue
                
            cert = cert_by_job.get(job.job_id)
            
            # STRICT TAB/DATE FILTERING: Hide siblings inside the SRF that don't belong in this Tab
            if status and getattr(cert, "status", None) != status:
                continue
            
            cal_date = getattr(cert, "date_of_calibration", None)
            if start_date or end_date:
                if not cal_date:
                    continue
                c_date_str = cal_date.strftime("%Y-%m-%d") if hasattr(cal_date, "strftime") else str(cal_date)[:10]
                if start_date and c_date_str < start_date:
                    continue
                if end_date and c_date_str > end_date:
                    continue
            
            job_cal_date = getattr(job, "date", None)
            
            dmeta = dispatch_meta.get(eq.inward_eqp_id) or {}

            eligible.append({
                "inward_eqp_id": eq.inward_eqp_id,
                "dispatch_id": dmeta.get("dispatch_id"),
                "batch_no": dmeta.get("batch_no"),
                "dispatched_to_customer_id": dmeta.get("dispatched_to_customer_id"),
                "dispatched_to_label": dmeta.get("dispatched_to_label"),
                "nepl_id": eq.nepl_id or "",
                "material_description": eq.material_description or "",
                "make": eq.make or "",
                "model": eq.model or "",
                "serial_no": eq.serial_no or "",
                "job_id": job.job_id,
                "job_status": job.job_status or "",
                "calibration_date": job_cal_date.isoformat() if job_cal_date else None,
                "certificate": {
                    "certificate_id": cert.certificate_id,
                    "certificate_no": getattr(cert, "certificate_no", ""),
                    "date_of_calibration": cert.date_of_calibration.isoformat() if getattr(cert, "date_of_calibration", None) else None,
                    "ulr_no": getattr(cert, "ulr_no", ""),
                    "status": getattr(cert, "status", ""),
                    "job_id": getattr(cert, "job_id", None),
                    "inward_id": getattr(cert, "inward_id", None),
                    "inward_eqp_id": getattr(cert, "inward_eqp_id", None),
                    "field_of_parameter": getattr(cert, "field_of_parameter", ""),
                    "recommended_cal_due_date": cert.recommended_cal_due_date.isoformat() if getattr(cert, "recommended_cal_due_date", None) else None,
                    "item_status": getattr(cert, "item_status", None) or "Satisfactory",
                    "certificate_issue_name": getattr(cert, "certificate_issue_name", None),
                    "certificate_issue_adress": getattr(cert, "certificate_issue_adress", None),
                    "dispatch_id": getattr(cert, "dispatch_id", None) or dmeta.get("dispatch_id"),
                    "batch_no": dmeta.get("batch_no"),
                    "dispatched_to_customer_id": dmeta.get("dispatched_to_customer_id"),
                    "dispatched_to_label": dmeta.get("dispatched_to_label"),
                    "authorised_signatory": getattr(cert, "authorised_signatory", ""),
                    "admin_rework_comment": getattr(cert, "admin_rework_comment", None) or "",
                    "qr_token": getattr(cert, "qr_token", None),
                    "qr_image_base64": getattr(cert, "qr_image_base64", None),
                    "qr_generated_at": cert.qr_generated_at.isoformat() if getattr(cert, "qr_generated_at", None) else None,
                } if cert else None,
            })
        
        if eligible:
            result.append({
                "inward_id": i.inward_id,
                "srf_no": str(i.srf_no) if i.srf_no else "",
                "customer_details": i.customer_details or "",
                "customer_dc_no": i.customer_dc_no or "",
                "total_equipment_count": len(i.equipments or []),
                "equipments": eligible,
            })

    result_lookup = {r["inward_id"]: r for r in result}
    sorted_result = [result_lookup[inw_id] for inw_id in paginated_inward_ids if inw_id in result_lookup]

    return {
        "total_count": total_count,
        "items": sorted_result
    }

def _own_certificate_ids(db: Session, customer_id: int) -> Set[int]:
    """certificate_ids that were dispatched TO this customer (drives the highlight)."""
    rows = (
        db.query(HTWCertificate.certificate_id)
        .join(Inward, HTWCertificate.inward_id == Inward.inward_id)
        .filter(dispatch_helper.certificate_is_own_condition(db, customer_id))
        .all()
    )
    return {r[0] for r in rows}


def _own_eqp_ids(db: Session, customer_id: int) -> Set[int]:
    """inward_eqp_ids whose active dispatch batch targets this customer.

    Used for the manually uploaded certificates, which have no certificate row.
    """
    rows = (
        db.query(DispatchBatchItem.inward_eqp_id)
        .join(DispatchBatch, DispatchBatch.dispatch_id == DispatchBatchItem.dispatch_id)
        .filter(
            DispatchBatchItem.is_active.is_(True),
            DispatchBatch.status != "CANCELLED",
            DispatchBatch.dispatched_to_customer_id == customer_id,
        )
        .all()
    )
    return {r[0] for r in rows}


def _portal_dispatch_labels(db: Session, eqp_ids: List[int]) -> Dict[int, Dict[str, Any]]:
    """inward_eqp_id -> {dispatch_id, batch_no, dispatched_to_label} for portal rows."""
    return _build_dispatch_meta_map(db, [e for e in eqp_ids if e])


def _portal_external_uploads(db: Session, customer_id: int):
    """Manually uploaded certificates this customer may see (dispatch-aware)."""
    return (
        db.query(ExternalUpload, InwardEquipment, Inward)
        .join(InwardEquipment, ExternalUpload.inward_eqp_id == InwardEquipment.inward_eqp_id)
        .join(Inward, InwardEquipment.inward_id == Inward.inward_id)
        .filter(ExternalUpload.certificate_file_url != None)
        # eqp_id / stored_dispatch_id are REQUIRED here. This query has no
        # `certificate` table, so the default (which reads certificate.inward_eqp_id
        # and certificate.dispatch_id) would drag `certificate` into the subquery's
        # own FROM and PostgreSQL would raise CardinalityViolation.
        .filter(
            dispatch_helper.certificate_visibility_condition(
                db,
                customer_id,
                eqp_id=InwardEquipment.inward_eqp_id,
                stored_dispatch_id=None,
            )
        )
        .all()
    )


def get_customer_portal_certificates(db: Session, customer_id: int):
    logger.info(f"--- START get_customer_portal_certificates for customer_id: {customer_id} ---")

    # A branch sees the certificates of the batches dispatched to it; the branch that
    # sent the inward out sees every certificate of that inward. Certificates with no
    # batch fall back to the origin customer, so pre-release data is unaffected.
    system_certs = (
        db.query(HTWCertificate)
        .join(Inward, HTWCertificate.inward_id == Inward.inward_id)
        .filter(dispatch_helper.certificate_visibility_condition(db, customer_id))
        .filter(HTWCertificate.status == "ISSUED")
        .all()
    )
    logger.info(f"System Certs Found: {len(system_certs)}")

    manual_uploads = _portal_external_uploads(db, customer_id)
    logger.info(f"Manual Uploads Found: {len(manual_uploads)}")

    own_cert_ids = _own_certificate_ids(db, customer_id)
    own_eqp_ids = _own_eqp_ids(db, customer_id)
    labels = _portal_dispatch_labels(
        db,
        [c.inward_eqp_id for c in system_certs]
        + [u.inward_eqp_id for u, _eqp, _inward in manual_uploads],
    )

    results = []
    for cert in system_certs:
        meta = labels.get(cert.inward_eqp_id) or {}
        # Not highlighted when it went on to another branch - still fully downloadable.
        dispatched_to_me = cert.certificate_id in own_cert_ids or (
            cert.inward_eqp_id in own_eqp_ids
        )
        results.append({
            "certificate_id": cert.certificate_id,
            "job_id": cert.job_id,
            "inward_id": cert.inward_id,
            "certificate_no": cert.certificate_no,
            "date_of_calibration": cert.date_of_calibration,
            "ulr_no": cert.ulr_no,
            "recommended_cal_due_date": cert.recommended_cal_due_date,
            "customer_dc_no": cert.inward_id,
            "is_external": False,
            "status": cert.status,
            "dispatch_id": cert.dispatch_id or meta.get("dispatch_id"),
            "batch_no": meta.get("batch_no"),
            "dispatched_to_label": meta.get("dispatched_to_label"),
            "dispatched_to_me": dispatched_to_me,
        })

    for upload, eqp, inward in manual_uploads:
        meta = labels.get(upload.inward_eqp_id) or {}
        dispatched_to_me = bool(meta) and upload.inward_eqp_id in own_eqp_ids
        if not meta:
            dispatched_to_me = inward.customer_id == customer_id
        results.append({
            "certificate_id": f"ext_{upload.id}",
            "job_id": inward.inward_id,
            "inward_id": inward.inward_id,
            "certificate_no": upload.certificate_file_name or "Manual Upload",
            "date_of_calibration": eqp.created_at,
            "ulr_no": "—",
            "recommended_cal_due_date": None,
            "customer_dc_no": inward.customer_dc_no or inward.inward_id,
            "is_external": True,
            "certificate_file_url": upload.certificate_file_url,
            "certificate_file_name": upload.certificate_file_name,
            "status": "ISSUED",
            "dispatch_id": meta.get("dispatch_id"),
            "batch_no": meta.get("batch_no"),
            "dispatched_to_label": meta.get("dispatched_to_label"),
            "dispatched_to_me": dispatched_to_me,
        })

    logger.info(f"Total Results for Portal: {len(results)}")
    return results


def get_portal_certificates_combined(db: Session, customer_id: int):
    logger.info(f"--- START get_portal_certificates_combined for customer_id: {customer_id} ---")

    system_certs = (
        db.query(HTWCertificate, Inward.customer_dc_no, InwardEquipment.nepl_id)
        .join(Inward, HTWCertificate.inward_id == Inward.inward_id)
        .join(InwardEquipment, HTWCertificate.inward_eqp_id == InwardEquipment.inward_eqp_id)
        .filter(dispatch_helper.certificate_visibility_condition(db, customer_id))
        .filter(HTWCertificate.status == "ISSUED")
        .all()
    )
    logger.info(f"System Certs Found: {len(system_certs)}")

    manual_uploads = _portal_external_uploads(db, customer_id)
    logger.info(f"Manual Uploads Found: {len(manual_uploads)}")

    own_cert_ids = _own_certificate_ids(db, customer_id)
    own_eqp_ids = _own_eqp_ids(db, customer_id)
    labels = _portal_dispatch_labels(
        db,
        [c.inward_eqp_id for c, _dc, _nepl in system_certs]
        + [u.inward_eqp_id for u, _e, _i in manual_uploads],
    )

    combined_results = []
    for cert, dc_no, nepl_id in system_certs:
        meta = labels.get(cert.inward_eqp_id) or {}
        dispatched_to_me = cert.certificate_id in own_cert_ids or (
            cert.inward_eqp_id in own_eqp_ids
        )
        combined_results.append({
            "certificate_id": cert.certificate_id,
            "job_id": cert.job_id,
            "inward_id": cert.inward_id,
            "inward_eqp_id": cert.inward_eqp_id,
            "nepl_id": nepl_id,
            "certificate_no": cert.certificate_no,
            "date_of_calibration": cert.date_of_calibration.isoformat() if cert.date_of_calibration else None,
            "ulr_no": cert.ulr_no,
            "field_of_parameter": cert.field_of_parameter,
            "recommended_cal_due_date": cert.recommended_cal_due_date.isoformat() if cert.recommended_cal_due_date else None,
            "status": cert.status,
            "customer_dc_no": dc_no or str(cert.inward_id),
            "is_external": False,
            "dispatch_id": cert.dispatch_id or meta.get("dispatch_id"),
            "batch_no": meta.get("batch_no"),
            "dispatched_to_label": meta.get("dispatched_to_label"),
            "dispatched_to_me": dispatched_to_me,
        })

    for upload, eqp, inward in manual_uploads:
        meta = labels.get(upload.inward_eqp_id) or {}
        dispatched_to_me = (
            upload.inward_eqp_id in own_eqp_ids if meta else inward.customer_id == customer_id
        )
        combined_results.append({
            "certificate_id": f"ext_{upload.id}",
            "job_id": inward.inward_id,
            "inward_id": inward.inward_id,
            "inward_eqp_id": upload.inward_eqp_id,
            "nepl_id": eqp.nepl_id,
            "certificate_no": upload.certificate_file_name or "Manual Certificate",
            "date_of_calibration": upload.created_at.isoformat() if upload.created_at else None,
            "ulr_no": "—",
            "field_of_parameter": "—",
            "recommended_cal_due_date": None,
            "status": "ISSUED",
            "customer_dc_no": inward.customer_dc_no or str(inward.inward_id),
            "is_external": True,
            "certificate_file_url": upload.certificate_file_url,
            "certificate_file_name": upload.certificate_file_name,
            "dispatch_id": meta.get("dispatch_id"),
            "batch_no": meta.get("batch_no"),
            "dispatched_to_label": meta.get("dispatched_to_label"),
            "dispatched_to_me": dispatched_to_me,
        })

    combined_results.sort(key=lambda x: x['date_of_calibration'] or '', reverse=True)
    logger.info(f"Total Results: {len(combined_results)}")
    return combined_results


def _certificates_with_external_rows(
    db: Session,
    skip: int = 0,
    limit: Optional[int] = None,
    search: Optional[str] = None,
    customer_id: Optional[int] = None,
    status: Optional[str] = None,
    exclude_external: bool = False
) -> Tuple[int, List[Dict[str, Any]]]:
    """Build the certificate rows + the total, shared by both public wrappers.

    Customer rows are segregated by dispatch batch, so a branch only receives the
    certificates of the equipments dispatched to it (plus, for the branch that sent
    the inward out, the rest of that inward's certificates).
    """
    query = db.query(
        HTWCertificate,
        Inward.customer_dc_no,
        Inward.srf_no,
        InwardEquipment.nepl_id,
        InwardEquipment.material_description
    ).join(
        Inward, HTWCertificate.inward_id == Inward.inward_id
    ).join(
        InwardEquipment, HTWCertificate.inward_eqp_id == InwardEquipment.inward_eqp_id
    )

    if customer_id:
        query = query.filter(dispatch_helper.certificate_visibility_condition(db, customer_id))

    if status:
        query = query.filter(HTWCertificate.status == status)

    if search:
        term = f"%{search}%"
        query = query.filter(
            or_(
                Inward.srf_no.ilike(term),
                Inward.customer_dc_no.ilike(term),
                InwardEquipment.nepl_id.ilike(term),
                HTWCertificate.certificate_no.ilike(term),
                HTWCertificate.ulr_no.ilike(term),
            )
        )

    total_count = query.distinct().count()
    rows_query = query.order_by(HTWCertificate.certificate_id.desc())
    if limit is not None:
        rows_query = rows_query.offset(skip).limit(limit)
    rows = rows_query.all()

    labels = _portal_dispatch_labels(db, [cert.inward_eqp_id for cert, *_ in rows])
    own_cert_ids = _own_certificate_ids(db, customer_id) if customer_id else set()

    results = []
    for cert, dc_no, srf_no, nepl_id, mat_desc in rows:
        meta = labels.get(cert.inward_eqp_id) or {}
        results.append({
            "certificate_id": cert.certificate_id,
            "job_id": cert.job_id,
            "inward_id": cert.inward_id,
            "inward_eqp_id": cert.inward_eqp_id,
            "certificate_no": cert.certificate_no,
            "date_of_calibration": cert.date_of_calibration,
            "ulr_no": cert.ulr_no,
            "field_of_parameter": cert.field_of_parameter,
            "recommended_cal_due_date": cert.recommended_cal_due_date,
            "item_status": cert.item_status,
            "authorised_signatory": cert.authorised_signatory,
            "certificate_issue_name": cert.certificate_issue_name,
            "certificate_issue_adress": cert.certificate_issue_adress,
            "dispatch_id": cert.dispatch_id or meta.get("dispatch_id"),
            "status": cert.status,
            "customer_dc_no": dc_no or str(cert.inward_id),
            "srf_no": str(srf_no) if srf_no else None,
            "nepl_id": nepl_id,
            "material_description": mat_desc,
            "batch_no": meta.get("batch_no"),
            "dispatched_to_label": meta.get("dispatched_to_label"),
            "dispatched_to_me": cert.certificate_id in own_cert_ids if customer_id else True,
            "is_external": False
        })

    if not exclude_external:
        manual_cert_query = (
            db.query(ExternalUpload, InwardEquipment, Inward)
            .join(
                InwardEquipment,
                ExternalUpload.inward_eqp_id == InwardEquipment.inward_eqp_id
            )
            .join(
                Inward,
                InwardEquipment.inward_id == Inward.inward_id
            )
        )

        if customer_id:
            # Same rule as _portal_external_uploads: no `certificate` table here.
            manual_cert_query = manual_cert_query.filter(
                dispatch_helper.certificate_visibility_condition(
                    db,
                    customer_id,
                    eqp_id=InwardEquipment.inward_eqp_id,
                    stored_dispatch_id=None,
                )
            )

        manual_cert_query = manual_cert_query.filter(
            ExternalUpload.certificate_file_url.isnot(None)
        )

        manual_cert = manual_cert_query.all()
        total_count += len(manual_cert)

        own_eqp_ids = _own_eqp_ids(db, customer_id) if customer_id else set()

        for upload, eqp, inward in manual_cert:
            results.append({
                "certificate_id": f"ext_{upload.id}",
                "job_id": inward.inward_id,
                "inward_id": inward.inward_id,
                "inward_eqp_id": upload.inward_eqp_id,
                "certificate_no": upload.certificate_file_name or "Manual Certificate",
                "date_of_calibration": upload.created_at,
                "ulr_no": "—",
                "field_of_parameter": "—",
                "recommended_cal_due_date": None,
                "status": "ISSUED",
                "customer_dc_no": inward.customer_dc_no or str(inward.inward_id),
                "srf_no": str(inward.srf_no) if inward.srf_no else None,
                "nepl_id": eqp.nepl_id,
                "material_description": eqp.material_description,
                "dispatched_to_me": (
                    upload.inward_eqp_id in own_eqp_ids if customer_id else True
                ),
                "is_external": True,
                "certificate_file_url": upload.certificate_file_url,
                "certificate_file_name": upload.certificate_file_name,
            })

    return total_count, results


def list_certificates_with_external(
    db: Session,
    customer_id: Optional[int] = None,
    status: Optional[str] = None,
    exclude_external: bool = False,
    skip: int = 0,
    limit: Optional[int] = None,
    search: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Certificate list as a FLAT LIST - the original contract.

    `customer_routes.get_customer_certificates` iterates this directly
    (`sum(1 for x in results if not x.get("is_external"))`), so it must stay a list.
    Do not change the return type without updating that caller.
    """
    _total, rows = _certificates_with_external_rows(
        db,
        skip=skip,
        limit=limit,
        search=search,
        customer_id=customer_id,
        status=status,
        exclude_external=exclude_external,
    )
    return rows


def list_certificates_with_external_paginated(
    db: Session,
    skip: int = 0,
    limit: int = 100,
    search: Optional[str] = None,
    customer_id: Optional[int] = None,
    status: Optional[str] = None,
    exclude_external: bool = False
) -> Dict[str, Any]:
    """Same rows, as {total_count, items} for PaginatedCertificateResponse.

    This is the one the staff certificate list (`GET /certificates/`) needs.
    """
    total_count, rows = _certificates_with_external_rows(
        db,
        skip=skip,
        limit=limit,
        search=search,
        customer_id=customer_id,
        status=status,
        exclude_external=exclude_external,
    )
    return {"total_count": total_count, "items": rows}