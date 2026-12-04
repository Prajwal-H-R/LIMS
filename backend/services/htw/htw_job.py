from decimal import Decimal
import re
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from backend.models.htw.htw_job import HTWJob
from backend.schemas.htw.htw_job import HTWJobCreate, HTWJobUpdate
from backend.services.htw.htw_job_standard_selection import auto_select_standards_for_job


# --- 1. Validation Functions ---
def validate_all_standards_present(db: Session):
    """
    Checks if required reference tables have data.
    Raises 400 if tables are empty, preventing job creation.
    """
    # List of tables that MUST have data
    required_tables = {
        "htw_cmc_reference": "Hydraulic CMC Backup data",
        "htw_const_coverage_factor": "Coverage Factor (k)",
        "htw_manufacturer_spec": "Manufacturer Specifications",
        "htw_master_standard": "Master Standard Details",
        "htw_max_val_measure_err": "Max Val of Measurement Error",
        "htw_nomenclature_range": "Nomenclature Range",
        "htw_pressure_gauge_resolution": "Resolution of Pressure Gauge",
        "htw_standard_uncertainty_reference": "Interpolation Ranges",
        "htw_t_distribution": "Student t Table",
        "htw_un_pg_master": "Uncertainty of Pressure Gauge (Un-PG)",
        "htw_tool_type": "Tool Type",
        "htw_environment_config": "Environment Configuration"  # ✅ Added Environment Config to required tables
    }

    empty_tables = []

    # Check each table
    for table in required_tables:
        query = text(f"SELECT EXISTS (SELECT 1 FROM {table} LIMIT 1)")
        try:
            has_data = db.execute(query).scalar()
            if not has_data:
                empty_tables.append(required_tables[table])
        except Exception:
            empty_tables.append(required_tables[table])

    if empty_tables:
        print(f"--- DEBUG: Job Creation Blocked. Missing data in: {empty_tables} ---")
        raise HTTPException(
            status_code=400,
            detail={
                "error_code": "MISSING_STANDARDS",
                "message": "Required reference standards are missing.",
                "missing_tables": empty_tables
            }
        )

    return True


def validate_uncertainty_torque_conflicts(db: Session):
    """
    Checks if 2 or more active records in htw_standard_uncertainty_reference
    share the same applied_torque value (across all torque_nm groups).
    Raises 400 if duplicate active applied_torque records exist, preventing calculation conflicts.
    """
    conflict_query = text("""
        SELECT
            id,
            torque_nm,
            applied_torque,
            indicated_torque,
            valid_from,
            valid_upto
        FROM htw_standard_uncertainty_reference
        WHERE is_active = TRUE
          AND applied_torque IN (
              SELECT applied_torque
              FROM htw_standard_uncertainty_reference
              WHERE is_active = TRUE
              GROUP BY applied_torque
              HAVING COUNT(*) > 1
          )
        ORDER BY applied_torque ASC, torque_nm ASC, id ASC
    """)

    rows = db.execute(conflict_query).fetchall()
    if not rows:
        return True

    grouped = {}
    for row in rows:
        normalized_applied = Decimal(str(row.applied_torque)).quantize(Decimal("0.0001"))
        key = str(normalized_applied)

        if key not in grouped:
            grouped[key] = {
                "applied_torque": float(normalized_applied),
                "applied_torque_display": key,
                "active_count": 0,
                "torque_groups": [],
                "records": [],
            }

        grouped[key]["active_count"] += 1
        torque_group = int(row.torque_nm)
        if torque_group not in grouped[key]["torque_groups"]:
            grouped[key]["torque_groups"].append(torque_group)

        grouped[key]["records"].append({
            "id": row.id,
            "torque_nm": torque_group,
            "applied_torque": float(normalized_applied),
            "indicated_torque": float(Decimal(str(row.indicated_torque)).quantize(Decimal("0.0001"))),
            "valid_from": row.valid_from.isoformat() if hasattr(row.valid_from, "isoformat") else str(row.valid_from),
            "valid_upto": row.valid_upto.isoformat() if hasattr(row.valid_upto, "isoformat") else str(row.valid_upto),
        })

    conflicts = list(grouped.values())
    print(f"--- DEBUG: Job Creation/Update Blocked. Duplicate active applied_torque in Interpolation Ranges: {conflicts} ---")
    raise HTTPException(
        status_code=400,
        detail={
            "error_code": "DUPLICATE_UNCERTAINTY_TORQUE",
            "message": (
                "2 or more records with the same Applied Torque are currently enabled in Interpolation Ranges. "
                "This creates a conflict in calculation — please enable only one record per Applied Torque before proceeding."
            ),
            "conflicts": conflicts,
        }
    )


# --- 2. Helper Functions ---
def parse_range_string(range_str: str):
    if not range_str:
        return None, None
    clean_str = re.sub(r'[a-zA-Z%]+', '', range_str)
    numbers = [float(n) for n in re.findall(r"[-+]?\d*\.\d+|\d+", clean_str)]
    if len(numbers) >= 2:
        return min(numbers), max(numbers)
    elif len(numbers) == 1:
        return 0.0, numbers[0]
    return None, None


def get_jobs(db: Session, inward_eqp_id: Optional[int] = None, skip: int = 0, limit: int = 100):
    query = (
        db.query(HTWJob)
        .options(
            joinedload(HTWJob.equipment_rel),
            joinedload(HTWJob.inward_rel),
        )
    )
    if inward_eqp_id is not None:
        query = query.filter(HTWJob.inward_eqp_id == inward_eqp_id)
    return query.offset(skip).limit(limit).all()


def get_job_by_id(db: Session, job_id: int):
    return db.query(HTWJob).filter(HTWJob.job_id == job_id).first()


def get_srf_ids(db: Session, inward_eqp_id: int):
    try:
        with db.begin_nested():
            query = text("""
                SELECT se.srf_id, se.srf_eqp_id
                FROM inward_equipments ie
                JOIN srf_equipments se ON ie.srf_eqp_id = se.srf_eqp_id
                WHERE ie.inward_eqp_id = :id
            """)
            result = db.execute(query, {"id": inward_eqp_id}).fetchone()
            if result:
                return result.srf_id, result.srf_eqp_id
            return None, None
    except Exception:
        return None, None


# --- 3. Main Create Job Function ---
def create_job(db: Session, job_data: HTWJobCreate):

    # STEP A: Strict Validation - Stop here if tables are empty or duplicate active torque points exist
    validate_all_standards_present(db)
    validate_uncertainty_torque_conflicts(db)

    print(f"--- DEBUG: Validation Passed. Creating job for inward_eqp_id: {job_data.inward_eqp_id} ---")

    # Data Parsing
    r_min, r_max = parse_range_string(job_data.range_value)
    res_val = None
    if job_data.resolution_pressure_gauge:
        try:
            clean_res = re.sub(r'[a-zA-Z%]+', '', job_data.resolution_pressure_gauge)
            res_val = float(clean_res)
        except ValueError:
            res_val = None

    db_srf_id, db_srf_eqp_id = get_srf_ids(db, job_data.inward_eqp_id)
    final_srf_id = db_srf_id if db_srf_id else job_data.srf_id
    final_srf_eqp_id = db_srf_eqp_id if db_srf_eqp_id else job_data.srf_eqp_id

    # STEP B: Creation with Atomic Transaction
    try:
        existing_job = db.query(HTWJob).filter(HTWJob.inward_eqp_id == job_data.inward_eqp_id).first()

        if existing_job:
            # UPDATE LOGIC (If job was already generated for this equipment)
            existing_job.srf_id = final_srf_id
            existing_job.srf_eqp_id = final_srf_eqp_id
            existing_job.range_min = r_min
            existing_job.range_max = r_max
            existing_job.range_unit = job_data.range_unit  # <-- Added range unit update
            existing_job.res_pressure = res_val
            existing_job.res_pressure_unit = job_data.resolution_unit
            existing_job.date = job_data.calibration_date
            existing_job.type = job_data.device_type
            existing_job.classification = job_data.classification
            existing_job.calibration_mode = job_data.calibration_mode

            db.flush()

            # Re-run selection
            auto_select_standards_for_job(
                db=db,
                job_id=existing_job.job_id,
                inward_eqp_id=job_data.inward_eqp_id,
                job_date=job_data.calibration_date
            )

            db.commit()
            db.refresh(existing_job)
            return existing_job
        else:
            # CREATE LOGIC
            db_job = HTWJob(
                inward_id=job_data.inward_id,
                inward_eqp_id=job_data.inward_eqp_id,
                srf_id=final_srf_id,
                srf_eqp_id=final_srf_eqp_id,
                date=job_data.calibration_date,
                range_min=r_min,
                range_max=r_max,
                range_unit=job_data.range_unit,           # <-- Added range unit create
                res_pressure=res_val,
                res_pressure_unit=job_data.resolution_unit,
                type=job_data.device_type,
                classification=job_data.classification,
                calibration_mode=job_data.calibration_mode,
                job_status="Created"
            )

            db.add(db_job)
            db.flush()  # Generate ID, do not commit

            # Auto-select standards
            auto_select_standards_for_job(
                db=db,
                job_id=db_job.job_id,
                inward_eqp_id=job_data.inward_eqp_id,
                job_date=job_data.calibration_date
            )

            db.commit()  # Commit only if both succeed
            db.refresh(db_job)
            return db_job

    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()  # Rollback everything on error
        print(f"--- ERROR: Job Creation Rolled Back: {str(e)} ---")
        # Pass the specific error message to frontend
        raise HTTPException(status_code=400, detail=str(e))


def update_job(db: Session, job_id: int, job_data: HTWJobUpdate):
    """
    Dedicated update function for modifying an existing Job by job_id.
    """
    # STEP A: Strict Validation - Ensure reference standards are present and conflict-free
    validate_all_standards_present(db)
    validate_uncertainty_torque_conflicts(db)

    # STEP B: Fetch the existing job
    existing_job = db.query(HTWJob).filter(HTWJob.job_id == job_id).first()
    if not existing_job:
        raise HTTPException(status_code=404, detail="Job not found")

    # STEP C: Parse incoming data if provided
    r_min, r_max = existing_job.range_min, existing_job.range_max
    if job_data.range_value:
        r_min, r_max = parse_range_string(job_data.range_value)

    res_val = existing_job.res_pressure
    if job_data.resolution_pressure_gauge:
        try:
            # Ensure it is treated as a string before applying regex
            clean_res = re.sub(r'[a-zA-Z%]+', '', str(job_data.resolution_pressure_gauge))
            res_val = float(clean_res)
        except ValueError:
            res_val = None

    # STEP D: Update with Atomic Transaction
    try:
        # Update parsed values
        existing_job.range_min = r_min
        existing_job.range_max = r_max
        existing_job.res_pressure = res_val

        # ---> NEW: Update range_unit if provided
        if job_data.range_unit is not None:
            existing_job.range_unit = job_data.range_unit

        # (Cleaned up: Map resolution_unit directly to the correct DB column res_pressure_unit)
        if job_data.resolution_unit is not None:
            existing_job.res_pressure_unit = job_data.resolution_unit

        if job_data.calibration_date:
            existing_job.date = job_data.calibration_date

        if job_data.device_type:
            existing_job.type = job_data.device_type

        if job_data.classification:
            existing_job.classification = job_data.classification

        if job_data.calibration_mode:
            existing_job.calibration_mode = job_data.calibration_mode

        db.flush()

        # Re-run auto selection because range, classification, or resolution might have changed
        auto_select_standards_for_job(
            db=db,
            job_id=existing_job.job_id,
            inward_eqp_id=existing_job.inward_eqp_id,
            job_date=existing_job.date
        )

        db.commit()
        db.refresh(existing_job)
        return existing_job

    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        print(f"--- ERROR: Job Update Rolled Back: {str(e)} ---")
        raise HTTPException(status_code=400, detail=str(e))
