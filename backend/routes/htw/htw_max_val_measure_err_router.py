from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
 
from backend.db import get_db
from backend.schemas.htw.htw_max_val_measure_err_schema import (
    HTWMaxValMeasureErrBatchCreate,
    HTWMaxValMeasureErrBatchResponse,
    HTWMaxValMeasureErrCreate,
    HTWMaxValMeasureErrGroupStatusUpdate,
    HTWMaxValMeasureErrRecordStatusUpdate,
    HTWMaxValMeasureErrUpdate,
    HTWMaxValMeasureErrResponse
)
from backend.services.htw.htw_max_val_measure_err_service import (
    create_max_val_measure_err,
    create_max_val_measure_err_batch,
    get_all_max_val_measure_err,
    get_active_max_val_measure_err,
    update_max_val_measure_err,
    set_max_val_measure_err_group_active,
    set_max_val_measure_err_record_active,
    soft_delete_max_val_measure_err
)
 
router = APIRouter(
    prefix="/htw/max-val-measure-err",
    tags=["HTW – Max Value of Measurement Error"]
)
 
 
@router.post(
    "",
    response_model=HTWMaxValMeasureErrResponse
)
def create_record(
    payload: HTWMaxValMeasureErrCreate,
    db: Session = Depends(get_db)
):
    try:
        return create_max_val_measure_err(db, payload)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
 
 
@router.post(
    "/batches",
    response_model=HTWMaxValMeasureErrBatchResponse,
    status_code=201,
)
def create_batch(
    payload: HTWMaxValMeasureErrBatchCreate,
    db: Session = Depends(get_db),
):
    try:
        return create_max_val_measure_err_batch(db, payload)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get(
    "",
    response_model=list[HTWMaxValMeasureErrResponse]
)
def get_all(db: Session = Depends(get_db)):
    return get_all_max_val_measure_err(db)
 
 
@router.get(
    "/active",
    response_model=list[HTWMaxValMeasureErrResponse]
)
def get_active(db: Session = Depends(get_db)):
    try:
        return get_active_max_val_measure_err(db)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))
 
 
@router.put(
    "/groups/{record_id}/status",
    response_model=list[HTWMaxValMeasureErrResponse]
)
def set_group_status(
    record_id: int,
    payload: HTWMaxValMeasureErrGroupStatusUpdate,
    db: Session = Depends(get_db)
):
    try:
        return set_max_val_measure_err_group_active(
            db=db,
            record_id=record_id,
            is_active=payload.is_active,
        )
    except ValueError as e:
        status_code = 404 if str(e) == "Record not found" else 400
        raise HTTPException(status_code=status_code, detail=str(e))


@router.put(
    "/{record_id}",
    response_model=HTWMaxValMeasureErrResponse
)
def update_record(
    record_id: int,
    payload: HTWMaxValMeasureErrUpdate,
    db: Session = Depends(get_db)
):
    try:
        return update_max_val_measure_err(db, record_id, payload)
    except ValueError as e:
        status_code = 404 if str(e) == "Record not found" else 400
        raise HTTPException(status_code=status_code, detail=str(e))
 
 
@router.delete("/{record_id}")
def deactivate_record(
    record_id: int,
    db: Session = Depends(get_db)
):
    try:
        soft_delete_max_val_measure_err(db, record_id)
        return {"status": "success"}
    except ValueError as e:
        status_code = 404 if str(e) == "Record not found" else 400
        raise HTTPException(status_code=status_code, detail=str(e))


@router.put(
    "/records/{record_id}/status",
    response_model=HTWMaxValMeasureErrResponse,
)
def set_record_status(
    record_id: int,
    payload: HTWMaxValMeasureErrRecordStatusUpdate,
    db: Session = Depends(get_db),
):
    try:
        return set_max_val_measure_err_record_active(
            db=db,
            record_id=record_id,
            is_active=payload.is_active,
        )
    except ValueError as e:
        status_code = 404 if str(e) == "Record not found" else 400
        raise HTTPException(status_code=status_code, detail=str(e))
 
