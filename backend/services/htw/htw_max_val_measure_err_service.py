from datetime import datetime, timezone
from typing import Iterable, Optional

from sqlalchemy import or_
from sqlalchemy.orm import Session

from backend.models.htw.htw_max_val_measure_err import HTWMaxValMeasureErr
from backend.schemas.htw.htw_max_val_measure_err_schema import (
    HTWMaxValMeasureErrBatchCreate,
    HTWMaxValMeasureErrCreate,
    HTWMaxValMeasureErrUpdate,
)


def _group_query(
    db: Session,
    batch_id: Optional[int],
    record_id: Optional[int] = None,
):
    query = db.query(HTWMaxValMeasureErr)
    if batch_id is not None:
        return query.filter(HTWMaxValMeasureErr.batch_id == batch_id)
    if record_id is not None:
        return query.filter(HTWMaxValMeasureErr.id == record_id)
    return None


def _get_group_records(
    db: Session,
    batch_id: Optional[int],
    record_id: Optional[int] = None,
):
    query = _group_query(db, batch_id, record_id)
    if query is None:
        return []
    return query.order_by(
        HTWMaxValMeasureErr.range_min.asc(),
        HTWMaxValMeasureErr.range_max.asc(),
        HTWMaxValMeasureErr.id.asc(),
    ).all()


def _set_group_status(
    db: Session,
    batch_id: Optional[int],
    record_id: Optional[int],
    is_active: bool,
    updated_at: datetime,
) -> int:
    query = _group_query(db, batch_id, record_id)
    if query is None:
        return 0
    return query.update(
        {
            HTWMaxValMeasureErr.is_active: is_active,
            HTWMaxValMeasureErr.updated_at: updated_at,
        },
        synchronize_session=False,
    )


def _deactivate_other_groups(
    db: Session,
    batch_id: Optional[int],
    record_id: Optional[int],
    updated_at: datetime,
) -> None:
    query = db.query(HTWMaxValMeasureErr)
    if batch_id is not None:
        query = query.filter(
            or_(
                HTWMaxValMeasureErr.batch_id.is_(None),
                HTWMaxValMeasureErr.batch_id != batch_id,
            )
        )
    elif record_id is not None:
        query = query.filter(HTWMaxValMeasureErr.id != record_id)

    query.update(
        {
            HTWMaxValMeasureErr.is_active: False,
            HTWMaxValMeasureErr.updated_at: updated_at,
        },
        synchronize_session=False,
    )


def _validate_range(range_min: float, range_max: float) -> None:
    if range_min >= range_max:
        raise ValueError("Range Minimum must be less than Range Maximum")


def _validate_non_overlapping_ranges(records: Iterable) -> None:
    def get_range(record):
        if isinstance(record, dict):
            return record["range_min"], record["range_max"]
        return record.range_min, record.range_max

    ordered = sorted(records, key=lambda row: get_range(row))
    for previous, current in zip(ordered, ordered[1:]):
        _, previous_max = get_range(previous)
        current_min, _ = get_range(current)
        if current_min <= previous_max:
            raise ValueError("Ranges in a batch must not overlap")


def create_max_val_measure_err(
    db: Session,
    payload: HTWMaxValMeasureErrCreate,
):
    values = payload.model_dump()
    _validate_range(values["range_min"], values["range_max"])
    now = datetime.now(timezone.utc)

    if values["is_active"]:
        db.query(HTWMaxValMeasureErr).update(
            {
                HTWMaxValMeasureErr.is_active: False,
                HTWMaxValMeasureErr.updated_at: now,
            },
            synchronize_session=False,
        )

    record = HTWMaxValMeasureErr(
        **values,
        batch_id=None,
        created_at=now,
        updated_at=now,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


def create_max_val_measure_err_batch(
    db: Session,
    payload: HTWMaxValMeasureErrBatchCreate,
):
    values = [record.model_dump() for record in payload.records]
    for record in values:
        _validate_range(record["range_min"], record["range_max"])
    _validate_non_overlapping_ranges(values)

    now = datetime.now(timezone.utc)
    db.query(HTWMaxValMeasureErr).update(
        {
            HTWMaxValMeasureErr.is_active: False,
            HTWMaxValMeasureErr.updated_at: now,
        },
        synchronize_session=False,
    )

    first_record = HTWMaxValMeasureErr(
        range_min=values[0]["range_min"],
        range_max=values[0]["range_max"],
        un_percent=values[0]["un_percent"],
        batch_id=None,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    db.add(first_record)
    db.flush()
    # Reuse the first row's database-generated primary key as the shared ID.
    batch_id = first_record.id
    first_record.batch_id = batch_id

    records = [first_record]
    for record in values[1:]:
        batch_record = HTWMaxValMeasureErr(
            range_min=record["range_min"],
            range_max=record["range_max"],
            un_percent=record["un_percent"],
            batch_id=batch_id,
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        records.append(batch_record)
        db.add(batch_record)

    db.commit()
    for record in records:
        db.refresh(record)

    return {
        "batch_id": batch_id,
        "records": records,
    }


def get_all_max_val_measure_err(db: Session):
    return (
        db.query(HTWMaxValMeasureErr)
        .order_by(
            HTWMaxValMeasureErr.range_min.asc(),
            HTWMaxValMeasureErr.range_max.asc(),
            HTWMaxValMeasureErr.id.asc(),
        )
        .all()
    )


def get_active_max_val_measure_err(db: Session):
    records = (
        db.query(HTWMaxValMeasureErr)
        .filter(HTWMaxValMeasureErr.is_active.is_(True))
        .order_by(
            HTWMaxValMeasureErr.range_min.asc(),
            HTWMaxValMeasureErr.range_max.asc(),
            HTWMaxValMeasureErr.id.asc(),
        )
        .all()
    )
    active_groups = {
        ("batch", record.batch_id)
        if record.batch_id is not None
        else ("record", record.id)
        for record in records
    }
    if len(active_groups) > 1:
        raise ValueError(
            "More than one max measurement-error group is active. "
            "Select one group in the manager before using these values."
        )
    return records


def set_max_val_measure_err_group_active(
    db: Session,
    record_id: int,
    is_active: bool,
):
    record = (
        db.query(HTWMaxValMeasureErr)
        .filter(HTWMaxValMeasureErr.id == record_id)
        .first()
    )
    if not record:
        raise ValueError("Record not found")

    batch_id = record.batch_id
    now = datetime.now(timezone.utc)

    if is_active:
        group_records = _get_group_records(db, batch_id, record.id)
        _validate_non_overlapping_ranges(group_records)
        _deactivate_other_groups(
            db=db,
            batch_id=batch_id,
            record_id=record.id,
            updated_at=now,
        )

    _set_group_status(
        db=db,
        batch_id=batch_id,
        record_id=record.id,
        is_active=is_active,
        updated_at=now,
    )
    db.commit()
    return _get_group_records(db, batch_id, record.id)


def set_max_val_measure_err_record_active(
    db: Session,
    record_id: int,
    is_active: bool,
):
    record = (
        db.query(HTWMaxValMeasureErr)
        .filter(HTWMaxValMeasureErr.id == record_id)
        .first()
    )
    if not record:
        raise ValueError("Record not found")

    now = datetime.now(timezone.utc)
    if is_active:
        if record.batch_id is not None:
            group_records = _get_group_records(db, record.batch_id)
            _validate_non_overlapping_ranges(group_records)
        _deactivate_other_groups(
            db=db,
            batch_id=record.batch_id,
            record_id=record.id,
            updated_at=now,
        )

    record.is_active = is_active
    record.updated_at = now
    db.commit()
    db.refresh(record)
    return record


def update_max_val_measure_err(
    db: Session,
    record_id: int,
    payload: HTWMaxValMeasureErrUpdate,
):
    record = (
        db.query(HTWMaxValMeasureErr)
        .filter(HTWMaxValMeasureErr.id == record_id)
        .first()
    )
    if not record:
        raise ValueError("Record not found")

    update_data = payload.model_dump(exclude_unset=True)
    target_range_min = update_data.get("range_min", record.range_min)
    target_range_max = update_data.get("range_max", record.range_max)
    _validate_range(target_range_min, target_range_max)

    if record.batch_id is not None and (
        target_range_min != record.range_min
        or target_range_max != record.range_max
    ):
        group_records = [
            row
            for row in _get_group_records(db, record.batch_id)
            if row.id != record.id
        ]
        _validate_non_overlapping_ranges(
            [
                *group_records,
                HTWMaxValMeasureErr(
                    range_min=target_range_min,
                    range_max=target_range_max,
                    un_percent=record.un_percent,
                ),
            ]
        )

    for field, value in update_data.items():
        setattr(record, field, value)

    record.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(record)
    return record


def soft_delete_max_val_measure_err(db: Session, record_id: int):
    record = (
        db.query(HTWMaxValMeasureErr)
        .filter(HTWMaxValMeasureErr.id == record_id)
        .first()
    )
    if not record:
        raise ValueError("Record not found")

    record.is_active = False
    record.updated_at = datetime.now(timezone.utc)
    db.commit()
    return record
